from __future__ import annotations

import argparse
import json
import random
import shutil
import time
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader

from audio_data import DynamicMixDataset
from losses import enhancement_loss
from model import TS3GTCRN


def stft(audio: torch.Tensor, config: dict, window: torch.Tensor) -> torch.Tensor:
    settings = config["audio"]
    spectrum = torch.stft(
        audio,
        n_fft=int(settings["n_fft"]),
        hop_length=int(settings["hop_length"]),
        win_length=int(settings["window_length"]),
        window=window,
        center=False,
        return_complex=True,
    )
    return torch.view_as_real(spectrum)


def run_epoch(model, loader, optimizer, scaler, config, device, training: bool, epoch: int) -> float:
    model.train(training)
    if hasattr(loader.dataset, "set_epoch"):
        loader.dataset.set_epoch(epoch)
    window = torch.sqrt(torch.hann_window(int(config["audio"]["window_length"]), device=device))
    total = 0.0
    started = time.perf_counter()
    log_interval = int(config["training"].get("log_interval", 50))
    for step, (noisy, clean) in enumerate(loader, 1):
        noisy, clean = noisy.to(device), clean.to(device)
        if training:
            optimizer.zero_grad(set_to_none=True)
        with torch.autocast(device_type=device.type, enabled=scaler.is_enabled()):
            noisy_spec = stft(noisy, config, window)
            clean_spec = stft(clean, config, window)
            enhanced, _, _ = model(noisy_spec)
            loss, _ = enhancement_loss(enhanced, clean_spec)
        if training:
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), float(config["training"]["gradient_clip"]))
            scaler.step(optimizer)
            scaler.update()
        total += float(loss.detach())
        if step % log_interval == 0 or step == len(loader):
            elapsed = time.perf_counter() - started
            print(
                f"{'train' if training else 'valid'} step={step}/{len(loader)} "
                f"loss={total / step:.6f} steps_per_second={step / max(elapsed, 1e-6):.3f}",
                flush=True,
            )
    return total / max(len(loader), 1)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, default=Path("config.json"))
    parser.add_argument("--resume", type=Path)
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))
    seed = int(config["training"]["seed"])
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"training device: {device}")

    train_steps = 2 if args.smoke else int(config["training"]["steps_per_epoch"])
    validation_steps = 1 if args.smoke else int(config["training"]["validation_steps"])
    batch_size = 1 if args.smoke else int(config["training"]["batch_size"])
    workers = 0 if args.smoke else int(config["training"]["num_workers"])
    train_set = DynamicMixDataset(config, config["data"]["train_split"], train_steps * batch_size)
    valid_set = DynamicMixDataset(config, config["data"]["validation_split"], validation_steps * batch_size)
    loader_options = {
        "batch_size": batch_size,
        "num_workers": workers,
        "pin_memory": device.type == "cuda",
        "persistent_workers": workers > 0,
    }
    if workers > 0:
        loader_options["prefetch_factor"] = int(config["training"].get("prefetch_factor", 4))
    train_loader = DataLoader(train_set, **loader_options)
    valid_loader = DataLoader(valid_set, **loader_options)

    model = TS3GTCRN(config).to(device)
    optimizer = torch.optim.AdamW(
        model.parameters(),
        lr=float(config["training"]["learning_rate"]),
        weight_decay=float(config["training"]["weight_decay"]),
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
        optimizer,
        T_max=max(1, int(config["training"]["epochs"])),
        eta_min=float(config["training"].get("minimum_learning_rate", 1e-5)),
    )
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda" and bool(config["training"]["amp"]))
    start_epoch = 1
    if args.resume:
        checkpoint = torch.load(args.resume, map_location=device)
        model.load_state_dict(checkpoint["model"])
        optimizer.load_state_dict(checkpoint["optimizer"])
        if checkpoint.get("scheduler"):
            scheduler.load_state_dict(checkpoint["scheduler"])
        start_epoch = int(checkpoint["epoch"]) + 1

    checkpoint_dir = Path(config["training"]["checkpoint_dir"])
    checkpoint_dir.mkdir(parents=True, exist_ok=True)
    final_epoch = start_epoch if args.smoke else int(config["training"]["epochs"])
    best_validation = float(checkpoint.get("best_validation_loss", float("inf"))) if args.resume else float("inf")
    for epoch in range(start_epoch, final_epoch + 1):
        train_loss = run_epoch(model, train_loader, optimizer, scaler, config, device, True, epoch)
        with torch.no_grad():
            validation_loss = run_epoch(model, valid_loader, optimizer, scaler, config, device, False, epoch)
        scheduler.step()
        output = checkpoint_dir / f"ts3_gtcrn_epoch_{epoch:03d}.pt"
        torch.save(
            {
                "epoch": epoch,
                "model": model.state_dict(),
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
                "train_loss": train_loss,
                "validation_loss": validation_loss,
                "best_validation_loss": min(best_validation, validation_loss),
                "learning_rate": optimizer.param_groups[0]["lr"],
                "config": config,
            },
            output,
        )
        if validation_loss < best_validation:
            best_validation = validation_loss
            shutil.copy2(output, checkpoint_dir / "ts3_gtcrn_best.pt")
        print(f"epoch={epoch} train={train_loss:.6f} validation={validation_loss:.6f} saved={output}")


if __name__ == "__main__":
    main()

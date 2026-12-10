from __future__ import annotations

# GTCRN-inspired architecture adapted from the MIT-licensed implementation by
# Rong Xiaobin. See LICENSE-GTCRN and https://github.com/Xiaobin-Rong/gtcrn.

import math
from typing import Optional

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


class ERBProjection(nn.Module):
    def __init__(self, n_fft: int, sample_rate: int, linear_bins: int, erb_bands: int) -> None:
        super().__init__()
        frequencies = n_fft // 2 + 1
        if linear_bins >= frequencies:
            raise ValueError("linear_bins must leave frequencies for ERB projection")
        matrix = self._filters(n_fft, sample_rate, linear_bins, erb_bands)
        self.linear_bins = linear_bins
        self.analysis = nn.Linear(frequencies - linear_bins, erb_bands, bias=False)
        self.synthesis = nn.Linear(erb_bands, frequencies - linear_bins, bias=False)
        self.analysis.weight = nn.Parameter(matrix, requires_grad=False)
        inverse = matrix.T / torch.clamp(matrix.sum(dim=0, keepdim=True).T, min=1e-6)
        self.synthesis.weight = nn.Parameter(inverse, requires_grad=False)

    @staticmethod
    def _filters(n_fft: int, sample_rate: int, linear_bins: int, bands: int) -> torch.Tensor:
        high_bins = n_fft // 2 + 1 - linear_bins
        low_hz = linear_bins * sample_rate / n_fft
        high_hz = sample_rate / 2

        def hz_to_erb(value: np.ndarray | float) -> np.ndarray:
            return 21.4 * np.log10(1 + 0.00437 * value)

        def erb_to_hz(value: np.ndarray) -> np.ndarray:
            return (np.power(10.0, value / 21.4) - 1) / 0.00437

        points = erb_to_hz(np.linspace(hz_to_erb(low_hz), hz_to_erb(high_hz), bands + 2))
        bins = np.clip(np.round(points / sample_rate * n_fft).astype(np.int64) - linear_bins, 0, high_bins - 1)
        filters = np.zeros((bands, high_bins), dtype=np.float32)
        for band in range(bands):
            left, center, right = bins[band : band + 3]
            if center > left:
                filters[band, left:center] = np.linspace(0, 1, center - left, endpoint=False)
            filters[band, center] = 1
            if right > center:
                filters[band, center + 1 : right + 1] = np.linspace(1, 0, right - center, endpoint=True)
        return torch.from_numpy(filters)

    def compress(self, value: torch.Tensor) -> torch.Tensor:
        return torch.cat([value[..., : self.linear_bins], self.analysis(value[..., self.linear_bins :])], dim=-1)

    def expand(self, value: torch.Tensor) -> torch.Tensor:
        return torch.cat([value[..., : self.linear_bins], self.synthesis(value[..., self.linear_bins :])], dim=-1)


class SubbandFeatures(nn.Module):
    def __init__(self, kernel_size: int = 3) -> None:
        super().__init__()
        self.kernel_size = kernel_size

    def forward(self, value: torch.Tensor) -> torch.Tensor:
        batch, channels, frames, frequencies = value.shape
        unfolded = F.unfold(value, kernel_size=(1, self.kernel_size), padding=(0, self.kernel_size // 2))
        return unfolded.reshape(batch, channels * self.kernel_size, frames, frequencies)


class ConvNormAct(nn.Module):
    def __init__(self, in_channels: int, out_channels: int, stride: int = 1, transpose: bool = False) -> None:
        super().__init__()
        if transpose:
            self.conv = nn.ConvTranspose2d(
                in_channels, out_channels, kernel_size=(1, 5), stride=(1, stride), padding=(0, 2)
            )
        else:
            self.conv = nn.Conv2d(
                in_channels, out_channels, kernel_size=(1, 5), stride=(1, stride), padding=(0, 2)
            )
        self.norm = nn.BatchNorm2d(out_channels)
        self.activation = nn.PReLU(out_channels)

    def forward(self, value: torch.Tensor) -> torch.Tensor:
        return self.activation(self.norm(self.conv(value)))


class GroupedCausalBlock(nn.Module):
    def __init__(self, channels: int, dilation: int) -> None:
        super().__init__()
        half = channels // 2
        self.subbands = SubbandFeatures(3)
        self.point_in = nn.Conv2d(half * 3, channels, 1)
        self.depth = nn.Conv2d(
            channels,
            channels,
            kernel_size=(3, 3),
            dilation=(dilation, 1),
            padding=(0, 1),
            groups=channels,
        )
        self.point_out = nn.Conv2d(channels, half, 1)
        self.norm_in = nn.BatchNorm2d(channels)
        self.norm_depth = nn.BatchNorm2d(channels)
        self.norm_out = nn.BatchNorm2d(half)
        self.activation = nn.PReLU(channels)
        self.dilation = dilation

    def forward(self, value: torch.Tensor) -> torch.Tensor:
        bypass, processed = torch.chunk(value, 2, dim=1)
        processed = self.subbands(processed)
        processed = self.activation(self.norm_in(self.point_in(processed)))
        processed = F.pad(processed, (0, 0, self.dilation * 2, 0))
        processed = self.activation(self.norm_depth(self.depth(processed)))
        processed = self.norm_out(self.point_out(processed))
        return torch.cat([processed, bypass], dim=1)


class GroupedTemporalGRU(nn.Module):
    def __init__(self, channels: int) -> None:
        super().__init__()
        half = channels // 2
        self.gru_a = nn.GRU(half, half, batch_first=True)
        self.gru_b = nn.GRU(half, half, batch_first=True)

    def forward(
        self, value: torch.Tensor, state: Optional[torch.Tensor] = None
    ) -> tuple[torch.Tensor, torch.Tensor]:
        # value: B,T,F,C; state: 2,B*F,C/2
        batch, frames, frequencies, channels = value.shape
        left, right = torch.chunk(value, 2, dim=-1)
        left = left.permute(0, 2, 1, 3).reshape(batch * frequencies, frames, channels // 2)
        right = right.permute(0, 2, 1, 3).reshape(batch * frequencies, frames, channels // 2)
        state_a = None if state is None else state[0:1]
        state_b = None if state is None else state[1:2]
        left, next_a = self.gru_a(left, state_a)
        right, next_b = self.gru_b(right, state_b)
        output = torch.cat([left, right], dim=-1)
        output = output.reshape(batch, frequencies, frames, channels).permute(0, 2, 1, 3)
        return output, torch.cat([next_a, next_b], dim=0)


class DualPathGroupedRNN(nn.Module):
    def __init__(self, channels: int, width: int) -> None:
        super().__init__()
        self.width = width
        half = channels // 2
        self.intra_a = nn.GRU(half, half, batch_first=True, bidirectional=True)
        self.intra_b = nn.GRU(half, half, batch_first=True, bidirectional=True)
        self.intra_projection = nn.Linear(channels * 2, channels)
        self.intra_norm = nn.LayerNorm(channels)
        self.temporal = GroupedTemporalGRU(channels)
        self.temporal_projection = nn.Linear(channels, channels)
        self.temporal_norm = nn.LayerNorm(channels)

    def forward(
        self, value: torch.Tensor, state: Optional[torch.Tensor] = None
    ) -> tuple[torch.Tensor, torch.Tensor]:
        batch, channels, frames, frequencies = value.shape
        sequence = value.permute(0, 2, 3, 1)
        intra = sequence.reshape(batch * frames, frequencies, channels)
        left, right = torch.chunk(intra, 2, dim=-1)
        left = self.intra_a(left)[0]
        right = self.intra_b(right)[0]
        intra = self.intra_projection(torch.cat([left, right], dim=-1))
        sequence = sequence + self.intra_norm(intra.reshape(batch, frames, frequencies, channels))
        temporal, next_state = self.temporal(sequence, state)
        sequence = sequence + self.temporal_norm(self.temporal_projection(temporal))
        return sequence.permute(0, 3, 1, 2), next_state


class TS3GTCRN(nn.Module):
    def __init__(self, config: dict) -> None:
        super().__init__()
        audio = config["audio"]
        model = config["model"]
        channels = int(model["channels"])
        self.identity_mask = bool(model.get("identity_mask", False))
        self.erb = ERBProjection(
            int(audio["n_fft"]),
            int(audio["sample_rate"]),
            int(model["erb_linear_bins"]),
            int(model["erb_bands"]),
        )
        compressed_bins = int(model["erb_linear_bins"]) + int(model["erb_bands"])
        self.width = math.ceil(math.ceil(compressed_bins / 2) / 2)
        self.features = SubbandFeatures(3)
        self.encoder_a = ConvNormAct(9, channels, stride=2)
        self.encoder_b = ConvNormAct(channels, channels, stride=2)
        self.causal_blocks = nn.ModuleList(GroupedCausalBlock(channels, dilation) for dilation in (1, 2, 5))
        self.recurrent_blocks = nn.ModuleList(
            DualPathGroupedRNN(channels, self.width) for _ in range(int(model["dpgrnn_blocks"]))
        )
        self.decoder_blocks = nn.ModuleList(GroupedCausalBlock(channels, dilation) for dilation in (5, 2, 1))
        self.decoder_a = ConvNormAct(channels, channels, stride=2, transpose=True)
        self.decoder_b = nn.ConvTranspose2d(channels, 2, kernel_size=(1, 5), stride=(1, 2), padding=(0, 2))
        if self.identity_mask:
            nn.init.zeros_(self.decoder_b.weight)
            nn.init.zeros_(self.decoder_b.bias)

    @property
    def state_shape(self) -> tuple[int, int, int]:
        channels = self.temporal_channels // 2
        return (2, self.width, channels)

    @property
    def temporal_channels(self) -> int:
        return self.encoder_b.conv.out_channels

    def forward(
        self,
        spectrum: torch.Tensor,
        state_1: Optional[torch.Tensor] = None,
        state_2: Optional[torch.Tensor] = None,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        # spectrum: B,F,T,2
        reference = spectrum
        real = spectrum[..., 0].permute(0, 2, 1)
        imag = spectrum[..., 1].permute(0, 2, 1)
        magnitude = torch.sqrt(real.square() + imag.square() + 1e-8)
        features = torch.stack([magnitude, real, imag], dim=1)
        features = self.features(self.erb.compress(features))
        skip_a = self.encoder_a(features)
        encoded = self.encoder_b(skip_a)
        for block in self.causal_blocks:
            encoded = block(encoded)

        states = [state_1, state_2]
        next_states = []
        for index, block in enumerate(self.recurrent_blocks):
            encoded, next_state = block(encoded, states[index] if index < len(states) else None)
            next_states.append(next_state)

        for block in self.decoder_blocks:
            encoded = block(encoded)
        decoded = self.decoder_a(encoded) + skip_a
        mask = torch.tanh(self.decoder_b(decoded))
        mask = self.erb.expand(mask.permute(0, 1, 2, 3)).permute(0, 1, 2, 3)
        mask_real, mask_imag = mask[:, 0], mask[:, 1]
        if self.identity_mask:
            mask_real = 1.0 + mask_real
        ref_real = reference[..., 0].permute(0, 2, 1)
        ref_imag = reference[..., 1].permute(0, 2, 1)
        enhanced_real = ref_real * mask_real - ref_imag * mask_imag
        enhanced_imag = ref_imag * mask_real + ref_real * mask_imag
        enhanced = torch.stack([enhanced_real, enhanced_imag], dim=-1).permute(0, 2, 1, 3)
        return enhanced, next_states[0], next_states[1]

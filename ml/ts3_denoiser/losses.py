from __future__ import annotations

import torch
from torch.nn import functional as F


def enhancement_loss(enhanced: torch.Tensor, target: torch.Tensor) -> tuple[torch.Tensor, dict[str, float]]:
    enhanced_complex = torch.view_as_complex(enhanced.contiguous())
    target_complex = torch.view_as_complex(target.contiguous())
    complex_loss = F.l1_loss(enhanced, target)
    magnitude_loss = F.l1_loss(enhanced_complex.abs(), target_complex.abs())
    compressed_loss = F.l1_loss(
        torch.pow(enhanced_complex.abs() + 1e-6, 0.3),
        torch.pow(target_complex.abs() + 1e-6, 0.3),
    )
    loss = complex_loss + 0.5 * magnitude_loss + 0.25 * compressed_loss
    return loss, {
        "complex": float(complex_loss.detach()),
        "magnitude": float(magnitude_loss.detach()),
        "compressed": float(compressed_loss.detach()),
    }

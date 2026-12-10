"""Richardson-Lucy functions extracted from ComfyUI-KJNodes (GPL-3.0)."""

import torch
import torch.nn.functional as F

from comfy import model_management


def _gaussian_kernel_1d(sigma: float, device: torch.device, dtype: torch.dtype) -> torch.Tensor:
    radius = max(int(3.0 * sigma + 0.5), 1)
    x = torch.arange(-radius, radius + 1, device=device, dtype=dtype)
    kernel = torch.exp(-0.5 * (x / sigma) ** 2)
    kernel.div_(kernel.sum())
    return kernel


def _deconvolution(image: torch.Tensor, strength: float, radius: float, iterations: int) -> torch.Tensor:
    """Richardson-Lucy deconvolution with Gaussian PSF."""
    device = model_management.get_torch_device()
    intermediate_device = model_management.intermediate_device()
    dtype = model_management.intermediate_dtype()

    B, H, W, C = image.shape
    out = torch.empty(B, H, W, C, device=intermediate_device, dtype=dtype)

    # Gaussian PSF kernel (symmetric, so PSF^T = PSF)
    kernel_1d = _gaussian_kernel_1d(radius, device, dtype)
    k = kernel_1d.shape[0]
    pad = k // 2
    kh = kernel_1d.view(1, 1, 1, k).expand(C, -1, -1, -1)
    kv = kernel_1d.view(1, 1, k, 1).expand(C, -1, -1, -1)

    for i in range(B):
        img = image[i:i+1].to(device=device, dtype=dtype).permute(0, 3, 1, 2)
        estimate = img.clone()

        for _ in range(iterations):
            # estimate *= (observed / (estimate * PSF)) * PSF^T
            blurred = F.conv2d(F.pad(estimate, (pad, pad, 0, 0), mode='reflect'), kh, groups=C)
            blurred = F.conv2d(F.pad(blurred, (0, 0, pad, pad), mode='reflect'), kv, groups=C)

            blurred.add_(1e-6)
            torch.div(img, blurred, out=blurred)

            correction = F.conv2d(F.pad(blurred, (pad, pad, 0, 0), mode='reflect'), kh, groups=C)
            correction = F.conv2d(F.pad(correction, (0, 0, pad, pad), mode='reflect'), kv, groups=C)

            estimate.mul_(correction)

        torch.lerp(img, estimate, strength, out=estimate)
        estimate.clamp_(0.0, 1.0)

        out[i:i+1] = estimate.permute(0, 2, 3, 1).to(device=intermediate_device)

    return out

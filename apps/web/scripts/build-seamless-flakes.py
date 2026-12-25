#!/usr/bin/env python3
"""Build seamless tileable Torginol swatches for the public visualizer."""

from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "public" / "flake"
OUT = SRC / "seamless"
SWATCH_INCHES = 7.5


def seamless_synth(src, size=1024, patch=200, overlap=48, seed=5, cand=30):
    rng = np.random.default_rng(seed)
    src = src.astype(np.float32)
    sh, sw = src.shape[:2]
    patch = min(patch, sh, sw)
    overlap = min(overlap, patch - 1)
    step = patch - overlap
    n = max(1, size // step)
    size = n * step
    out = np.zeros((size, size, 3), np.float32)
    filled = np.zeros((size, size), bool)

    def takeb(y, x, ph, pw):
        ys = np.arange(y, y + ph) % size
        xs = np.arange(x, x + pw) % size
        return ys, xs

    for j in range(n):
        for i in range(n):
            y = j * step
            x = i * step
            best = None
            trials = 1 if (i == 0 and j == 0) else cand
            for _ in range(trials):
                sy = int(rng.integers(0, sh - patch + 1))
                sx = int(rng.integers(0, sw - patch + 1))
                patch_px = src[sy : sy + patch, sx : sx + patch]
                err = 0.0
                ys, xs = takeb(y, x, patch, patch)
                reg = out[ys][:, xs]
                fm = filled[ys][:, xs]
                if fm.any():
                    delta = ((patch_px - reg) ** 2).mean(2)
                    err = float(delta[fm].mean())
                if best is None or err < best[0]:
                    best = (err, patch_px)
            patch_px = best[1]
            ys, xs = takeb(y, x, patch, patch)
            reg = out[ys][:, xs].copy()
            fm = filled[ys][:, xs]
            alpha = np.ones((patch, patch), np.float32)
            ramp = np.linspace(0, 1, overlap, dtype=np.float32)
            if fm[:, :overlap].any():
                alpha[:, :overlap] = np.minimum(alpha[:, :overlap], np.where(fm[:, :overlap], ramp[None, :], 1.0))
            if fm[:overlap].any():
                alpha[:overlap] = np.minimum(alpha[:overlap], np.where(fm[:overlap], ramp[:, None], 1.0))
            out[ys[:, None], xs[None, :]] = reg * (1 - alpha[..., None]) + patch_px * alpha[..., None]
            filled[ys[:, None], xs[None, :]] = True
    return np.clip(out, 0, 255).astype(np.uint8)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    manifest = {"swatchInches": SWATCH_INCHES, "tiles": {}}
    for path in sorted(SRC.glob("*.jpg")):
        src = cv2.imread(str(path))
        if src is None:
            raise SystemExit(f"Could not read {path}")
        tile = seamless_synth(src)
        dest = OUT / f"{path.stem}.webp"
        # Lossless keeps wrap edges identical after decode.
        ok = cv2.imwrite(str(dest), tile, [cv2.IMWRITE_WEBP_QUALITY, 101])
        if not ok:
            raise SystemExit(f"Could not write {dest}")
        manifest["tiles"][path.stem] = {
            "src": f"/flake/{path.name}",
            "seamless": f"/flake/seamless/{path.stem}.webp",
            "width": int(tile.shape[1]),
            "height": int(tile.shape[0]),
            "texPxPerInch": src.shape[1] / SWATCH_INCHES,
        }
        print(path.stem, tile.shape, dest.stat().st_size)
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Original procedural room photos, masks, and 3D picker previews for the floor visualizer."""
from __future__ import annotations

import math
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1] / "public" / "visualizer"
ROOMS = ROOT / "rooms"
MASKS = ROOT / "masks"


def save_jpg(image: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image.convert("RGB").save(path, quality=90)


def save_mask(poly, path: Path, size=(1280, 720), holes=None) -> None:
    mask = Image.new("L", size, 0)
    draw = ImageDraw.Draw(mask)
    draw.polygon(poly, fill=255)
    for hole in holes or []:
        draw.polygon(hole, fill=0)
    mask = mask.filter(ImageFilter.GaussianBlur(0.6))
    path.parent.mkdir(parents=True, exist_ok=True)
    mask.save(path)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def commercial_bay() -> Image.Image:
    w, h = 1280, 720
    img = Image.new("RGB", (w, h), (46, 50, 56))
    draw = ImageDraw.Draw(img)
    for y in range(0, 318):
        t = y / 318
        draw.line([(0, y), (w, y)], fill=lerp((62, 68, 76), (92, 98, 106), t))
    draw.rectangle([0, 0, w, 86], fill=(38, 42, 48))
    for x in (160, 420, 680, 940, 1180):
        draw.rectangle([x, 18, x + 70, 34], fill=(232, 226, 196))
        draw.ellipse([x + 18, 34, x + 52, 58], fill=(255, 244, 210))
    draw.polygon([(210, 318), (1070, 318), (1320, 719), (-40, 719)], fill=(118, 120, 122))
    for i in range(18):
        y = 330 + i * 22
        shade = 108 + (i % 3) * 4
        draw.line([(40, y), (1240, y + 8)], fill=(shade, shade + 1, shade + 2))
    draw.rectangle([0, 300, 210, 430], fill=(78, 82, 88))
    draw.rectangle([1070, 300, 1280, 430], fill=(78, 82, 88))
    draw.rectangle([250, 120, 470, 300], fill=(70, 76, 84))
    draw.rectangle([810, 120, 1030, 300], fill=(70, 76, 84))
    for x in (268, 318, 368, 418, 828, 878, 928, 978):
        draw.line([(x, 128), (x, 292)], fill=(96, 102, 110), width=3)
    draw.rectangle([560, 150, 720, 300], fill=(54, 60, 68))
    draw.polygon([(0, 318), (210, 318), (0, 400)], fill=(88, 92, 98))
    draw.polygon([(1070, 318), (1280, 318), (1280, 400)], fill=(88, 92, 98))
    return img.filter(ImageFilter.SMOOTH)


def preview_3d(kind: str) -> Image.Image:
    w, h = 1280, 720
    img = Image.new("RGB", (w, h), (28, 32, 38))
    draw = ImageDraw.Draw(img)
    if kind == "garage":
        draw.rectangle([0, 0, w, 250], fill=(232, 230, 224))
        draw.polygon([(0, 250), (1280, 250), (1280, 720), (0, 720)], fill=(150, 148, 142))
        draw.rectangle([340, 70, 940, 250], fill=(244, 246, 248))
        for r in range(4):
            for c in range(4):
                x0 = 352 + c * 144
                y0 = 82 + r * 40
                draw.rectangle([x0, y0, x0 + 132, y0 + 32], outline=(210, 214, 218), fill=(236, 239, 242))
        draw.rectangle([70, 90, 170, 210], fill=(168, 204, 226))
        draw.rectangle([980, 150, 1180, 250], fill=(92, 74, 54))
        draw.rectangle([0, 236, 1280, 258], fill=(48, 52, 58))
    elif kind == "warehouse":
        draw.rectangle([0, 0, w, 280], fill=(176, 182, 188))
        draw.polygon([(0, 280), (1280, 280), (1280, 720), (0, 720)], fill=(132, 134, 136))
        for x in (180, 520, 860, 1140):
            draw.rectangle([x, 40, x + 28, 280], fill=(96, 102, 110))
        draw.rectangle([220, 90, 470, 280], fill=(210, 214, 218))
        draw.rectangle([810, 90, 1060, 280], fill=(210, 214, 218))
        for x in (140, 400, 660, 920):
            draw.rectangle([x, 48, x + 160, 78], fill=(168, 206, 228))
    else:
        draw.rectangle([0, 0, w, 240], fill=(206, 202, 194))
        draw.polygon([(0, 240), (1280, 240), (1280, 720), (0, 720)], fill=(140, 138, 132))
        draw.rectangle([80, 40, 1200, 230], fill=(120, 128, 136))
        for x in (160, 420, 680, 940):
            draw.rectangle([x, 18, x + 180, 70], fill=(176, 214, 232))
        draw.rectangle([40, 80, 90, 240], fill=(88, 94, 100))
        draw.rectangle([1190, 80, 1240, 240], fill=(88, 94, 100))
    return img


def main() -> None:
    ROOMS.mkdir(parents=True, exist_ok=True)
    MASKS.mkdir(parents=True, exist_ok=True)
    save_jpg(commercial_bay(), ROOMS / "commercial-bay.jpg")
    save_mask([(0, 719), (1279, 719), (1279, 400), (1070, 318), (210, 318), (0, 400)], MASKS / "commercial-bay-mask.png")
    save_mask([(0, 719), (1279, 719), (1279, 477), (1049, 404), (219, 404), (0, 479)], MASKS / "3car-garage-mask.png")
    save_jpg(preview_3d("garage"), ROOMS / "garage-3d.jpg")
    save_jpg(preview_3d("warehouse"), ROOMS / "warehouse-3d.jpg")
    save_jpg(preview_3d("hangar"), ROOMS / "hangar-3d.jpg")
    print("wrote visualizer assets")


if __name__ == "__main__":
    main()

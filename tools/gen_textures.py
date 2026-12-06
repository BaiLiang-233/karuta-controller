# -*- coding: utf-8 -*-
"""生成界面用纸纹与站点图标。"""
import os
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "assets")
os.makedirs(OUT, exist_ok=True)

def texture(base, sigma, path, size=256, fibers=0):
    rng = np.random.default_rng(42)
    arr = np.zeros((size, size, 3), dtype=np.float32)
    arr[:] = base
    arr += rng.normal(0, sigma, (size, size, 1))
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr, "RGB")
    if fibers:
        d = ImageDraw.Draw(img, "RGBA")
        for _ in range(fibers):
            x = rng.integers(0, size)
            y = rng.integers(0, size)
            ln = rng.integers(6, 26)
            d.line([(x, y), (x + ln, y + rng.integers(-2, 3))], fill=(90, 80, 60, 8), width=1)
    img.save(path, optimize=True)
    print(path)

texture((242, 233, 216), 4.2, os.path.join(OUT, "paper.png"), fibers=28)
texture((21, 19, 16), 3.0, os.path.join(OUT, "ink.png"), fibers=10)

favicon = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" fill="#171512"/>
  <rect x="14" y="8" width="36" height="48" fill="#efe6d5"/>
  <rect x="14" y="8" width="36" height="9" fill="#c63a2b"/>
  <circle cx="32" cy="37" r="9" fill="#c63a2b"/>
  <path d="M22 52h20" stroke="#171512" stroke-width="3"/>
</svg>'''
with open(os.path.join(OUT, "favicon.svg"), "w", encoding="utf-8") as fh:
    fh.write(favicon)
print("favicon.svg")

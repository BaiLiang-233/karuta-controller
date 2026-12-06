# -*- coding: utf-8 -*-
"""
可视化歌牌控制器 · 示例牌组资产生成
- seed/media/art-*.png      牌面美术（640×800）
- seed/media/read-*.png     读咏卡美术
- seed/media/read-*.mp3     读咏卡音频（由用户提供的示例曲目切分）
- seed/db.json              示例卡库（6 人物卡 + 6 读咏卡 + 1 终端卡 + 1 空白卡）
运行：python tools/gen_assets.py
"""
from __future__ import annotations

import glob
import json
import math
import os
import sys
from datetime import datetime, timezone

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEED = os.path.join(ROOT, "seed")
MEDIA = os.path.join(SEED, "media")
os.makedirs(MEDIA, exist_ok=True)

W, H = 640, 800
S = 2  # 超采样倍数
CW, CH = W * S, H * S

CREAM = (239, 230, 213)
PAPER = (232, 221, 199)
INK = (23, 21, 18)
RED = (198, 58, 43)
MUSTARD = (216, 165, 68)
TEAL = (46, 92, 88)
BLUE = (29, 53, 80)
SNOW = (221, 227, 222)

FONT_BOLD = "C:/Windows/Fonts/msyhbd.ttc"
FONT_SERIF = "C:/Windows/Fonts/simsun.ttc"
FONT_NUM = "C:/Windows/Fonts/bahnschrift.ttf"

def font(path: str, size: int, index: int = 0) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size, index=index)

KANJI = font(FONT_BOLD, 600)
KANJI_S = font(FONT_BOLD, 420)
NUM = font(FONT_NUM, 92)
NUM_S = font(FONT_NUM, 44)
SMALL = font(FONT_BOLD, 26)
TINY = font(FONT_BOLD, 20)
SERIF = font(FONT_SERIF, 46)

def canvas(bg):
    return Image.new("RGB", (CW, CH), bg)

def grain(img: Image.Image, sigma=5.0, seed=7):
    arr = np.asarray(img).astype(np.int16)
    rng = np.random.default_rng(seed)
    noise = rng.normal(0, sigma, arr.shape[:2])[..., None]
    arr = np.clip(arr + noise, 0, 255).astype(np.uint8)
    return Image.fromarray(arr, "RGB")

def down(img):
    return img.resize((W, H), Image.LANCZOS)

def vtext(draw, x, y, text, f, fill, gap=8):
    for ch in text:
        draw.text((x, y), ch, font=f, fill=fill, anchor="mt")
        y += f.size + gap

def tiny_grid(draw, color, step=160, alpha=18):
    overlay = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    for x in range(0, CW, step):
        od.line([(x, 0), (x, CH)], fill=color + (alpha,), width=2)
    for y in range(0, CH, step):
        od.line([(0, y), (CW, y)], fill=color + (alpha,), width=2)
    return overlay

def number_block(draw, num, color, sub="KARUTA CONTROLLER", subcolor=None, x=72):
    draw.text((x, 62), num, font=NUM, fill=color)
    subcolor = subcolor or color
    vtext(draw, CW - 92, 64, sub, TINY, subcolor, gap=5)

def star(draw, cx, cy, r, color):
    pts = []
    for i in range(10):
        ang = -math.pi / 2 + i * math.pi / 5
        rad = r if i % 2 == 0 else r * 0.382
        pts.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))
    draw.polygon(pts, fill=color)

# ----------------------------------------------------------------------------
# 六张人物卡
# ----------------------------------------------------------------------------

def art_hana():
    img = canvas(CREAM)
    d = ImageDraw.Draw(img, "RGBA")
    grid = tiny_grid(d, INK)
    img.paste(grid, (0, 0), grid)
    d = ImageDraw.Draw(img, "RGBA")
    # 背景斜带
    d.polygon([(0, 1180), (CW, 760), (CW, 940), (0, 1370)], fill=INK + (255,))
    # 右侧竖条
    d.rectangle([CW - 170, 0, CW - 120, CH], fill=RED)
    # 太阳
    d.ellipse([180, 300, 920, 1040], fill=RED)
    # 花瓣
    for ang in range(0, 360, 45):
        a = math.radians(ang)
        cx, cy = 550 + 190 * math.cos(a), 670 + 190 * math.sin(a)
        d.ellipse([cx - 42, cy - 42, cx + 42, cy + 42], fill=CREAM + (255,))
    d.ellipse([1040, 840, 1140, 940], fill=INK)
    d.text((550, 690), "花", font=KANJI, fill=CREAM, anchor="mm", stroke_width=6, stroke_fill=RED)
    # 细线
    d.line([(100, 250), (CW - 260, 250)], fill=INK, width=6)
    d.rectangle([100, 250, 180, 330], fill=INK)
    number_block(d, "01", INK)
    d.text((80, 1200), "はな  ·  HANA", font=SERIF, fill=CREAM)
    return down(grain(img, 4.5, 11))

def art_tsuki():
    img = canvas((24, 22, 19))
    d = ImageDraw.Draw(img, "RGBA")
    # 月
    d.ellipse([420, 190, 1120, 890], fill=CREAM)
    # 月面细节
    d.arc([420, 190, 1120, 890], 200, 340, fill=(210, 198, 175), width=10)
    # 地平线与红方块
    d.line([(0, 1040), (CW, 1040)], fill=RED, width=12)
    d.rectangle([0, 1040, 250, 1300], fill=RED)
    # 竖线
    for x in (170, 230, 290):
        d.line([(x, 0), (x, 900)], fill=(239, 230, 213, 55), width=4)
    d.text((330, 1010), "月", font=KANJI, fill=CREAM, anchor="mm")
    # 小圆
    d.ellipse([980, 1120, 1060, 1200], fill=CREAM)
    number_block(d, "02", CREAM)
    d.text((80, 1200), "つき  ·  TSUKI", font=SERIF, fill=CREAM)
    return down(grain(img, 4.0, 22))

def art_yuki():
    img = canvas(SNOW)
    d = ImageDraw.Draw(img, "RGBA")
    # 山
    d.polygon([(0, 980), (420, 520), (820, 980)], fill=INK)
    d.polygon([(560, 1000), (980, 600), (CW, 1000)], fill=(40, 42, 40))
    # 雪点
    rng = np.random.default_rng(5)
    for _ in range(90):
        x, y = rng.integers(20, CW - 20), rng.integers(20, 760)
        r = rng.integers(3, 9)
        d.ellipse([x, y, x + r, y + r], fill=CREAM + (220,))
    # 红色柱
    d.rectangle([CW - 210, 120, CW - 150, 900], fill=RED)
    # 圆
    d.ellipse([120, 110, 380, 370], outline=INK, width=14)
    d.line([(120, 240), (380, 240)], fill=INK, width=8)
    d.text((320, 760), "雪", font=KANJI, fill=CREAM, anchor="mm", stroke_width=16, stroke_fill=INK)
    number_block(d, "03", INK)
    d.text((80, 1200), "ゆき  ·  YUKI", font=SERIF, fill=INK)
    return down(grain(img, 4.2, 33))

def art_kaze():
    img = canvas(CREAM)
    d = ImageDraw.Draw(img, "RGBA")
    # 三条斜带
    d.polygon([(0, 0), (520, 0), (120, CH), (0, CH)], fill=TEAL)
    d.polygon([(560, 0), (700, 0), (300, CH), (160, CH)], fill=INK)
    d.polygon([(760, 0), (860, 0), (460, CH), (360, CH)], fill=RED)
    d = ImageDraw.Draw(img, "RGBA")
    # 风弧
    for i, (x, y, r) in enumerate([(720, 380, 300), (800, 700, 220), (680, 940, 160)]):
        d.arc([x - r, y - r, x + r, y + r], 200, 340, fill=CREAM + (255,), width=12)
    d.ellipse([700, 150, 800, 250], fill=MUSTARD)
    d.text((360, 800), "风", font=KANJI, fill=CREAM, anchor="mm", stroke_width=18, stroke_fill=INK)
    number_block(d, "04", INK)
    d.text((80, 1200), "かぜ  ·  KAZE", font=SERIF, fill=INK)
    return down(grain(img, 4.5, 44))

def art_umi():
    img = canvas(BLUE)
    d = ImageDraw.Draw(img, "RGBA")
    # 夕阳
    d.ellipse([430, 170, 850, 590], fill=RED)
    d.ellipse([510, 250, 770, 510], fill=MUSTARD)
    # 海平线
    d.line([(0, 620), (CW, 620)], fill=CREAM, width=8)
    # 波浪
    for i in range(6):
        y = 700 + i * 110
        d.arc([-200 + i * 40, y - 90, 500 + i * 30, y + 110], 200, 340, fill=CREAM + (180,), width=10)
        d.arc([300 + i * 30, y - 80, 1000 + i * 20, y + 120], 200, 340, fill=CREAM + (110,), width=8)
    # 竖条
    d.rectangle([0, 0, 90, CH], fill=CREAM)
    d.rectangle([110, 0, 140, CH], fill=RED)
    d.text((510, 1100), "海", font=KANJI, fill=CREAM, anchor="mm")
    number_block(d, "05", CREAM, x=200)
    d.text((180, 1200), "うみ  ·  UMI", font=SERIF, fill=CREAM)
    return down(grain(img, 4.2, 55))

def art_hoshi():
    img = canvas((20, 21, 26))
    d = ImageDraw.Draw(img, "RGBA")
    # 星
    star(d, 760, 520, 430, CREAM)
    # 红色斜线
    d.line([(0, 1180), (CW, 300)], fill=RED, width=10)
    # 小点
    rng = np.random.default_rng(9)
    for _ in range(55):
        x, y = rng.integers(30, CW - 30), rng.integers(30, 1050)
        r = rng.integers(2, 7)
        d.ellipse([x, y, x + r, y + r], fill=CREAM + (150,))
    # 圆环
    d.ellipse([130, 210, 470, 550], outline=MUSTARD, width=14)
    d.text((300, 1120), "星", font=KANJI, fill=CREAM, anchor="mm")
    number_block(d, "06", CREAM)
    d.rectangle([80, 1180, 180, 1210], fill=CREAM)
    return down(grain(img, 4.0, 66))

# ----------------------------------------------------------------------------
# 读咏卡 / 终端卡
# ----------------------------------------------------------------------------

def art_reading(num, kanji, accent, seed):
    img = canvas((22, 21, 19))
    d = ImageDraw.Draw(img, "RGBA")
    # 大色块
    d.ellipse([CW - 660, -280, CW + 180, 560], fill=accent + (255,))
    d.rectangle([0, CH - 260, CW, CH], fill=CREAM)
    # 边框
    d.rectangle([46, 46, CW - 46, CH - 46], outline=(239, 230, 213, 90), width=4)
    # 詠
    d.text((120, 170), "詠", font=font(FONT_BOLD, 520), fill=CREAM, anchor="la")
    d.text((140, 700), "READING", font=NUM_S, fill=CREAM)
    # 声波
    rng = np.random.default_rng(seed)
    x = 120
    for i in range(26):
        h = int(rng.integers(20, 150))
        d.rectangle([x, 900 - h // 2, x + 12, 900 + h // 2], fill=CREAM)
        x += 20
    d.text((120, 1040), "歌牌读咏 · 示例音频", font=SMALL, fill=CREAM)
    d.text((CW - 120, 1020), num, font=font(FONT_NUM, 150), fill=CREAM, anchor="ra")
    # 底部色带由牌名条覆盖，留出呼吸
    d.rectangle([1180, 60, 1210, 220], fill=RED)
    return down(grain(img, 4.0, seed))

def art_terminal():
    img = canvas(CREAM)
    d = ImageDraw.Draw(img, "RGBA")
    # 顶部斜切黑带
    d.polygon([(0, 0), (CW, 0), (CW, 170), (0, 500)], fill=INK)
    d.polygon([(0, 500), (CW, 170), (CW, 210), (0, 540)], fill=RED)
    # 叠卡
    for ox, oy, col in [(0, 110, INK), (64, 168, RED)]:
        d.rectangle([240 + ox, 330 + oy, 960 + ox, 1170 + oy], outline=col, width=8)
    # 前卡
    d.rectangle([300, 380, 1020, 1230], fill=CREAM, outline=INK, width=10)
    d.rectangle([300, 380, 1020, 492], fill=INK)
    d.text((334, 436), "TERMINAL / 终端卡", font=SMALL, fill=CREAM, anchor="lm")
    # 红日 + 端
    d.ellipse([690, 620, 1090, 1020], fill=RED)
    d.text((560, 850), "端", font=font(FONT_BOLD, 400), fill=CREAM, anchor="mm",
           stroke_width=18, stroke_fill=INK)
    d.text((334, 1060), "读取此卡 / READ THIS CARD", font=SMALL, fill=INK)
    d.text((334, 1110), "初始化桌面 · 实体化一级映入", font=TINY, fill=(90, 84, 72))
    # 左下红色编号块
    d.rectangle([0, 1320, 300, 1600], fill=RED)
    d.text((46, 1360), "07", font=font(FONT_NUM, 120), fill=CREAM)
    # 细线
    d.line([(340, 1450), (CW - 80, 1450)], fill=INK, width=4)
    return down(grain(img, 4.0, 77))

# ----------------------------------------------------------------------------
# 示例音频：把用户提供的整曲按 MP3 帧切成 6 段（无需 ffmpeg）
# ----------------------------------------------------------------------------

SAMPLE_MP3 = os.environ.get(
    "SAMPLE_MP3",
    r"D:\CloudMusic\Aleile,麻枝准 - 過ぎ去りし夏.mp3",
)
SEGMENT_STARTS = [12, 44, 76, 108, 140, 172]  # 秒
SEGMENT_SECONDS = 24

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from inspect_mp3 import parse_frame, skip_id3  # noqa: E402


def cut_segments(src: str) -> dict:
    if not os.path.exists(src):
        raise SystemExit(f"找不到示例音频：{src}\n可用环境变量 SAMPLE_MP3 指定其他文件。")
    data = open(src, "rb").read()
    pos = skip_id3(data)
    frames = []
    while pos + 4 <= len(data):
        info = parse_frame(data, pos)
        if not info:
            pos += 1
            continue
        frames.append((pos, info["frame_len"], info["spf"], info["sample_rate"]))
        pos += info["frame_len"]
    if not frames:
        raise SystemExit("示例音频解析失败（不是有效的 MP3？）")

    sr = frames[0][3]
    cum = [0.0]
    for _, _, spf, rate in frames:
        cum.append(cum[-1] + spf / rate)

    out = {}
    for idx, (key, start) in enumerate(zip([t[0] for t in THEMES], SEGMENT_STARTS)):
        # 找到起点所在帧；多带一帧作为 bit reservoir 预热
        i = 0
        while i < len(frames) and cum[i] < start:
            i += 1
        i = max(0, i - 1)
        j = i
        while j < len(frames) and cum[j] - cum[i] < SEGMENT_SECONDS:
            j += 1
        blob = b"".join(data[p:p + ln] for p, ln, _, _ in frames[i:j])
        filename = f"read-{key}.mp3"
        with open(os.path.join(MEDIA, filename), "wb") as fh:
            fh.write(blob)
        duration = cum[j] - cum[i]
        out[key] = {
            "duration_ms": int(round(duration * 1000)),
            "size": len(blob),
            "segment": idx + 1,
        }
        print(f"  {filename}  {duration:.1f}s  {len(blob)/1024:.0f} KB  (源 {start}s)")
    return out

# ----------------------------------------------------------------------------
# 卡库
# ----------------------------------------------------------------------------

THEMES = [
    ("hana", "花", "はな", "01", RED, art_hana),
    ("tsuki", "月", "つき", "02", (239, 230, 213), art_tsuki),
    ("yuki", "雪", "ゆき", "03", (221, 227, 222), art_yuki),
    ("kaze", "风", "かぜ", "04", TEAL, art_kaze),
    ("umi", "海", "うみ", "05", BLUE, art_umi),
    ("hoshi", "星", "ほし", "06", (216, 165, 68), art_hoshi),
]

def build_db(audio_meta):
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    cards = []
    for key, name, kana, num, accent, _ in THEMES:
        cards.append({
            "id": f"card_{key}",
            "name": name,
            "kana": kana,
            "typeOverride": None,
            "note": f"示例人物卡。读咏「{name}」映出到本卡；本卡再映出到终端卡「初局」。",
            "coordinate": None,
            "appearance": {
                "image": f"/media/art-{key}.png",
                "border": "shu",
                "showName": True,
                "crop": {"scale": 1, "x": 0, "y": 0},
            },
            "links": ["card_terminal_first"],
            "ext": [],
            "createdAt": now,
            "updatedAt": now,
        })

    for key, name, kana, num, accent, _ in THEMES:
        meta = audio_meta[key]
        cards.append({
            "id": f"card_read_{key}",
            "name": f"咏 · {name}",
            "kana": f"よみ · {kana}",
            "typeOverride": None,
            "note": f"示例读咏卡。播放本卡挂载的音频，听者应抢「{name}」卡。",
            "coordinate": None,
            "appearance": {
                "image": f"/media/read-{key}.png",
                "border": "sumi",
                "showName": True,
                "crop": {"scale": 1, "x": 0, "y": 0},
            },
            "links": [f"card_{key}"],
            "ext": [{
                "id": f"ext_audio_{key}",
                "kind": "audio",
                "name": f"{name} · 读咏（示例 {meta['segment']:02d}）",
                "url": f"/media/read-{key}.mp3",
                "mime": "audio/mpeg",
                "size": meta["size"],
                "durationMs": meta["duration_ms"],
                "startMs": 0,
                "note": "示例曲目《過ぎ去りし夏》片段",
            }],
            "createdAt": now,
            "updatedAt": now,
        })

    cards.append({
        "id": "card_terminal_first",
        "name": "初局 · 花月",
        "kana": "しょきょく",
        "typeOverride": None,
        "note": "示例终端卡。读取后，将一级映入的六张人物卡实体化到桌面。",
        "coordinate": None,
        "appearance": {
            "image": "/media/art-terminal.png",
            "border": "kiri",
            "showName": True,
            "crop": {"scale": 1, "x": 0, "y": 0},
        },
        "links": [],
        "ext": [],
        "createdAt": now,
        "updatedAt": now,
    })

    cards.append({
        "id": "card_blank",
        "name": "空白札",
        "kana": "",
        "typeOverride": None,
        "note": "没有映入、也没有映出的空白卡。",
        "coordinate": None,
        "appearance": {"image": None, "border": "none", "showName": True, "crop": {"scale": 1, "x": 0, "y": 0}},
        "links": [],
        "ext": [],
        "createdAt": now,
        "updatedAt": now,
    })

    return {
        "version": 1,
        "app": "karuta-controller",
        "seed": True,
        "updatedAt": now,
        "settings": {"roundSeconds": 25},
        "cards": cards,
    }

def main():
    print("生成人物卡美术…")
    for key, name, kana, num, accent, fn in THEMES:
        img = fn()
        img.save(os.path.join(MEDIA, f"art-{key}.png"), optimize=True)
        print(f"  art-{key}.png")

    print("生成读咏卡美术…")
    for i, (key, name, kana, num, accent, _) in enumerate(THEMES):
        img = art_reading(num, name, accent, 100 + i)
        img.save(os.path.join(MEDIA, f"read-{key}.png"), optimize=True)
        print(f"  read-{key}.png")

    print("生成终端卡美术…")
    art_terminal().save(os.path.join(MEDIA, "art-terminal.png"), optimize=True)

    print("切分示例音频…")
    meta = cut_segments(SAMPLE_MP3)

    db = build_db(meta)
    with open(os.path.join(SEED, "db.json"), "w", encoding="utf-8") as fh:
        json.dump(db, fh, ensure_ascii=False, indent=2)
    print(f"卡库 -> seed/db.json  ({len(db['cards'])} 张卡)")

if __name__ == "__main__":
    main()

# -*- coding: utf-8 -*-
"""不依赖 ffmpeg 的 MP3 时长估算（CBR + 帧计数）。仅用于给示例音频切分时间点。"""
import os
import sys

BITRATES = {
    # (version, layer) -> kbps table
    ("1", 1): [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    ("1", 2): [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    ("1", 3): [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    ("2", 1): [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    ("2", 2): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    ("2", 3): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
SAMPLE_RATES = {
    "1": [44100, 48000, 32000],
    "2": [22050, 24000, 16000],
    "2.5": [11025, 12000, 8000],
}
SAMPLES = {("1", 1): 384, ("1", 2): 1152, ("1", 3): 1152, ("2", 1): 384, ("2", 2): 1152, ("2", 3): 576}


def skip_id3(data):
    if data[:3] != b"ID3":
        return 0
    size = (data[6] & 0x7F) << 21 | (data[7] & 0x7F) << 14 | (data[8] & 0x7F) << 7 | (data[9] & 0x7F)
    footer = 10 if (data[5] & 0x10) else 0
    return 10 + size + footer


def parse_frame(data, pos):
    if pos + 4 > len(data):
        return None
    b1, b2, b3, b4 = data[pos], data[pos + 1], data[pos + 2], data[pos + 3]
    if b1 != 0xFF or (b2 & 0xE0) != 0xE0:
        return None
    ver_bits = (b2 >> 3) & 0x03
    layer_bits = (b2 >> 1) & 0x03
    version = {0: "2.5", 2: "2", 3: "1"}.get(ver_bits)
    layer = {1: 3, 2: 2, 3: 1}.get(layer_bits)
    if not version or not layer:
        return None
    bitrate_idx = (b3 >> 4) & 0x0F
    rate_idx = (b3 >> 2) & 0x03
    padding = (b3 >> 1) & 0x01
    if bitrate_idx in (0, 15) or rate_idx == 3:
        return None
    table = BITRATES.get((version, layer))
    if not table:
        return None
    bitrate = table[bitrate_idx] * 1000
    sample_rate = SAMPLE_RATES[version][rate_idx]
    spf = SAMPLES[(version, layer)]
    if layer == 1:
        frame_len = (12 * bitrate // sample_rate + padding) * 4
    elif layer == 3 and version != "1":
        frame_len = 72 * bitrate // sample_rate + padding
    else:
        frame_len = 144 * bitrate // sample_rate + padding
    if frame_len < 24:
        return None
    return {
        "version": version, "layer": layer, "bitrate": bitrate,
        "sample_rate": sample_rate, "spf": spf, "frame_len": frame_len,
    }


def analyze(path):
    data = open(path, "rb").read()
    start = skip_id3(data)
    pos = start
    info = parse_frame(data, pos)
    if not info:
        # 搜索同步字
        pos = data.find(b"\xff", start)
        info = parse_frame(data, pos) if pos >= 0 else None
    if not info:
        raise SystemExit("无法解析 MP3 帧头")
    print(f"file          {os.path.basename(path)}")
    print(f"size          {len(data):,} bytes")
    print(f"id3 offset    {start}")
    print(f"format        MPEG{info['version']} Layer {info['layer']}  {info['bitrate']//1000} kbps  {info['sample_rate']} Hz")
    frames = 0
    samples = 0
    pos = start
    sample_rate = info["sample_rate"]
    first = True
    while pos + 4 <= len(data):
        frame = parse_frame(data, pos)
        if not frame:
            pos += 1
            continue
        if first:
            # 首帧可能是 Xing/Info 信息帧
            tag = data[pos + 4:pos + 40]
            if b"Xing" in tag or b"Info" in tag:
                print("note          first frame contains Xing/Info header")
            first = False
        frames += 1
        samples += frame["spf"]
        pos += frame["frame_len"]
    dur = samples / sample_rate
    print(f"frames        {frames}")
    print(f"duration      {dur:.2f}s  ({dur/60:.2f} min)")
    # 扫描静音不适合此处，仅给切分建议
    return dur


if __name__ == "__main__":
    analyze(sys.argv[1])

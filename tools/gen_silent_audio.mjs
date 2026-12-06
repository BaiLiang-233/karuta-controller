#!/usr/bin/env node
/**
 * 生成 `seed/media/read-*.mp3` 的静音占位音频。
 *
 * 公开仓库不能包含第三方曲目片段，因此示例牌库的读咏音频改为程序生成的静音 MP3：
 * 直接按 MPEG-1 Layer III 帧规格拼字节，不依赖 ffmpeg 或任何编码库。
 *
 * 每帧的 side info 与主数据全部为 0（part2_3_length = 0、big_values = 0），
 * 解码结果就是静音。CBR 128 kbps / 44.1 kHz / 立体声，每帧 1152 采样、417 字节。
 *
 * 用法：
 *   node tools/gen_silent_audio.mjs
 *
 * 生成后会同步更新 `seed/db.json` 里 6 个音频扩展项的 size 与 durationMs。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_DIR = path.join(HERE, '..', 'seed');
const MEDIA_DIR = path.join(SEED_DIR, 'media');

/** 与 seed/db.json 中的 ext_audio_<theme> 一一对应 */
const THEMES = ['hana', 'tsuki', 'yuki', 'kaze', 'umi', 'hoshi'];

const SAMPLE_RATE = 44100;
const SAMPLES_PER_FRAME = 1152; // MPEG-1 Layer III
const BITRATE = 128_000;
/** 无 padding 时每帧字节数：144 × 比特率 ÷ 采样率 */
const FRAME_BYTES = Math.floor((144 * BITRATE) / SAMPLE_RATE); // 417
const TARGET_MS = 24_000;
const FRAMES = Math.round((TARGET_MS / 1000) * (SAMPLE_RATE / SAMPLES_PER_FRAME)); // 919
const DURATION_MS = Math.round((FRAMES * SAMPLES_PER_FRAME * 1000) / SAMPLE_RATE); // 24007

function silentFrame() {
  // 4 字节帧头 + 全 0 的 side info / 主数据，解码为静音
  const frame = Buffer.alloc(FRAME_BYTES, 0);
  frame[0] = 0xff; // 帧同步
  frame[1] = 0xfb; // MPEG-1 · Layer III · 无 CRC
  frame[2] = 0x90; // 128 kbps（index 9）· 44.1 kHz（index 0）· 无 padding
  frame[3] = 0x00; // 立体声
  return frame;
}

const frame = silentFrame();
const audio = Buffer.concat(Array.from({ length: FRAMES }, () => frame));

fs.mkdirSync(MEDIA_DIR, { recursive: true });
for (const theme of THEMES) {
  const file = path.join(MEDIA_DIR, `read-${theme}.mp3`);
  fs.writeFileSync(file, audio);
  console.log(`  read-${theme}.mp3  ${(DURATION_MS / 1000).toFixed(3)}s  ${(audio.length / 1024).toFixed(0)} KB`);
}

// 只替换数值，保留原有 CRLF 与排版，避免整份 db.json 被重写
const dbPath = path.join(SEED_DIR, 'db.json');
let text = fs.readFileSync(dbPath, 'utf8');
const beforeSize = text.match(/"size":\s*\d+/g) || [];
const beforeDur = text.match(/"durationMs":\s*\d+/g) || [];
text = text.replace(/"size":\s*\d+/g, `"size": ${audio.length}`);
text = text.replace(/"durationMs":\s*\d+/g, `"durationMs": ${DURATION_MS}`);
JSON.parse(text); // 只要解析失败就直接抛错
fs.writeFileSync(dbPath, text);

console.log(`\nseed.json 已更新：size ${beforeSize.length} 处、durationMs ${beforeDur.length} 处 → ${audio.length} / ${DURATION_MS}`);

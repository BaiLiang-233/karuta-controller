/**
 * 导出卡包时的音频压缩。
 *
 * 规则（V0.2.2 设计）：
 *   1. 音频先裁剪到最长 2 分钟；
 *   2. 目标体积 4 MB 以内；
 *   3. 原本就 ≤2 分钟且 ≤4 MB 的音频**不做任何处理**，保持原样；
 *   4. 需要处理时用 WebCodecs 的 AudioEncoder 编成 AAC-LC，再手工封 ADTS（.aac）。
 *      96 kbps 立体声 / 64 kbps 单声道下，2 分钟约 1.4 MB / 0.9 MB，一次即可达标；
 *      万一超限，再用 48 kbps、32 kbps 重编一次（对应设计里的「进一步压缩」）。
 *
 * 浏览器不支持 AudioEncoder 时直接返回原文件，导出流程不因此失败。
 */

export const AUDIO_MAX_SECONDS = 120;
export const AUDIO_MAX_BYTES = 4 * 1024 * 1024;

/** ADTS sampling_frequency_index 表 */
const FREQ_INDEX = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

const AAC_MIME = 'audio/aac';

let sharedContext = null;

function audioContext() {
  if (!sharedContext) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    sharedContext = new Ctx();
  }
  return sharedContext;
}

export function canEncodeAudio() {
  return typeof window !== 'undefined'
    && typeof window.AudioEncoder === 'function'
    && typeof window.AudioData === 'function';
}

/** 用 <audio> 读时长，失败返回 0（不抛错） */
export function probeAudioDuration(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = document.createElement('audio');
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(value);
    };
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => {
      finish(Number.isFinite(audio.duration) ? audio.duration : 0);
    });
    audio.addEventListener('error', () => finish(0));
    setTimeout(() => finish(0), 8000);
    audio.src = url;
  });
}

/** 把 float32 平面数据喂给 AudioEncoder，返回编码后的 chunk */
async function encodeAac(buffer, { seconds, channels, bitrate }) {
  const sampleRate = buffer.sampleRate;
  const frames = Math.min(buffer.length, Math.max(1, Math.round(seconds * sampleRate)));
  const chunks = [];
  let encError = null;
  const encoder = new AudioEncoder({
    output: (chunk) => chunks.push(chunk),
    error: (err) => { encError = err; },
  });
  encoder.configure({
    codec: 'mp4a.40.2',
    sampleRate,
    numberOfChannels: channels,
    bitrate,
  });

  const planes = [];
  for (let c = 0; c < channels; c += 1) planes.push(buffer.getChannelData(c));
  const FRAME = 1024;
  for (let start = 0; start < frames; start += FRAME) {
    const count = Math.min(FRAME, frames - start);
    const data = new Float32Array(count * channels);
    for (let c = 0; c < channels; c += 1) {
      data.set(planes[c].subarray(start, start + count), c * count);
    }
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: count,
      numberOfChannels: channels,
      timestamp: Math.round((start / sampleRate) * 1e6),
      data,
    });
    encoder.encode(audioData);
    audioData.close();
  }
  await encoder.flush();
  encoder.close();
  if (encError) throw encError;
  return chunks;
}

/** 每个 AAC 帧前面加 7 字节 ADTS 头，拼成可被 <audio> 直接播放的 .aac */
function wrapAdts(chunks, sampleRate, channels) {
  const freq = FREQ_INDEX.indexOf(sampleRate);
  const idx = freq >= 0 ? freq : 3; // 兜底 48000
  const parts = [];
  for (const chunk of chunks) {
    const payload = new Uint8Array(chunk.byteLength);
    chunk.copyTo(payload);
    const length = payload.length + 7;
    const header = new Uint8Array(7);
    header[0] = 0xFF;
    header[1] = 0xF1; // MPEG-4 / Layer 0 / 无 CRC
    header[2] = (1 << 6) | (idx << 2) | ((channels >> 2) & 1); // profile = AAC-LC
    header[3] = ((channels & 3) << 6) | ((length >> 11) & 3);
    header[4] = (length >> 3) & 0xFF;
    header[5] = ((length & 7) << 5) | 0x1F;
    header[6] = 0xFC;
    parts.push(header, payload);
  }
  return new Blob(parts, { type: AAC_MIME });
}

/**
 * 按设计规则压缩一段音频。
 * @param {Blob} blob 原始音频
 * @param {{maxSeconds?:number, maxBytes?:number}} options
 * @returns {Promise<{blob:Blob, changed:boolean, mime:string, durationMs:number, size:number, reason:string}>}
 */
export async function shrinkAudio(blob, {
  maxSeconds = AUDIO_MAX_SECONDS,
  maxBytes = AUDIO_MAX_BYTES,
} = {}) {
  const original = {
    blob,
    changed: false,
    mime: blob.type || 'audio/mpeg',
    durationMs: 0,
    size: blob.size,
    reason: 'kept',
  };
  if (!canEncodeAudio()) return { ...original, reason: 'no-encoder' };

  let duration = 0;
  try {
    duration = await probeAudioDuration(blob);
  } catch { /* 读不到就当需要处理 */ }
  original.durationMs = Math.round(duration * 1000);

  // 情况①：本来就 ≤2 分钟且 ≤4 MB —— 不压缩
  if (duration > 0 && duration <= maxSeconds && blob.size <= maxBytes) {
    return original;
  }

  let buffer;
  try {
    const bytes = await blob.arrayBuffer();
    buffer = await audioContext().decodeAudioData(bytes);
  } catch {
    return { ...original, reason: 'decode-failed' };
  }

  const seconds = Math.min(buffer.duration, maxSeconds);
  const channels = Math.min(2, buffer.numberOfChannels) || 1;
  const ladder = channels === 1 ? [64000, 48000, 32000] : [96000, 48000, 32000];

  let last = null;
  for (const bitrate of ladder) {
    try {
      const chunks = await encodeAac(buffer, { seconds, channels, bitrate });
      const out = wrapAdts(chunks, buffer.sampleRate, channels);
      last = {
        blob: out, changed: true, mime: AAC_MIME, durationMs: Math.round(seconds * 1000), size: out.size, reason: `aac-${bitrate}`,
      };
      if (out.size <= maxBytes) return last;
    } catch {
      return { ...original, reason: 'encode-failed' };
    }
  }
  // 情况③：降到最低码率仍超限，返回最小的一档（仍比原文件小才有意义）
  if (last && last.size < blob.size) return last;
  return { ...original, reason: 'too-large' };
}

/**
 * 卡图导出：把卡牌渲染成 PNG（卡面 + 边框 + 名字），多选后打包成 zip。
 *
 * 说明：
 * - 按卡牌实际的显示规则绘制，包含卡图（含裁剪/跟随映出对象的规则）、边框、名字栏；
 * - **不绘制左上角的类型角标**（「人物 / 音频」这种提示）；
 * - 输出为单个 zip（内部是 store 模式，不压缩，PNG 本身已压缩）。
 */
import { cardArt, defaultArt } from './card.js';
import { typeOf } from './store.js';

const C = {
  paper3: '#f8f1e2',
  paper2: '#e7dcc4',
  ink: '#171512',
  ink3: '#5b5345',
  red: '#c63a2b',
};

/** 设计基准宽度：CSS 里的固定像素（7px 边框等）按这个比例缩放 */
const REF_WIDTH = 300;

function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('卡图加载失败'));
    img.src = src;
  });
}

function svgDataUrl(svg) {
  // 作为独立图片加载时必须有 xmlns，内联 SVG 才允许省略
  const withNs = String(svg).replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withNs)}`;
}

async function drawArt(ctx, card, W, H) {
  const art = cardArt(card);
  let img;
  if (art) {
    try {
      img = await loadImageEl(art.image);
    } catch {
      img = await loadImageEl(svgDataUrl(defaultArt(typeOf(card))));
    }
  } else {
    img = await loadImageEl(svgDataUrl(defaultArt(typeOf(card))));
  }
  const iw = img.naturalWidth || img.width || 300;
  const ih = img.naturalHeight || img.height || 400;
  const cover = Math.max(W / iw, H / ih);
  const dw = iw * cover;
  const dh = ih * cover;
  const dx = (W - dw) / 2;
  const dy = (H - dh) / 2;

  const crop = (art && art.crop) || { scale: 1, x: 0, y: 0 };
  const scale = Number(crop.scale) || 1;
  const tx = (Number(crop.x) || 0) / 100 * W;
  const ty = (Number(crop.y) || 0) / 100 * H;

  // 复刻 CSS：transform: translate(x%, y%) scale(s)，transform-origin: center
  ctx.save();
  ctx.translate(W / 2 + tx, H / 2 + ty);
  ctx.scale(scale, scale);
  ctx.translate(-W / 2, -H / 2);
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();

  // 音频卡借用映出对象的卡图时，和界面一致：盖一层 50% 黑幕
  if (art && art.derived) {
    ctx.fillStyle = 'rgba(23, 21, 18, 0.5)';
    ctx.fillRect(0, 0, W, H);
  }
  return Boolean(art && art.derived);
}

function drawFrame(ctx, border, W, H, s) {
  if (border === 'shu') {
    const w = 7 * s;
    ctx.strokeStyle = C.red;
    ctx.lineWidth = w;
    ctx.strokeRect(w / 2, w / 2, W - w, H - w);
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1.5 * s;
    ctx.strokeRect(w + 0.75 * s, w + 0.75 * s, W - 2 * w - 1.5 * s, H - 2 * w - 1.5 * s);
    ctx.fillStyle = C.ink;
    ctx.fillRect(-6 * s, -6 * s, 11 * s, 11 * s);
    ctx.fillRect(W - 5 * s, H - 5 * s, 11 * s, 11 * s);
    return;
  }
  if (border === 'sumi') {
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 2 * s;
    ctx.strokeRect(1 * s, 1 * s, W - 2 * s, H - 2 * s);
    ctx.strokeStyle = C.paper3;
    ctx.lineWidth = 4 * s;
    ctx.strokeRect(4 * s, 4 * s, W - 8 * s, H - 8 * s);
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1 * s;
    ctx.strokeRect(6.5 * s, 6.5 * s, W - 13 * s, H - 13 * s);
    return;
  }
  if (border === 'kiri') {
    const cut = 24 * s;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1.5 * s;
    ctx.strokeRect(0.75 * s, 0.75 * s, W - 1.5 * s, H - 1.5 * s);
    ctx.beginPath();
    ctx.moveTo(W - cut, 0);
    ctx.lineTo(W, cut);
    ctx.lineWidth = 5 * s;
    ctx.strokeStyle = C.red;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(W - cut, 0);
    ctx.lineTo(W, cut);
    ctx.lineWidth = 1.5 * s;
    ctx.strokeStyle = C.ink;
    ctx.stroke();
  }
}

function drawNameBar(ctx, card, W, H) {
  const u = W / 100;
  const nameFont = 8.2 * u;
  const kanaFont = 2.9 * u;
  const gap = 0.7 * u;
  const padTop = 2.6 * u;
  const padBottom = 2.2 * u;
  const nameH = nameFont * 1.12;
  const kanaH = card.kana ? kanaFont * 1.25 + gap : 0;
  const barH = Math.max(0.19 * H, nameH + kanaH + padTop + padBottom);
  const y = H - barH;

  const grad = ctx.createLinearGradient(0, y, 0, y + barH);
  grad.addColorStop(0, 'rgba(248, 241, 226, 0.93)');
  grad.addColorStop(0.42, C.paper3);
  grad.addColorStop(1, C.paper3);
  ctx.fillStyle = grad;
  ctx.fillRect(0, y, W, barH);
  ctx.fillStyle = C.ink;
  ctx.fillRect(0, y, W, 2 * (W / REF_WIDTH));

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cx = W / 2;
  const nameY = y + padTop + nameH / 2;
  ctx.fillStyle = C.ink;
  ctx.font = `700 ${nameFont}px "SimSun", "Songti SC", "Noto Serif SC", serif`;
  ctx.fillText(card.name || '未命名卡牌', cx, nameY, W - 6 * u);
  if (card.kana) {
    const y2 = nameY + nameH / 2 + gap + (kanaFont * 1.25) / 2;
    ctx.fillStyle = C.ink3;
    ctx.font = `${kanaFont}px "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${(0.1 * kanaFont).toFixed(2)}px`;
    ctx.fillText(card.kana, cx, y2, W - 6 * u);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }
}

/**
 * 把一张卡渲染成 canvas。
 * @param {object} card 卡牌对象
 * @param {{width?: number}} options 宽度像素（默认 900）
 */
export async function renderCardToCanvas(card, { width = 900 } = {}) {
  const W = Math.round(width);
  const H = Math.round((width * 4) / 3);
  const s = W / REF_WIDTH;
  const derived = Boolean(cardArt(card)?.derived);
  // 与界面一致：借用映出对象的卡图时，边框强制墨线
  const border = derived ? 'sumi' : (card.appearance?.border || 'shu');
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  ctx.save();
  if (border === 'kiri') {
    const cut = 24 * s;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(W - cut, 0);
    ctx.lineTo(W, cut);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.clip();
  }
  ctx.fillStyle = C.paper3;
  ctx.fillRect(0, 0, W, H);

  await drawArt(ctx, card, W, H);
  drawFrame(ctx, border, W, H, s);
  if (card.appearance?.showName !== false) drawNameBar(ctx, card, W, H);

  // 卡牌外框（1.5px 墨线）
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 1.5 * s;
  ctx.strokeRect(0.75 * s, 0.75 * s, W - 1.5 * s, H - 1.5 * s);
  ctx.restore();

  return canvas;
}

/* ------------------------------------------------------------------ */
/* ZIP（store 模式，无压缩）                                            */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  const dosDate = 0x21; // 1980-01-01
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    locals.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length + data.length;
  }
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...locals, ...centrals, end], { type: 'application/zip' });
}

/* ------------------------------------------------------------------ */
/* 下载                                                                */
/* ------------------------------------------------------------------ */

function safeName(name) {
  return String(name || '卡牌')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .trim()
    .slice(0, 60) || '卡牌';
}

function uniqueName(name, used) {
  let base = safeName(name);
  let candidate = `${base}.png`;
  let index = 2;
  while (used.has(candidate)) {
    candidate = `${base} (${index}).png`;
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * 导出多张卡图，打包为一个 zip 下载。
 * @returns {Promise<{count:number, bytes:number, filename:string}>}
 */
export async function exportCardImages(cards, { width = 900, onProgress = () => {} } = {}) {
  const list = (cards || []).filter(Boolean);
  if (!list.length) throw new Error('没有选中任何卡牌');
  const used = new Set();
  const entries = [];
  for (let i = 0; i < list.length; i += 1) {
    const card = list[i];
    onProgress({ current: i, total: list.length, name: card.name });
    // eslint-disable-next-line no-await-in-loop
    const canvas = await renderCardToCanvas(card, { width });
    // eslint-disable-next-line no-await-in-loop
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error(`「${card.name}」渲染失败`);
    // eslint-disable-next-line no-await-in-loop
    const data = new Uint8Array(await blob.arrayBuffer());
    entries.push({ name: uniqueName(card.name, used), data });
    onProgress({ current: i + 1, total: list.length, name: card.name });
  }
  const zip = makeZip(entries);
  const filename = `卡图导出-${stamp()}.zip`;
  downloadBlob(zip, filename);
  return { count: entries.length, bytes: zip.size, filename };
}

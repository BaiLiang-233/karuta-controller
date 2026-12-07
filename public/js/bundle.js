/**
 * 终端卡迁移：把一张终端卡连同它的全部「映入链」打包成单文件 .karuta，
 * 以及从外部卡包导入并展开为多张卡牌。
 *
 * 文件是 JSON，媒体以 base64 data URL 内嵌，方便单文件迁移 / 备份。
 */
import { api } from './api.js';
import {
  state, getCard, incoming, typeOf, normalizeCard, addCards, flushSave,
} from './store.js';
import { uid } from './ui.js';
import { shrinkAudio, AUDIO_MAX_BYTES, AUDIO_MAX_SECONDS } from './audio-shrink.js';

export const BUNDLE_FORMAT = 'karuta-terminal-bundle';
export const BUNDLE_VERSION = 1;
/** 单个卡包文件上限（V0.2.2 由 120 MB 提高到 256 MB） */
export const BUNDLE_MAX_BYTES = 256 * 1024 * 1024;

/* ------------------------------------------------------------------ */
/* 媒体工具                                                            */
/* ------------------------------------------------------------------ */

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取媒体文件失败'));
    reader.readAsDataURL(blob);
  });
}

export function dataUrlToBlob(dataUrl, fallbackMime = 'application/octet-stream') {
  if (typeof dataUrl !== 'string') throw new Error('媒体数据格式错误');
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(dataUrl);
  if (!match) throw new Error('媒体数据不是合法的 data URL');
  const mime = match[1] || fallbackMime;
  const isBase64 = Boolean(match[2]);
  const payload = match[3];
  let bytes;
  if (isBase64) {
    const binary = atob(payload);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }
  return new Blob([bytes], { type: mime });
}

function filenameFromUrl(url) {
  try {
    const path = url.startsWith('http') ? new URL(url).pathname : url;
    return path.split('/').filter(Boolean).pop() || 'media';
  } catch {
    return 'media';
  }
}

function mimeFromUrl(url) {
  const ext = (url.split('?')[0].split('.').pop() || '').toLowerCase();
  return ({
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
    wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac',
    webm: 'audio/webm', aac: 'audio/aac',
  }[ext] || 'application/octet-stream');
}

/** 上传时按媒体真实 MIME 纠正扩展名：压缩后的 AAC 不能沿用 .mp3 名字 */
const MIME_EXT = {
  'audio/aac': '.aac',
  'audio/mp4': '.m4a',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
};

function filenameForUpload(url, mime) {
  const name = filenameFromUrl(url);
  const ext = MIME_EXT[mime];
  if (!ext) return name;
  return `${name.replace(/\.[^.]+$/, '')}${ext}`;
}

/* ------------------------------------------------------------------ */
/* 导出                                                                */
/* ------------------------------------------------------------------ */

/** 收集终端卡的全部一级映入、映入的映入……（递归闭包） */
export function collectTerminalClosure(terminalId, cards = state.cards) {
  const root = cards.find((card) => card.id === terminalId);
  if (!root) throw new Error('找不到这张终端卡');
  if (root.links.length > 0) throw new Error('终端卡不能有映出关系，无法导出为卡包');
  if (getIncomingCount(root.id, cards) === 0) throw new Error('这张终端卡没有任何映入卡牌，无法导出');

  const included = new Set();
  const queue = [root.id];
  while (queue.length) {
    const id = queue.shift();
    if (included.has(id)) continue;
    included.add(id);
    for (const card of cards) {
      if (!included.has(card.id) && card.links.includes(id)) queue.push(card.id);
    }
  }
  return [...included].map((id) => cards.find((card) => card.id === id)).filter(Boolean);
}

function getIncomingCount(cardId, cards) {
  return cards.filter((card) => card.links.includes(cardId)).length;
}

export async function buildTerminalBundle(terminalId, { onProgress = () => {}, compressAudio = true } = {}) {
  const root = getCard(terminalId);
  if (!root) throw new Error('找不到这张终端卡');
  if (typeOf(root) !== 'terminal') throw new Error('只有终端卡可以导出为迁移卡包');
  if (root.links.length > 0) throw new Error('终端卡不能有映出关系');

  onProgress({ phase: 'collect', current: 0, total: 0 });
  const cards = collectTerminalClosure(terminalId);
  const includedIds = new Set(cards.map((card) => card.id));

  const mediaUrls = new Set();
  for (const card of cards) {
    if (card.appearance?.image) mediaUrls.add(card.appearance.image);
    for (const ext of card.ext || []) {
      if (ext.url) mediaUrls.add(ext.url);
    }
  }

  const media = {};
  const missingMedia = [];
  const shrunk = new Map();
  let compressedAudio = 0;
  let index = 0;
  for (const url of mediaUrls) {
    index += 1;
    onProgress({ phase: 'media', current: index, total: mediaUrls.size, label: url });
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`媒体文件不可用（${res.status}）`);
      let blob = await res.blob();
      let mime = blob.type || mimeFromUrl(url);
      if (compressAudio && mime.startsWith('audio/')) {
        // 导出前按设计压缩：裁到 2 分钟、压到 4 MB 以内
        onProgress({ phase: 'compress', current: index, total: mediaUrls.size, label: url });
        const result = await shrinkAudio(blob);
        if (result.changed) {
          blob = result.blob;
          mime = result.mime;
          shrunk.set(url, result);
          compressedAudio += 1;
        }
      }
      media[url] = {
        mime,
        dataUrl: await blobToDataUrl(blob),
      };
    } catch {
      missingMedia.push(url);
    }
  }

  onProgress({ phase: 'pack', current: cards.length, total: cards.length });
  let droppedLinks = 0;
  const outCards = cards.map((card) => {
    const clone = structuredClone(card);
    const kept = [];
    for (const link of clone.links) {
      if (includedIds.has(link)) kept.push(link);
      else droppedLinks += 1;
    }
    clone.links = kept;

    if (clone.appearance?.image && !media[clone.appearance.image]) {
      clone.appearance.image = null;
      clone.appearance.crop = { scale: 1, x: 0, y: 0 };
    }
    clone.ext = (clone.ext || [])
      .filter((ext) => ext.url && media[ext.url])
      .map((ext) => {
        const result = shrunk.get(ext.url);
        if (!result) return ext;
        const durationMs = result.durationMs || Number(ext.durationMs) || 0;
        return {
          ...ext,
          mime: result.mime,
          size: result.size,
          durationMs,
          startMs: Math.max(0, Math.min(Number(ext.startMs) || 0, Math.max(0, durationMs - 1000))),
        };
      });
    return clone;
  });

  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    app: 'karuta-controller',
    appVersion: '0.2.2',
    exportedAt: new Date().toISOString(),
    rootId: root.id,
    rootName: root.name,
    cardCount: outCards.length,
    mediaCount: Object.keys(media).length,
    compressedAudio,
    lossless: !compressAudio,
    audioRule: { maxSeconds: AUDIO_MAX_SECONDS, maxBytes: AUDIO_MAX_BYTES },
    droppedLinks,
    missingMedia: missingMedia.length,
    cards: outCards,
    media,
  };
}

export function downloadBundle(bundle, { suffix = '' } = {}) {
  const name = String(bundle.rootName || '终端卡').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 60);
  const filename = `${name}${suffix}.karuta`;
  const json = JSON.stringify(bundle);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return { filename, size: blob.size };
}

/* ------------------------------------------------------------------ */
/* 导入                                                                */
/* ------------------------------------------------------------------ */

function validateBundle(bundle) {
  if (!bundle || typeof bundle !== 'object') throw new Error('卡包内容不是有效的 JSON');
  if (bundle.format !== BUNDLE_FORMAT) throw new Error('不是可视化歌牌控制器的终端卡包');
  if (Number(bundle.version) > BUNDLE_VERSION) throw new Error('卡包版本过高，请更新软件');
  if (!Array.isArray(bundle.cards) || !bundle.cards.length) throw new Error('卡包里没有卡牌');
  if (bundle.cards.length > 2000) throw new Error('卡包卡牌数量超出限制');
  if (!bundle.rootId || !bundle.cards.some((card) => card?.id === bundle.rootId)) {
    throw new Error('卡包缺少终端卡根节点');
  }
  const ids = new Set();
  for (const card of bundle.cards) {
    if (!card || typeof card.id !== 'string' || !card.id) throw new Error('卡包中存在缺少 ID 的卡牌');
    if (ids.has(card.id)) throw new Error(`卡包中卡牌 ID 重复：${card.id}`);
    ids.add(card.id);
    if (!Array.isArray(card.links)) throw new Error(`卡牌 ${card.name || card.id} 的映射格式错误`);
  }
  const root = bundle.cards.find((card) => card.id === bundle.rootId);
  if (root.links.length > 0) throw new Error('卡包根节点不是终端卡（存在映出关系）');
  if (getIncomingCount(root.id, bundle.cards) === 0) throw new Error('卡包根节点没有任何一级映入卡牌');
  if (!bundle.media || typeof bundle.media !== 'object') bundle.media = {};
  return root;
}

/**
 * 导入 .karuta 卡包：
 * 1. 校验终端卡根节点；
 * 2. 上传内嵌媒体（服务端按内容去重）；
 * 3. 解决 ID 冲突（冲突时生成新 ID），重映射所有映入关系；
 * 4. 写入牌库。
 * 卡包外指向会被移除（保持卡包自包含）。
 */
export async function importTerminalBundle(file, { onProgress = () => {} } = {}) {
  if (!file) throw new Error('未选择卡包文件');
  if (file.size > BUNDLE_MAX_BYTES) {
    throw new Error(`卡包超过 ${Math.round(BUNDLE_MAX_BYTES / 1048576)} MB，无法导入`);
  }

  onProgress({ phase: 'read', current: 0, total: 0 });
  const text = await file.text();
  let bundle;
  try {
    bundle = JSON.parse(text);
  } catch {
    throw new Error('卡包不是有效的 JSON 文件');
  }
  const root = validateBundle(bundle);

  const entries = Object.entries(bundle.media || {});
  const mediaMap = new Map();
  let skippedMedia = 0;
  let index = 0;
  for (const [url, item] of entries) {
    index += 1;
    onProgress({ phase: 'media', current: index, total: entries.length, label: url });
    try {
      if (!item?.dataUrl) throw new Error('缺少媒体数据');
      const mime = item.mime || mimeFromUrl(url);
      const blob = dataUrlToBlob(item.dataUrl, mime);
      const uploaded = await api.upload(blob, filenameForUpload(url, blob.type || mime));
      mediaMap.set(url, uploaded.url);
    } catch {
      skippedMedia += 1;
    }
  }

  onProgress({ phase: 'cards', current: 0, total: bundle.cards.length });
  const existingIds = new Set(state.cards.map((card) => card.id));
  const usedIds = new Set(existingIds);
  const idMap = new Map();
  let collisions = 0;
  for (const card of bundle.cards) {
    let nextId = card.id;
    if (existingIds.has(card.id)) collisions += 1;
    while (usedIds.has(nextId)) nextId = uid('card');
    usedIds.add(nextId);
    idMap.set(card.id, nextId);
  }

  let droppedLinks = 0;
  const now = new Date().toISOString();
  const imported = bundle.cards.map((card) => {
    const clone = structuredClone(card);
    clone.id = idMap.get(card.id);
    const links = [];
    for (const link of clone.links || []) {
      const mapped = idMap.get(link);
      if (mapped && mapped !== clone.id) links.push(mapped);
      else droppedLinks += 1;
    }
    clone.links = [...new Set(links)];
    if (clone.appearance?.image) {
      clone.appearance.image = mediaMap.get(clone.appearance.image) || null;
    }
    clone.ext = (clone.ext || []).map((ext) => ({
      ...ext,
      url: mediaMap.get(ext.url) || '',
    })).filter((ext) => ext.url);
    clone.createdAt = now;
    clone.updatedAt = now;
    return normalizeCard(clone);
  });

  const importedRootId = idMap.get(bundle.rootId);
  if (!importedRootId) throw new Error('终端卡根节点导入失败');

  addCards(imported);
  await flushSave();

  return {
    rootId: importedRootId,
    rootName: root.name || '终端卡',
    cards: imported.length,
    mediaCount: mediaMap.size,
    skippedMedia,
    collisions,
    droppedLinks,
  };
}

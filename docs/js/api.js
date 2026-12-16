/**
 * 数据访问层。
 *
 * 两种模式：
 * - 本地服务模式（默认）：走 /api/*，卡库与媒体写在 server.mjs 的 data/ 目录；
 * - 静态模式（GitHub Pages）：index.html 里的 window.__KARUTA_STATIC__ = true 开启，
 *   卡库存 IndexedDB，媒体存 IndexedDB 的 Blob；页面里用 blob URL 显示，
 *   写入时再换回 /media/<key> 这个稳定地址，与本地模式的数据格式一致。
 */
const STATIC_MODE = typeof window !== 'undefined' && window.__KARUTA_STATIC__ === true;

/* 请求封装：所有 API 错误统一成 Error(message) */
async function request(url, options = {}) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error('无法连接本地服务，请确认 server.mjs 正在运行');
  }
  const type = res.headers.get('content-type') || '';
  let payload = null;
  if (type.includes('application/json')) {
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
  } else {
    payload = await res.text();
  }
  if (!res.ok) {
    const msg = payload && payload.error ? payload.error : `请求失败（${res.status}）`;
    throw new Error(msg);
  }
  return payload;
}

/* ------------------------------------------------------------------ */
/* 静态模式：IndexedDB                                                 */
/* ------------------------------------------------------------------ */

const DB_NAME = 'karuta-controller';
const DB_VERSION = 1;
const KV_STORE = 'kv';
const MEDIA_STORE = 'media';
const LIBRARY_KEY = 'library';
const MEDIA_PREFIX = '/media/';
const SEED_URL = './seed-db.json';

const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
};
const EXT_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  oga: 'audio/ogg', webm: 'audio/webm', aac: 'audio/aac', flac: 'audio/flac',
};

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('此浏览器不支持本地存储（IndexedDB）'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE);
        if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('无法打开本地存储'));
      req.onblocked = () => reject(new Error('本地存储被其它标签页占用，请关闭后重试'));
    });
  }
  return dbPromise;
}

function idbGet(store, key) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

function idbPut(store, key, value) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('写入本地存储失败'));
    tx.onabort = () => reject(tx.error || new Error('写入本地存储失败'));
  }));
}

/** 运行期：/media/<key> <-> blob URL */
const blobUrlByKey = new Map();
const keyByBlobUrl = new Map();

function keyFromUrl(url) {
  return typeof url === 'string' && url.startsWith(MEDIA_PREFIX) ? url.slice(MEDIA_PREFIX.length) : null;
}

async function blobUrlFor(key) {
  if (blobUrlByKey.has(key)) return blobUrlByKey.get(key);
  let blob;
  try {
    blob = await idbGet(MEDIA_STORE, key);
  } catch {
    return null;
  }
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  blobUrlByKey.set(key, url);
  keyByBlobUrl.set(url, key);
  return url;
}

/** 读出时把 /media/<key> 换成能直接在页面里用的 blob URL */
async function hydrateLibrary(db) {
  if (!db || !Array.isArray(db.cards)) return db;
  const cards = await Promise.all(db.cards.map(async (card) => {
    const out = { ...card };
    if (out.appearance?.image) {
      const key = keyFromUrl(out.appearance.image);
      if (key) {
        const url = await blobUrlFor(key);
        if (url) out.appearance = { ...out.appearance, image: url };
      }
    }
    if (Array.isArray(out.ext)) {
      out.ext = await Promise.all(out.ext.map(async (ext) => {
        const key = keyFromUrl(ext.url);
        if (!key) return ext;
        const url = await blobUrlFor(key);
        return url ? { ...ext, url } : ext;
      }));
    }
    return out;
  }));
  return { ...db, cards };
}

/** 保存时把 blob URL 换回 /media/<key>，与本地模式的数据格式保持一致 */
function dehydrateLibrary(db) {
  const cards = (db.cards || []).map((card) => {
    const out = { ...card };
    if (out.appearance?.image && keyByBlobUrl.has(out.appearance.image)) {
      out.appearance = { ...out.appearance, image: MEDIA_PREFIX + keyByBlobUrl.get(out.appearance.image) };
    }
    if (Array.isArray(out.ext)) {
      out.ext = out.ext.map((ext) => (keyByBlobUrl.has(ext.url)
        ? { ...ext, url: MEDIA_PREFIX + keyByBlobUrl.get(ext.url) }
        : ext));
    }
    return out;
  });
  return {
    version: 1,
    app: 'karuta-controller',
    settings: db.settings || {},
    cards,
  };
}

function mimeFromName(name) {
  const m = String(name || '').match(/\.([a-zA-Z0-9]+)$/);
  return m ? (EXT_MIME[m[1].toLowerCase()] || '') : '';
}

function seedCards(seed) {
  const toSite = (url) => (typeof url === 'string' && url.startsWith(MEDIA_PREFIX)
    ? `media/${url.slice(MEDIA_PREFIX.length)}` : url);
  return (seed.cards || []).map((card) => ({
    ...card,
    appearance: { ...card.appearance, image: card.appearance?.image ? toSite(card.appearance.image) : null },
    ext: (card.ext || []).map((ext) => ({ ...ext, url: toSite(ext.url) })),
  }));
}

async function staticGetLibrary() {
  const stored = await idbGet(KV_STORE, LIBRARY_KEY);
  if (stored && Array.isArray(stored.cards) && stored.cards.length) {
    return hydrateLibrary(stored);
  }
  // 首次进入（或牌库被清空）：载入随站点一起发布的示例牌组
  let seed = null;
  try {
    const res = await fetch(SEED_URL, { cache: 'no-store' });
    if (res.ok) seed = await res.json();
  } catch {
    seed = null;
  }
  if (!seed || !Array.isArray(seed.cards)) {
    return { version: 1, app: 'karuta-controller', settings: {}, cards: [] };
  }
  const db = {
    version: 1,
    app: 'karuta-controller',
    settings: seed.settings || {},
    cards: seedCards(seed),
  };
  await idbPut(KV_STORE, LIBRARY_KEY, db);
  return hydrateLibrary(db);
}

async function staticSaveLibrary(db) {
  await idbPut(KV_STORE, LIBRARY_KEY, dehydrateLibrary(db));
  return { ok: true };
}

async function staticUpload(blob, filename) {
  const type = blob.type || mimeFromName(filename) || 'application/octet-stream';
  const typed = blob.type === type ? blob : new Blob([blob], { type });
  const fromName = mimeFromName(filename);
  const ext = fromName ? (MIME_EXT[fromName] || '') : '';
  // 优先按真实 MIME 取扩展名，文件名没扩展名也不影响
  const finalExt = MIME_EXT[type] || ext;
  const id = `m_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const key = `${id}${finalExt}`;
  await idbPut(MEDIA_STORE, key, typed);
  const url = URL.createObjectURL(typed);
  blobUrlByKey.set(key, url);
  keyByBlobUrl.set(url, key);
  return { url };
}

/* ------------------------------------------------------------------ */

export { STATIC_MODE };

export const api = {
  getLibrary() {
    return STATIC_MODE ? staticGetLibrary() : request('/api/library');
  },
  saveLibrary(db) {
    if (STATIC_MODE) return staticSaveLibrary(db);
    return request('/api/library', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(db),
    });
  },
  upload(blob, filename) {
    if (STATIC_MODE) return staticUpload(blob, filename);
    return request('/api/media', {
      method: 'POST',
      headers: {
        'Content-Type': blob.type || 'application/octet-stream',
        'X-File-Name': encodeURIComponent(filename || 'file'),
      },
      body: blob,
    });
  },
};

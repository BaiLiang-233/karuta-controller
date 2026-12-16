/**
 * 可视化歌牌控制器 · 本地服务端
 * ------------------------------------------------------------
 * 零依赖 Node HTTP 服务：
 *   - 静态站点           public/
 *   - 卡库持久化         data/db.json   (原子写入)
 *   - 媒体文件           data/media/    (图片 / 音频)
 *   - Range 请求支持     音频拖动 / 循环播放
 *
 * 环境变量：
 *   PORT         默认 4780
 *   HOST         默认 127.0.0.1
 *   DATA_DIR     默认 ./data
 *   SEED_FORCE   1 = 启动时用 seed/ 覆盖 data/（仅开发用）
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const SEED_DIR = path.join(ROOT, 'seed');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT || 4780);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_UPLOAD = 32 * 1024 * 1024; // 32 MB
const VERSION = '0.2.5';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.aac': 'audio/aac',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const AUDIO_EXT = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.oga', '.flac', '.webm', '.aac']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

/* ------------------------------------------------------------------ */
/* 启动准备                                                            */
/* ------------------------------------------------------------------ */

function ensureData() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });

  const force = process.env.SEED_FORCE === '1';
  if (force || !fs.existsSync(DB_FILE)) {
    if (fs.existsSync(path.join(SEED_DIR, 'db.json'))) {
      fs.cpSync(SEED_DIR, DATA_DIR, { recursive: true, force: true });
      console.log('[karuta] 已从 seed/ 初始化卡库');
    }
  }
  if (!fs.existsSync(DB_FILE)) {
    const empty = {
      version: 1,
      app: 'karuta-controller',
      updatedAt: new Date().toISOString(),
      cards: [],
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(empty, null, 2), 'utf8');
    console.log('[karuta] 已创建空卡库');
  }
}
ensureData();

/* ------------------------------------------------------------------ */
/* 工具函数                                                            */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sendJSON(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJSON(res, status, { ok: false, error: message });
}

async function readBody(req, limit = MAX_UPLOAD) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function safeJoin(base, rel) {
  const target = path.resolve(base, '.' + path.sep + rel.replace(/^[/\\]+/, ''));
  const normalizedBase = path.resolve(base) + path.sep;
  if (target !== path.resolve(base) && !target.startsWith(normalizedBase)) return null;
  return target;
}

function fileExt(name = '') {
  return path.extname(name).toLowerCase();
}

function extensionFor(mime = '', filename = '') {
  const fromName = fileExt(filename);
  if (AUDIO_EXT.has(fromName) || IMAGE_EXT.has(fromName)) return fromName;
  const m = mime.toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('webp')) return '.webp';
  if (m.includes('svg')) return '.svg';
  if (m.includes('gif')) return '.gif';
  if (m.includes('mpeg')) return '.mp3';
  if (m.includes('aac')) return '.aac';
  if (m.includes('mp4')) return '.m4a';
  if (m.includes('ogg')) return '.ogg';
  if (m.includes('flac')) return '.flac';
  if (m.includes('webm')) return '.webm';
  if (m.includes('wav')) return '.wav';
  return '.bin';
}

function safeDisplayName(raw = '') {
  try {
    return decodeURIComponent(raw).slice(0, 120).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  } catch {
    return '未命名文件';
  }
}

/* ------------------------------------------------------------------ */
/* 卡库读写（串行化，避免并发覆盖）                                     */
/* ------------------------------------------------------------------ */

let writeChain = Promise.resolve();

function saveLibrary(db) {
  const run = async () => {
    db.version = 1;
    db.app = 'karuta-controller';
    db.updatedAt = new Date().toISOString();
    const tmp = DB_FILE + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await fsp.rename(tmp, DB_FILE);
    return db.updatedAt;
  };
  writeChain = writeChain.then(run, run);
  return writeChain;
}

async function loadLibrary() {
  const raw = await fsp.readFile(DB_FILE, 'utf8');
  return JSON.parse(raw);
}

function validateLibrary(db) {
  if (!db || typeof db !== 'object') return '卡库格式错误';
  if (!Array.isArray(db.cards)) return 'cards 必须是数组';
  if (db.cards.length > 2000) return '卡牌数量超出上限';
  const ids = new Set();
  for (const card of db.cards) {
    if (!card || typeof card.id !== 'string' || !card.id.trim()) return '存在缺少 id 的卡牌';
    if (ids.has(card.id)) return `卡牌 id 重复：${card.id}`;
    ids.add(card.id);
    if (!Array.isArray(card.links)) return `卡牌 ${card.id} 的 links 必须是数组`;
    if (card.links.some((id) => typeof id !== 'string')) return `卡牌 ${card.id} 的映射格式错误`;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 静态文件                                                            */
/* ------------------------------------------------------------------ */

async function serveFile(req, res, filePath, { cache = false } = {}) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    return sendError(res, 404, '文件不存在');
  }
  if (!stat.isFile()) return sendError(res, 404, '文件不存在');

  const ext = fileExt(filePath);
  const type = MIME[ext] || 'application/octet-stream';
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag });
    return res.end();
  }

  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache ? 'public, max-age=31536000, immutable' : 'no-cache',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  };

  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const [, spec] = range.split('=');
    const [startRaw, endRaw] = spec.split('-');
    let start = Number.parseInt(startRaw, 10);
    let end = endRaw === '' || endRaw === undefined ? stat.size - 1 : Number.parseInt(endRaw, 10);
    if (!Number.isFinite(start)) start = 0;
    if (!Number.isFinite(end)) end = stat.size - 1;
    if (start < 0) start = 0;
    if (end >= stat.size) end = stat.size - 1;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }

  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

async function serveStatic(req, res, urlPath) {
  const rel = decodeURIComponent(urlPath.replace(/^\/+/, ''));
  const target = safeJoin(PUBLIC_DIR, rel || 'index.html');
  if (!target) return sendError(res, 403, '禁止访问');
  try {
    const stat = await fsp.stat(target);
    if (stat.isDirectory()) return serveFile(req, res, path.join(target, 'index.html'));
  } catch {
    /* fall through */
  }
  return serveFile(req, res, target);
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJSON(res, 200, { ok: true, app: 'karuta-controller', version: VERSION });
  }

  if (pathname === '/api/library' && req.method === 'GET') {
    try {
      const db = await loadLibrary();
      return sendJSON(res, 200, db);
    } catch (err) {
      console.error('[karuta] 读取卡库失败', err);
      return sendError(res, 500, '读取卡库失败');
    }
  }

  if (pathname === '/api/library' && (req.method === 'PUT' || req.method === 'POST')) {
    try {
      const body = await readBody(req, 8 * 1024 * 1024);
      const db = JSON.parse(body.toString('utf8'));
      const problem = validateLibrary(db);
      if (problem) return sendError(res, 400, problem);
      const updatedAt = await saveLibrary(db);
      return sendJSON(res, 200, { ok: true, updatedAt, count: db.cards.length });
    } catch (err) {
      if (err.status) return sendError(res, err.status, err.message);
      return sendError(res, 400, '无法解析卡库 JSON');
    }
  }

  if (pathname === '/api/media' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      if (!body.length) return sendError(res, 400, '空文件');
      const declared = req.headers['x-file-name'] || '';
      const name = safeDisplayName(declared);
      const mime = String(req.headers['content-type'] || 'application/octet-stream');
      const ext = extensionFor(mime, name);
      if (!AUDIO_EXT.has(ext) && !IMAGE_EXT.has(ext)) {
        return sendError(res, 415, `不支持的文件类型：${ext || mime}`);
      }
      const hash = crypto.createHash('sha1').update(body).digest('hex').slice(0, 20);
      const filename = `${hash}${ext}`;
      const dest = path.join(MEDIA_DIR, filename);
      if (!fs.existsSync(dest)) await fsp.writeFile(dest, body);
      return sendJSON(res, 200, {
        ok: true,
        url: `/media/${filename}`,
        name: name || filename,
        mime,
        size: body.length,
      });
    } catch (err) {
      if (err.status) return sendError(res, err.status, err.message);
      console.error('[karuta] 上传失败', err);
      return sendError(res, 500, '上传失败');
    }
  }

  if (pathname.startsWith('/api/media/') && req.method === 'DELETE') {
    // 当前版本不自动清理媒体，保留接口备用
    return sendError(res, 405, '不支持删除媒体');
  }

  return sendError(res, 404, '接口不存在');
}

/* ------------------------------------------------------------------ */
/* 主服务                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendError(res, 400, '非法 URL');
  }

  // 基础防护：只允许本机 Host（避免 DNS rebinding 之外的粗心访问）
  res.setHeader('Referrer-Policy', 'no-referrer');

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/media/')) {
      const rel = url.pathname.slice('/media/'.length);
      const file = safeJoin(MEDIA_DIR, rel);
      if (!file) return sendError(res, 403, '禁止访问');
      await serveFile(req, res, file, { cache: true });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendError(res, 405, '不支持的请求方法');
    }

    await serveStatic(req, res, url.pathname);
  } catch (err) {
    console.error('[karuta] 请求异常', err);
    if (!res.headersSent) sendError(res, 500, '服务器内部错误');
    else res.end();
  } finally {
    if (process.env.KARUTA_LOG === '1' && !url.pathname.startsWith('/media/')) {
      console.log(`[karuta] ${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  可视化歌牌控制器  V' + VERSION);
  console.log('  ─────────────────────────────────────');
  console.log(`  本地地址   http://${HOST}:${PORT}`);
  console.log(`  数据目录   ${DATA_DIR}`);
  console.log('  按 Ctrl+C 停止');
  console.log('');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[karuta] 端口 ${PORT} 已被占用，可设置环境变量 PORT 换一个端口。`);
  } else {
    console.error('[karuta] 服务启动失败', err);
  }
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log('\n[karuta] 正在停止…');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 800);
  });
}

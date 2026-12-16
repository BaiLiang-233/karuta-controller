// V0.2.5 静态站（GitHub Pages）：示例牌组、IndexedDB 持久化、.karuta 导入
// 用本地 HTTP 服务器把 docs/ 挂在 /karuta-controller/ 下，模拟项目页路径。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(__dirname, '..', 'docs');
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.ico': 'image/x-icon',
};

const PREFIX = '/karuta-controller/';

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    res.end('bad');
    return;
  }
  if (pathname === PREFIX.replace(/\/$/, '')) {
    res.writeHead(301, { Location: PREFIX });
    res.end();
    return;
  }
  if (!pathname.startsWith(PREFIX)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  let rel = pathname.slice(PREFIX.length) || 'index.html';
  const file = path.resolve(SITE_ROOT, rel);
  if (!file.startsWith(SITE_ROOT)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const PORT = server.address().port;
const BASE = `http://127.0.0.1:${PORT}${PREFIX}`;

async function setFileInput(cdp, selector, filePath) {
  const { root } = await cdp.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error(`找不到文件输入：${selector}`);
  await cdp.send('DOM.setFileInputFiles', { files: [filePath], nodeId });
}

const { cdp, close } = await launch();
try {
  if (!fs.existsSync(path.join(SITE_ROOT, 'index.html'))) {
    throw new Error('docs/ 还不存在：先运行 node tools/build-site.mjs');
  }

  await cdp.send('Page.navigate', { url: BASE });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 15000);
  await cdp.waitFor(`document.querySelectorAll('.lib-item').length > 0`, 15000);

  /* ---------- 1. 静态模式与示例牌组 ---------- */
  const flags = await cdp.eval(`({
    staticFlag: window.__KARUTA_STATIC__ === true,
    conn: document.getElementById('connText')?.textContent || '',
    cards: document.querySelectorAll('.lib-item').length,
    badRequests: 0,
  })`);
  check('静态模式已开启', flags.staticFlag === true);
  check('顶栏显示浏览器本地', flags.conn === '浏览器本地', flags.conn);
  check('示例牌组已载入（14 张）', flags.cards === 14, `${flags.cards} 张`);

  // 示例牌组的图片（相对路径 media/...）能正常显示；先滚到底触发懒加载
  await cdp.eval(`window.scrollTo(0, document.body.scrollHeight)`);
  await cdp.waitFor(`(() => {
    const imgs = [...document.querySelectorAll('.kcard-art img')];
    return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
  })()`, 15000).catch(() => {});
  const imgInfo = await cdp.eval(`(() => {
    const imgs = [...document.querySelectorAll('.kcard-art img')];
    return { total: imgs.length, ok: imgs.filter((i) => i.complete && i.naturalWidth > 0).length };
  })()`);
  check('示例牌组图片正常显示', imgInfo.total > 0 && imgInfo.ok === imgInfo.total, `${imgInfo.ok}/${imgInfo.total}`);
  await cdp.eval(`window.scrollTo(0, 0)`);
  await sleep(200);
  await cdp.shot(shot('65-static-seed.png'));

  /* ---------- 2. 修改卡牌 → 保存 → 刷新后还在（IndexedDB） ---------- */
  await cdp.eval(`(async () => {
    const s = await import(new URL('js/store.js', location.href).href);
    const card = s.state.cards[0];
    s.updateCard(card.id, { name: '静态保存测试' });
    await s.flushSave();
  })()`).catch(async () => {
    // updateCard 可能不存在，直接用 setState 风格：改名字后触发保存
    await cdp.eval(`(async () => {
      const s = await import(new URL('js/store.js', location.href).href);
      const card = s.state.cards[0];
      card.name = '静态保存测试';
      s.touchCard(card);
      await s.flushSave();
    })()`);
  });
  await sleep(300);
  const savedName = await cdp.eval(`(async () => {
    const s = await import(new URL('js/store.js', location.href).href);
    return s.state.cards[0]?.name || '';
  })()`);
  check('改名已触发保存', savedName === '静态保存测试', savedName);

  await cdp.send('Page.reload');
  await cdp.waitFor(`document.body.dataset.view === 'library' && document.querySelectorAll('.lib-item').length > 0`, 15000);
  await sleep(400);
  const afterReload = await cdp.eval(`(async () => {
    const s = await import(new URL('js/store.js', location.href).href);
    return { first: s.state.cards[0]?.name || '', count: s.state.cards.length };
  })()`);
  check('刷新后修改仍在（IndexedDB）', afterReload.first === '静态保存测试' && afterReload.count === 14, `${afterReload.first} / ${afterReload.count}`);

  /* ---------- 3. 导入 .karuta 卡包（素材写入 IndexedDB） ---------- */
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karuta-static-'));
  const bundlePath = path.join(tmpDir, 'static-test.karuta');
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const bundle = {
    format: 'karuta-terminal-bundle',
    version: 1,
    app: 'karuta-controller',
    rootId: 'static_root',
    cards: [
      {
        id: 'static_root', name: '静态终端', kana: '', note: '', typeOverride: 'terminal',
        links: [], ext: [], appearance: { image: null, border: 'shu', showName: true, crop: { scale: 1, x: 0, y: 0 } },
      },
      {
        id: 'static_char', name: '静态人物', kana: '', note: '', typeOverride: null,
        links: ['static_root'], ext: [],
        appearance: { image: '/media/pix.png', border: 'shu', showName: true, crop: { scale: 1, x: 0, y: 0 } },
      },
    ],
    media: {
      '/media/pix.png': { mime: 'image/png', dataUrl: `data:image/png;base64,${png.toString('base64')}` },
    },
  };
  fs.writeFileSync(bundlePath, JSON.stringify(bundle));

  await cdp.eval(`document.querySelector('#importTerminal').click()`);
  await cdp.waitFor(`!!document.querySelector('#importFile')`, 5000);
  await setFileInput(cdp, '#importFile', bundlePath);
  await cdp.waitFor(`document.querySelectorAll('.lib-item').length >= 16`, 20000);
  await sleep(500);

  const imported = await cdp.eval(`(async () => {
    const s = await import(new URL('js/store.js', location.href).href);
    const names = s.state.cards.map((c) => c.name);
    const char = s.state.cards.find((c) => c.name === '静态人物');
    const img = char?.appearance?.image || '';
    return {
      count: s.state.cards.length,
      hasTerminal: names.includes('静态终端'),
      hasChar: names.includes('静态人物'),
      isBlob: img.startsWith('blob:'),
    };
  })()`);
  check('导入后卡牌数增加（16 张）', imported.count === 16, `${imported.count} 张`);
  check('导入终端卡与人物卡', imported.hasTerminal && imported.hasChar);
  check('导入素材以 blob URL 挂载', imported.isBlob === true);
  await cdp.shot(shot('66-static-imported.png'));

  /* ---------- 4. 刷新后导入的卡和素材还在 ---------- */
  await cdp.send('Page.reload');
  await cdp.waitFor(`document.body.dataset.view === 'library' && document.querySelectorAll('.lib-item').length >= 16`, 15000);
  await sleep(600);
  const persisted = await cdp.eval(`(async () => {
    const s = await import(new URL('js/store.js', location.href).href);
    const char = s.state.cards.find((c) => c.name === '静态人物');
    const img = char?.appearance?.image || '';
    let loaded = false;
    if (img) {
      loaded = await new Promise((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el.naturalWidth > 0);
        el.onerror = () => resolve(false);
        el.src = img;
      });
    }
    return { count: s.state.cards.length, isBlob: img.startsWith('blob:'), loaded };
  })()`);
  check('刷新后导入卡牌仍存在', persisted.count === 16, `${persisted.count} 张`);
  check('刷新后素材仍可显示', persisted.isBlob === true && persisted.loaded === true);

  /* ---------- 5. 编辑器与导出功能在静态模式下可用 ---------- */
  await cdp.eval(`location.hash = '#/editor/${'static_char'}'`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 10000);
  await sleep(600);
  const editorOk = await cdp.eval(`(() => ({
    view: document.body.dataset.view,
    name: document.querySelector('#nameInput')?.value || '',
  }))()`);
  check('静态模式下编辑器可用', editorOk.view === 'editor' && editorOk.name === '静态人物', editorOk.name);

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  fs.rmSync(tmpDir, { recursive: true, force: true });
} finally {
  await close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

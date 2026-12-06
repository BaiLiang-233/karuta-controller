// 迁移设计：终端卡包导出 / 导入 / 递归映入 / 媒体内嵌 / ID 冲突重映射
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
const DOWNLOADS = path.join(ROOT, 'test-downloads');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });
for (const f of fs.readdirSync(DOWNLOADS)) fs.rmSync(path.join(DOWNLOADS, f), { force: true, recursive: true });

const SOURCE = process.env.BUNDLE_SOURCE || 'http://127.0.0.1:4781/';
const TARGET = process.env.BUNDLE_TARGET || 'http://127.0.0.1:4782/';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

async function waitForDownload(timeout = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const files = fs.readdirSync(DOWNLOADS).filter((name) => name.endsWith('.karuta'));
    const partial = fs.readdirSync(DOWNLOADS).some((name) => name.endsWith('.crdownload'));
    if (files.length && !partial) {
      const file = path.join(DOWNLOADS, files[0]);
      const a = fs.statSync(file).size;
      await sleep(500);
      const b = fs.statSync(file).size;
      if (a === b && a > 0) return file;
    }
    await sleep(300);
  }
  throw new Error('等待下载超时');
}

async function setFileInput(cdp, selector, filePath) {
  const { root } = await cdp.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error(`找不到文件输入：${selector}`);
  await cdp.send('DOM.setFileInputFiles', { files: [filePath], nodeId });
}

const { cdp, close } = await launch();
try {
  await cdp.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: DOWNLOADS,
    eventsEnabled: true,
  });

  // 1) 从牌库导出终端卡包
  await cdp.send('Page.navigate', { url: SOURCE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);
  await cdp.waitFor(`document.querySelectorAll('.lib-item').length > 0`, 12000);
  const exportButtons = await cdp.eval(`document.querySelectorAll('[data-action="export"]').length`);
  check('终端卡导出入口', exportButtons === 1, `${exportButtons} 个`);
  await cdp.eval(`document.querySelector('.lib-item[data-id="card_terminal_first"] [data-action="export"]').click()`);
  const bundleFile = await waitForDownload();
  check('导出文件下载', bundleFile.endsWith('.karuta'), path.basename(bundleFile));

  const bundle = JSON.parse(fs.readFileSync(bundleFile, 'utf8'));
  const sizeMb = fs.statSync(bundleFile).size / 1024 / 1024;
  check('卡包格式', bundle.format === 'karuta-terminal-bundle' && bundle.rootId === 'card_terminal_first');
  check('递归映入闭包', bundle.cards.length === 13, `${bundle.cards.length} 张卡`);
  check('媒体内嵌', bundle.mediaCount === 19 && Object.keys(bundle.media).length === 19, `${bundle.mediaCount} 个媒体 · ${sizeMb.toFixed(1)} MB`);
  const external = bundle.cards.some((card) => card.links.some((id) => !bundle.cards.some((c) => c.id === id)));
  check('卡包自包含', !external);
  const audioExt = bundle.cards.flatMap((card) => card.ext || []).find((ext) => ext.url);
  const mediaOk = audioExt && String(bundle.media[audioExt.url]?.dataUrl || '').startsWith('data:audio/mpeg');
  check('音频以 data URL 打包', Boolean(mediaOk));

  // 2) 编辑器导出按钮的显隐
  await cdp.eval(`location.hash = '#/editor/card_terminal_first'`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 12000);
  await sleep(400);
  const terminalBtn = await cdp.eval(`!document.querySelector('#exportCard').classList.contains('is-hidden')`);
  check('终端卡编辑器导出按钮', terminalBtn);
  await cdp.eval(`location.hash = '#/editor/card_hana'`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 12000);
  await sleep(400);
  const nonTerminalHidden = await cdp.eval(`document.querySelector('#exportCard').classList.contains('is-hidden')`);
  check('非终端卡隐藏导出按钮', nonTerminalHidden);

  // 3) 导入到空牌库
  await cdp.send('Page.navigate', { url: TARGET + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);
  await sleep(600);
  const emptyCount = await cdp.eval(`window.__karuta.state.cards.length`);
  check('目标牌库为空', emptyCount === 0);
  await setFileInput(cdp, '#importFile', bundleFile);
  await cdp.waitFor(`document.querySelector('.bundle-summary')`, 90000);
  await sleep(500);
  const importedCount = await cdp.eval(`window.__karuta.state.cards.length`);
  const counts = await cdp.eval(`(async()=>{const s=await import('/js/store.js'); const out={}; for(const c of s.state.cards){const t=s.typeOf(c); out[t]=(out[t]||0)+1;} return out;})()`);
  check('导入展开为多张卡', importedCount === 13, `${importedCount} 张`);
  check('类型结构完整', counts.terminal === 1 && counts.character === 6 && counts.audio === 6, JSON.stringify(counts));
  const poolInfo = await cdp.eval(`(async()=>{const s=await import('/js/store.js'); const t=s.terminalCards()[0]; const p=s.poolFromTerminals([t.id]); return {terminals:s.terminalCards().length, pool:p.pool.length, duplicates:p.duplicates, root:t.name};})()`);
  check('终端卡一级映入可用', poolInfo.terminals === 1 && poolInfo.pool === 6, `${poolInfo.root} · 牌堆 ${poolInfo.pool}`);
  const mediaStatus = await cdp.eval(`(async()=>{const s=await import('/js/store.js'); const char=s.state.cards.find(c=>c.id.startsWith('card_')&&c.appearance.image&&c.links.length===1); const audio=s.state.cards.flatMap(c=>c.ext||[]).find(e=>e.url); const a=await fetch(char.appearance.image); const b=await fetch(audio.url); return {image:a.status, audio:b.status};})()`);
  check('导入媒体可访问', mediaStatus.image === 200 && mediaStatus.audio === 200, JSON.stringify(mediaStatus));
  await cdp.shot(path.join(OUT, '27-import-summary.png'));
  await cdp.eval(`[...document.querySelectorAll('.modal-foot .btn')].find(b=>b.innerText.includes('留在牌库')).click()`);
  await sleep(500);
  await cdp.shot(path.join(OUT, '28-imported-library.png'));

  // 4) 导入到已有牌库：ID 冲突重映射
  await cdp.send('Page.navigate', { url: SOURCE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);
  await cdp.waitFor(`window.__karuta.state.cards.length > 0`, 12000);
  const before = await cdp.eval(`window.__karuta.state.cards.length`);
  await setFileInput(cdp, '#importFile', bundleFile);
  await cdp.waitFor(`document.querySelector('.bundle-summary')`, 90000);
  await sleep(500);
  const after = await cdp.eval(`window.__karuta.state.cards.length`);
  const summaryText = await cdp.eval(`document.querySelector('.bundle-summary').innerText.replace(/\\n+/g, ' | ')`);
  check('ID 冲突重映射', after === before + 13 && summaryText.includes('ID 冲突'), `${before} → ${after}`);
  await cdp.shot(path.join(OUT, '29-import-collision.png'));

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

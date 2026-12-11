// V0.2.3 卡图导出：多选模式、渲染内容（卡面/边框/名字、不含类型角标）、zip 打包
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.IMAGE_URL || 'http://127.0.0.1:4795/';
const DOWNLOADS = fs.mkdtempSync(path.join(os.tmpdir(), 'karuta-dl-'));
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

function findZip() {
  try {
    const files = fs.readdirSync(DOWNLOADS).filter((f) => f.endsWith('.zip'));
    return files.length ? path.join(DOWNLOADS, files[0]) : null;
  } catch {
    return null;
  }
}

function readEocd(file) {
  const buf = fs.readFileSync(file);
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return {
        entries: buf.readUInt16LE(i + 10),
        centralSize: buf.readUInt32LE(i + 12),
        centralOffset: buf.readUInt32LE(i + 16),
        size: buf.length,
        signatureOk: buf.readUInt32LE(0) === 0x04034b50,
      };
    }
  }
  return null;
}

const { cdp, close } = await launch();
try {
  try {
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS });
  } catch {
    try {
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS });
    } catch { /* 下载目录可能不可控，测试会在后面报出来 */ }
  }

  await cdp.send('Page.navigate', { url: BASE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library' && document.querySelectorAll('.lib-item').length > 2`, 15000);
  await sleep(600);

  /* ---------- 1. 工具栏只多一个按钮，多选模式 ---------- */
  check('牌库有「多选」按钮', await cdp.eval(`!!document.querySelector('#multiSelect')`));
  const actionCount = await cdp.eval(`document.querySelectorAll('.page-actions .btn, .page-actions a.btn').length`);
  check('工具栏按钮数量受控（≤5）', actionCount <= 5, `${actionCount} 个`);

  await cdp.eval(`document.querySelector('#multiSelect').click()`);
  await sleep(300);
  check('多选模式开启', await cdp.eval(`!document.querySelector('#selectBar').hidden`));
  check('网格进入多选态', await cdp.eval(`document.querySelector('#cardGrid').classList.contains('is-selecting')`));
  check('卡牌显示勾选框', await cdp.eval(`getComputedStyle(document.querySelector('.lib-item .lib-check')).display !== 'none'`));

  /* ---------- 2. 选择两张并导出 ---------- */
  await cdp.eval(`(() => {
    const items = [...document.querySelectorAll('.lib-item .lib-card-wrap')];
    items[0].click();
    items[1].click();
  })()`);
  await sleep(300);
  check('计数为 2', (await cdp.eval(`document.querySelector('#selectCount').textContent`)).includes('2'));
  check('两张卡被标记选中', (await cdp.eval(`document.querySelectorAll('.lib-item.is-selected').length`)) === 2);
  await cdp.shot(shot('62-image-export-select.png'));

  await cdp.eval(`document.querySelector('#exportImages').click()`);
  await cdp.waitFor(`!!document.querySelector('.image-progress')`, 8000);
  let zipPath = null;
  for (let i = 0; i < 80 && !zipPath; i += 1) {
    await sleep(250);
    zipPath = findZip();
  }
  check('导出生成了 zip', !!zipPath, zipPath ? path.basename(zipPath) : '未找到下载文件');
  if (zipPath) {
    const info = readEocd(zipPath);
    check('zip 结构正确', !!info && info.signatureOk, info ? JSON.stringify({ entries: info.entries, size: info.size }) : 'EOCD 未找到');
    check('zip 内含 2 张卡图', !!info && info.entries === 2, info ? `${info.entries} 项` : '');
    check('zip 体积合理', !!info && info.size > 20000, info ? `${(info.size / 1024).toFixed(0)} KB` : '');
  }

  await cdp.waitFor(`!document.querySelector('.image-progress')`, 20000).catch(() => {});

  /* ---------- 3. 渲染内容 ---------- */
  const rendered = await cdp.eval(`(async () => {
    const { renderCardToCanvas } = await import('/js/card-image.js');
    const s = await import('/js/store.js');
    const card = s.state.cards.find((c) => (c.appearance?.border || 'shu') === 'shu' && c.appearance?.showName !== false);
    const canvas = await renderCardToCanvas(card, { width: 900 });
    const ctx = canvas.getContext('2d');
    const at = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return {
      name: card.name,
      w: canvas.width,
      h: canvas.height,
      border: at(15, 600),      // 左侧朱印边框（避开外侧墨线）
      inner: at(450, 40),       // 上部卡面
      bottom: at(450, 1150),    // 名字栏
    };
  })()`);
  check('渲染尺寸 900×1200', rendered.w === 900 && rendered.h === 1200, `${rendered.w}×${rendered.h}`);
  check('朱印边框为红色', rendered.border[0] > 150 && rendered.border[1] < 110, JSON.stringify(rendered.border));
  check('名字栏为纸色', rendered.bottom[0] > 220 && rendered.bottom[1] > 215 && rendered.bottom[2] > 200, JSON.stringify(rendered.bottom));

  // 类型角标不应被绘制：空白卡默认牌面顶部是黑色色带，角标区域在其下方应为纸色
  const badge = await cdp.eval(`(async () => {
    const { renderCardToCanvas } = await import('/js/card-image.js');
    const canvas = await renderCardToCanvas({
      id: 'tmp', name: '角标检查', kana: '', note: '', typeOverride: 'blank', links: [], ext: [],
      appearance: { image: null, border: 'none', showName: true, crop: { scale: 1, x: 0, y: 0 } },
    }, { width: 900 });
    const ctx = canvas.getContext('2d');
    const at = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return { badgeArea: at(70, 70), paper: at(450, 70) };
  })()`);
  const dark = (px) => px[0] < 60 && px[1] < 60 && px[2] < 60;
  check('未绘制类型角标', !dark(badge.badgeArea), JSON.stringify(badge.badgeArea));

  /* ---------- 3b. 借用映出对象卡图：墨线边框 + 压暗 ---------- */
  const derived = await cdp.eval(`(async () => {
    const { renderCardToCanvas } = await import('/js/card-image.js');
    const s = await import('/js/store.js');
    const target = s.state.cards.find((c) => c.name === '花' && c.appearance?.image);
    if (!target) return { skip: true };
    const audio = s.createCard({ name: '派生测试音频', typeOverride: 'audio' });
    s.addLink(audio.id, target.id);
    const read = (canvas, x, y) => {
      const ctx = canvas.getContext('2d');
      return Array.from(ctx.getImageData(x, y, 1, 1).data);
    };
    const targetCanvas = await renderCardToCanvas(target, { width: 900 });
    const derivedCanvas = await renderCardToCanvas(audio, { width: 900 });
    const result = {
      skip: false,
      border: read(derivedCanvas, 3, 600),
      targetArt: read(targetCanvas, 450, 260),
      derivedArt: read(derivedCanvas, 450, 260),
    };
    s.deleteCard(audio.id);
    await s.flushSave();
    return result;
  })()`);
  if (derived.skip) {
    check('借用卡图：墨线边框 + 压暗（样本缺失，跳过）', true, 'skipped');
  } else {
    const b = derived.border;
    check('借用卡图时边框为墨线', b[0] < 90 && b[1] < 90 && b[2] < 90, JSON.stringify(b));
    const ratio = derived.derivedArt[0] / Math.max(1, derived.targetArt[0]);
    check('借用卡图时压暗约 50%', ratio > 0.35 && ratio < 0.65, `ratio=${ratio.toFixed(2)}`);
  }

  /* ---------- 4. 退出多选 ---------- */
  await cdp.eval(`document.querySelector('[data-sel="exit"]').click()`);
  await sleep(300);
  check('退出多选后隐藏选择栏', await cdp.eval(`document.querySelector('#selectBar').hidden`));
  check('退出后清空选择', await cdp.eval(`document.querySelectorAll('.lib-item.is-selected').length === 0`));

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
  try { fs.rmSync(DOWNLOADS, { recursive: true, force: true }); } catch { /* noop */ }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

// 编辑器交互检查（使用独立测试数据目录的服务器）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:4781/';
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE + '#/editor/card_hana' });
  await cdp.waitFor(`document.body.dataset.view === 'editor' && !!document.querySelector('#previewCard .kcard')`, 12000);
  await sleep(700);
  check('编辑器打开示例卡', (await cdp.eval(`document.querySelector('#nameInput').value`)) === '花');
  await cdp.shot(shot('10-editor-top.png'));

  // 边框切换
  await cdp.eval(`document.querySelector('[data-border="kiri"]').click()`);
  await sleep(250);
  check('边框切换', await cdp.eval(`document.querySelector('#previewCard .kcard').classList.contains('border-kiri')`));
  await cdp.eval(`document.querySelector('[data-border="shu"]').click()`);

  // 缩放
  await cdp.eval(`const r=document.querySelector('#zoomRange'); r.value='140'; r.dispatchEvent(new Event('input',{bubbles:true}));`);
  await sleep(200);
  const scale = await cdp.eval(`getComputedStyle(document.querySelector('#previewCard .kcard-art img')).getPropertyValue('--crop-s')`);
  check('卡图缩放', String(scale).trim() === '1.4', `scale=${scale}`);

  // 滚动到映射区
  await cdp.eval(`document.querySelector('#panel-links').scrollIntoView({block:'start'}); window.scrollBy(0,-90);`);
  await sleep(500);
  await cdp.shot(shot('11-editor-links.png'));
  const linkRows = await cdp.eval(`document.querySelectorAll('#outList .link-row').length`);
  check('映出列表', linkRows === 1, `${linkRows} 条`);

  // 打开映出选择器：人物卡默认只显示 空白卡 / 终端卡
  await cdp.eval(`document.querySelector('#fireLink').click()`);
  await cdp.waitFor(`!!document.querySelector('#pickerGrid')`);
  await sleep(300);
  const audioHidden = await cdp.eval(`!document.querySelector('#pickerGrid .picker-item[data-id="card_read_tsuki"]')`);
  const characterHidden = await cdp.eval(`!document.querySelector('#pickerGrid .picker-item[data-id="card_tsuki"]')`);
  const blankVisible = await cdp.eval(`!!document.querySelector('#pickerGrid .picker-item[data-id="card_blank"]')`);
  check('人物卡默认隐藏音频目标', audioHidden);
  check('人物卡默认隐藏人物目标', characterHidden);
  check('人物卡显示空白卡目标', blankVisible);
  await cdp.shot(shot('12-editor-picker.png'));

  // ALL 显示全部
  await cdp.eval(`document.querySelector('#pickerAll').click()`);
  await sleep(300);
  check('ALL 显示全部卡牌', await cdp.eval(`!!document.querySelector('#pickerGrid .picker-item[data-id="card_read_tsuki"]')`));
  check('ALL 模式提示', await cdp.eval(`!document.querySelector('#pickerAllWarning').hidden`));
  await cdp.shot(shot('12b-editor-picker-all.png'));
  await cdp.eval(`document.querySelector('#pickerAll').click()`);
  await sleep(200);

  // 建立映射：选允许的空白卡
  const added = await cdp.eval(`(() => {
    const target=document.querySelector('#pickerGrid .picker-item[data-id="card_blank"]');
    if (target) target.click(); return !!target;
  })()`);
  await sleep(500);
  const outCount = await cdp.eval(`document.querySelectorAll('#outList .link-row').length`);
  check('建立映出关系', added && outCount === 2, `映出 ${outCount} 条`);
  await cdp.shot(shot('13-editor-links-added.png'));

  // 删除刚建立的映射
  await cdp.eval(`document.querySelectorAll('#outList [data-unlink]')[1].click()`);
  await sleep(400);
  check('解除映出', (await cdp.eval(`document.querySelectorAll('#outList .link-row').length`)) === 1);

  // 音频拓展
  await cdp.eval(`document.querySelector('#panel-ext').scrollIntoView({block:'start'}); window.scrollBy(0,-90);`);
  await sleep(500);
  await cdp.shot(shot('14-editor-ext.png'));
  const extRows = await cdp.eval(`document.querySelectorAll('.ext-row').length`);
  check('音频拓展列表', extRows === 0);

  // 新建卡 + 映射 + 类型自动变化
  await cdp.eval(`location.hash='#/library'`);
  await cdp.waitFor(`document.body.dataset.view === 'library'`);
  await cdp.eval(`document.querySelector('#newCard').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`);
  await sleep(500);
  const newId = await cdp.eval(`location.hash.split('/').pop()`);
  check('新建空白卡', (await cdp.eval(`document.querySelector('#typeBadge').innerText`)).includes('空白卡'));
  await cdp.eval(`const n=document.querySelector('#nameInput'); n.value='测试卡'; n.dispatchEvent(new Event('input',{bubbles:true}));`);
  await sleep(300);
  await cdp.eval(`document.querySelector('#panel-links').scrollIntoView({block:'start'}); window.scrollBy(0,-90);`);
  await sleep(300);
  await cdp.eval(`document.querySelector('#fireLink').click()`);
  await cdp.waitFor(`!!document.querySelector('#pickerGrid')`);
  await cdp.eval(`(() => { const items=[...document.querySelectorAll('#pickerGrid .picker-item')]; const t=items.find(el=>el.innerText.startsWith('花')); t.click(); })()`);
  await sleep(600);
  const typeText = await cdp.eval(`document.querySelector('#typeBadge').innerText`);
  check('映射驱动类型变化', typeText.includes('音频卡'), typeText.replace(/\\n/g, ' '));
  await cdp.shot(shot('15-editor-new-linked.png'));

  // 等待自动保存后刷新，验证持久化
  await sleep(900);
  await cdp.send('Page.reload');
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 12000);
  await sleep(900);
  const persisted = await cdp.eval(`document.querySelectorAll('#outList .link-row').length`);
  check('自动保存并持久化', persisted === 1, `刷新后映出 ${persisted} 条`);

  // 删除测试卡
  await cdp.eval(`document.querySelector('#deleteCard').click()`);
  await cdp.waitFor(`!!document.querySelector('.modal')`);
  await cdp.eval(`document.querySelector('.modal-foot .btn--danger').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'library'`);
  await sleep(600);
  const testGone = await cdp.eval(`!document.querySelector('[data-id="${newId}"]')`);
  check('删除测试卡', testGone);

  // 恢复示例卡缩放 + 映射数量（删除映射已做过）
  await sleep(700);
  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

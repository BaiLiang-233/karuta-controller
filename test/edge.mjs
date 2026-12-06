// 边界：多终端卡去重、类型下拉同步
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:4781/';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const db = await (await fetch(new URL('/api/library', BASE))).json();
if (!db.cards.some((c) => c.id === 'card_terminal_second')) {
  const terminal = db.cards.find((c) => c.id === 'card_terminal_first');
  db.cards.push({
    ...structuredClone(terminal),
    id: 'card_terminal_second',
    name: '初局 · 风雪',
    note: '测试用第二张终端卡。',
    links: [],
  });
  for (const card of db.cards.filter((c) => ['card_yuki', 'card_kaze', 'card_tsuki'].includes(c.id))) {
    if (!card.links.includes('card_terminal_second')) card.links.push('card_terminal_second');
  }
  const res = await fetch(new URL('/api/library', BASE), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(db),
  });
  if (!res.ok) throw new Error('准备测试数据失败');
}

const { cdp, close } = await launch();
try {
  // 新建卡 → 映射 → 类型下拉同步
  await cdp.send('Page.navigate', { url: BASE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);
  await cdp.eval(`document.querySelector('#newCard').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 12000);
  await sleep(500);
  await cdp.eval(`document.querySelector('#panel-links').scrollIntoView({block:'start'})`);
  await sleep(250);
  await cdp.eval(`document.querySelector('#fireLink').click()`);
  await cdp.waitFor(`!!document.querySelector('#pickerGrid')`);
  await cdp.eval(`(() => { const items=[...document.querySelectorAll('#pickerGrid .picker-item')]; const t=items.find(el=>el.innerText.startsWith('花')); t.click(); })()`);
  await sleep(700);
  const selectText = await cdp.eval(`document.querySelector('#typeSelect option[value=""]').textContent`);
  check('类型下拉同步', selectText.includes('音频卡'), selectText);
  const newId = await cdp.eval(`location.hash.split('/').pop()`);
  await cdp.eval(`document.querySelector('#deleteCard').click()`);
  await cdp.waitFor(`!!document.querySelector('.modal')`);
  await cdp.eval(`document.querySelector('.modal-foot .btn--danger').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'library'`);

  // 配置页选择两张终端卡 → 去重
  await cdp.eval(`location.hash='#/config'`);
  await cdp.waitFor(`document.body.dataset.view === 'config'`);
  await sleep(500);
  await cdp.eval(`document.querySelectorAll('[data-choice]')[0].click()`);
  await sleep(400);
  await cdp.eval(`document.querySelectorAll('[data-choice]')[1].click()`);
  await sleep(500);
  const poolText = await cdp.eval(`document.querySelector('.pool-stats').innerText.replace(/\\n/g, ' ')`);
  check('多终端一级映入去重', poolText.includes('6') && poolText.includes('9') && poolText.includes('3'), poolText);
  const summary = await cdp.eval(`document.querySelector('#summary').innerText.replace(/\\n/g, ' | ')`);
  check('摘要去重数量', summary.includes('去重 | 3 张'), summary.slice(0, 100));
  await cdp.eval(`document.querySelector('#stepPool').scrollIntoView({block:'start'})`);
  await sleep(300);
  await cdp.shot(path.join(OUT, '26-config-dedupe.png'));

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  void newId;
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

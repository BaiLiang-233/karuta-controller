// 端到端冒烟：牌库 → 编辑器 → 读卡 → 配置 → 对局 → 终局
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.APP_URL || 'http://127.0.0.1:4780/';
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE });
  await cdp.waitFor(`document.body && document.body.dataset.view === 'library'`);
  await cdp.waitFor(`document.querySelectorAll('.lib-item').length > 0`);
  await sleep(500);
  const cardCount = await cdp.eval(`document.querySelectorAll('.lib-item').length`);
  check('牌库加载', cardCount >= 10, `${cardCount} 张卡`);
  await cdp.shot(shot('01-library.png'));

  // 编辑器
  await cdp.eval(`document.querySelector('.lib-item .lib-card-wrap').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`);
  await sleep(600);
  check('编辑器渲染', await cdp.eval(`!!document.querySelector('#previewCard .kcard')`));
  await cdp.shot(shot('02-editor.png'));

  // 读卡模块
  await cdp.eval(`location.hash = '#/reader'`);
  await cdp.waitFor(`document.body.dataset.view === 'reader'`);
  await cdp.waitFor(`!!document.querySelector('#readBtn')`);
  await cdp.shot(shot('03-reader.png'));
  await cdp.eval(`document.querySelector('#readBtn').click()`);
  await cdp.waitFor(`!!document.querySelector('#outputCards') && document.querySelectorAll('.output-card').length > 0`, 12000);
  const readCount = await cdp.eval(`document.querySelectorAll('.output-card').length`);
  check('读卡模块读取终端卡', readCount === 6, `一级映入 ${readCount} 张`);
  await cdp.shot(shot('04-reader-result.png'));

  // 对局配置
  await cdp.eval(`document.querySelector('#sendToConfig').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'config'`);
  await sleep(600);
  const summary = await cdp.eval(`document.querySelector('#summary').innerText.replace(/\\n+/g, ' | ')`);
  check('配置页渲染', summary.includes('本局配置'), summary.slice(0, 80));
  await cdp.shot(shot('05-config.png'));

  const startDisabled = await cdp.eval(`document.querySelector('#startGame').disabled`);
  check('开局检查', startDisabled === false);

  // 开始对局
  await cdp.eval(`document.querySelector('#startGame').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'table'`);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'playing'`, 12000);
  await sleep(700);
  let snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('对局开始', snap.remaining === 6 && snap.players.length === 2, `牌桌 ${snap.remaining} 张`);
  check('管理员面板', await cdp.eval(`!!document.querySelector('[data-action="end-round"]')`));
  await cdp.shot(shot('06-table.png'));

  // 第一回合：抢对
  await cdp.eval(`document.querySelector('.board-slot[data-card="${snap.round.answerId}"]').click()`);
  await sleep(200);
  await cdp.eval(`document.querySelector('.pick-player:not(.is-locked)').click()`);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'reveal'`, 5000);
  await sleep(350);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('判定正确并计分', snap.players.some((p) => p.score === 1), `分数 ${snap.players.map((p) => p.score).join('/')}`);
  await cdp.shot(shot('07-correct.png'));

  // 等待下一回合
  await cdp.waitFor(`['playing','finished'].includes(window.__karuta.game.snapshot().phase)`, 8000);

  // 管理员结束本回合
  if (await cdp.eval(`window.__karuta.game.snapshot().phase === 'playing'`)) {
    await cdp.eval(`document.querySelector('[data-action="end-round"]').click()`);
    await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'reveal'`, 5000);
    await sleep(300);
    snap = await cdp.eval(`window.__karuta.game.snapshot()`);
    check('管理员结束本回合', snap.excluded >= 1, `除外 ${snap.excluded} 张`);
    await cdp.shot(shot('08-admin-end-round.png'));
    await cdp.eval(`document.querySelector('[data-action="next-round"]').click()`);
    await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'playing'`, 5000);
  }

  // 自动打完整局：每回合抢对
  for (let round = 0; round < 10; round += 1) {
    const state = await cdp.eval(`window.__karuta.game.snapshot()`);
    if (state.phase === 'finished') break;
    if (state.phase !== 'playing') {
      await sleep(500);
      continue;
    }
    const answer = state.round.answerId;
    await cdp.eval(`document.querySelector('.board-slot[data-card="${answer}"]').click()`);
    await sleep(120);
    await cdp.eval(`document.querySelector('.pick-player:not(.is-locked)').click()`);
    await cdp.waitFor(`['reveal','finished'].includes(window.__karuta.game.snapshot().phase)`, 5000);
    await sleep(2200);
  }
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'finished'`, 12000);
  await sleep(500);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('自然终局', snap.phase === 'finished', `比分 ${snap.players.map((p) => `${p.name}:${p.score}`).join(' / ')}`);
  const finishVisible = await cdp.eval(`document.querySelector('#finish').classList.contains('is-open')`);
  check('终局面板', finishVisible);
  await cdp.shot(shot('09-finish.png'));

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  console.log('\n截图目录:', OUT);
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

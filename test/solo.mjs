// V0.2.6 单人模式：1 名玩家、无管理员时，选卡后由系统直接判定是否得分
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.SOLO_URL || 'http://127.0.0.1:4795/';
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);

  /* ---------------- A. 配置：单人模式可开局 ---------------- */
  await cdp.eval(`location.hash='#/reader'`);
  await cdp.waitFor(`!!document.querySelector('#readBtn')`, 12000);
  await cdp.eval(`document.querySelector('#readBtn').click()`);
  await cdp.waitFor(`document.querySelectorAll('.output-card').length > 0`, 12000);
  await cdp.eval(`document.querySelector('#sendToConfig').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'config'`, 12000);
  await sleep(500);

  // 删到只剩 1 位玩家（无管理员）
  await cdp.eval(`document.querySelectorAll('[data-remove]')[1].click()`);
  await sleep(300);
  await cdp.eval(`(() => { const i=document.querySelector('#secondsInput'); i.value='20'; i.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(200);
  const cfg = await cdp.eval(`({
    disabled: document.querySelector('#startGame').disabled,
    summary: document.querySelector('#summary').innerText,
    players: [...document.querySelectorAll('.player-role')].map((s) => s.value),
  })`);
  check('单人模式允许开局', cfg.disabled === false, `players=${cfg.players.join(',')}`);
  check('配置摘要有单人模式提示', cfg.summary.includes('单人模式'), cfg.summary.replace(/\n+/g, ' | ').slice(0, 80));
  await cdp.shot(shot('67-solo-config.png'));

  await cdp.eval(`document.querySelector('#startGame').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'table'`, 8000);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'playing'`, 15000);
  await sleep(500);

  /* ---------------- B. 单人模式界面 ---------------- */
  let snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('单人模式：1 名玩家、0 管理员', snap.players.length === 1 && snap.players[0].role === 'player', snap.players.map((p) => `${p.name}:${p.role}`).join('/'));
  check('快照标记 solo=true', snap.solo === true);
  check('管理员视角默认关闭', snap.adminView === false);
  check('没有管理员视角按钮', await cdp.eval(`(() => {
    const b = document.querySelector('[data-action="toggle-admin"]');
    return !b || b.classList.contains('is-hidden') || getComputedStyle(b).display === 'none';
  })()`));
  check('没有管理员面板', await cdp.eval(`!document.querySelector('#adminStrip').classList.contains('is-open')`));
  check('不显示答案标记', (await cdp.eval(`document.querySelectorAll('.board-slot.is-answer').length`)) === 0);

  /* ---------------- C. 点错卡：系统立刻判定，本轮锁定 ---------------- */
  const wrongId = snap.table.find((e) => e.status === 'table' && e.cardId !== snap.round.answerId)?.cardId;
  await cdp.eval(`document.querySelector('.board-slot[data-card="${wrongId}"]').click()`);
  await sleep(200);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('点错卡：系统直接判定（出现锁定）', snap.players[0].locked === true, `locked=${snap.players[0].locked}`);
  check('点错卡：不加分', snap.players[0].score === 0, `score=${snap.players[0].score}`);
  check('点错卡：不弹出判定给谁的栏', (await cdp.eval(`document.querySelectorAll('.pick-player').length`)) === 0);
  check('侧栏显示本轮已锁定', (await cdp.eval(`document.querySelector('.player-locked')?.textContent || ''`)).includes('本轮已锁定'));
  await cdp.shot(shot('68-solo-wrong.png'));

  // 本轮锁定后不能再选：再点答案卡也不应得分
  const answerId = snap.round.answerId;
  await cdp.eval(`document.querySelector('.board-slot[data-card="${answerId}"]').click()`);
  await sleep(150);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('锁定后本轮不能再得分', snap.players[0].score === 0 && snap.round.status === 'playing', `status=${snap.round?.status}`);

  /* ---------------- D. 系统自动进入下一回合，锁定解除 ---------------- */
  await cdp.waitFor(`(() => { const s = window.__karuta.game.snapshot(); return s.roundNo >= 2 && s.phase === 'playing'; })()`, 9000);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('选错后自动进入下一回合', snap.roundNo === 2 && snap.phase === 'playing', `round=${snap.roundNo} phase=${snap.phase}`);
  check('下一回合锁定解除', snap.players[0].locked === false);
  check('选错的卡进入除外区', snap.excluded >= 1, `除外 ${snap.excluded}`);

  /* ---------------- E. 点对卡：系统直接计分 ---------------- */
  const rightId = snap.round.answerId;
  await cdp.eval(`document.querySelector('.board-slot[data-card="${rightId}"]').click()`);
  await sleep(250);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('点对卡：系统直接计分', snap.players[0].score === 1, `score=${snap.players[0].score}`);
  check('点对卡：立即进入揭晓', snap.phase === 'reveal', snap.phase);
  check('点对卡：卡牌进入库存', snap.players[0].inventory.length === 1);
  check('点对卡：不弹出判定给谁的栏', (await cdp.eval(`document.querySelectorAll('.pick-player').length`)) === 0);
  await cdp.shot(shot('69-solo-correct.png'));

  // 没有管理员点「下一回合」，系统也能自动继续
  await cdp.waitFor(`(() => { const s = window.__karuta.game.snapshot(); return s.roundNo >= 3 && s.phase === 'playing'; })()`, 7000);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('答对后自动进入下一回合', snap.roundNo === 3, `round=${snap.roundNo}`);
  check('下一回合可继续选卡', snap.players[0].locked === false && snap.players[0].score === 1);

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

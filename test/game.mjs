// 对局流程：管理员操作、错误抢牌、超时除外、暂停音频、结束对局、重开
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
const BASE = process.env.APP_URL || 'http://127.0.0.1:4780/';
const shot = (name) => path.join(OUT, name);

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);
  await cdp.eval(`location.hash='#/reader'`);
  await cdp.waitFor(`!!document.querySelector('#readBtn')`);
  await cdp.eval(`document.querySelector('#readBtn').click()`);
  await cdp.waitFor(`document.querySelectorAll('.output-card').length > 0`, 12000);
  await cdp.eval(`document.querySelector('#sendToConfig').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'config'`);
  await sleep(500);

  // 第三位玩家 + 管理员 + 8 秒回合
  await cdp.eval(`document.querySelector('#addPlayer').click()`);
  await sleep(200);
  await cdp.eval(`(() => { const selects=document.querySelectorAll('.player-role'); selects[selects.length-1].value='admin'; selects[selects.length-1].dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await cdp.eval(`(() => { const s=document.querySelector('#secondsInput'); s.value='8'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(300);
  const roles = await cdp.eval(`[...document.querySelectorAll('.player-role')].map(s=>s.value).join(',')`);
  check('配置管理员与时长', roles.endsWith('admin'), roles);
  await cdp.shot(shot('21-config-admin.png'));

  await cdp.eval(`document.querySelector('#startGame').click()`);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'playing'`, 12000);
  await sleep(600);
  let snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('三人对局开始', snap.players.length === 3, `${snap.players.map((p) => p.name).join('/')}`);

  // 若音频被浏览器拦截，先点击播放
  if (await cdp.eval(`!!document.querySelector('.audio-status--blocked')`)) {
    await cdp.eval(`document.querySelector('[data-action="play-audio"]').click()`);
    await cdp.waitFor(`!!document.querySelector('.audio-status--playing')`, 5000);
  }
  const audioPlaying = await cdp.eval(`!!document.querySelector('.audio-status--playing')`);
  check('读咏播放', audioPlaying);

  // 管理员暂停 / 继续
  if (audioPlaying) {
    await cdp.eval(`document.querySelector('[data-action="pause-audio"]').click()`);
    await sleep(300);
    check('管理员暂停音频', await cdp.eval(`!!document.querySelector('.audio-status--paused')`));
    await cdp.eval(`document.querySelector('[data-action="pause-audio"]').click()`);
    await sleep(300);
    check('管理员继续音频', await cdp.eval(`!!document.querySelector('.audio-status--playing')`));
  }

  // 错误抢牌：选一张非答案卡
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  const wrongId = snap.table.find((entry) => entry.status === 'table' && entry.cardId !== snap.round.answerId)?.cardId;
  await cdp.eval(`document.querySelector('.board-slot[data-card="${wrongId}"]').click()`);
  await sleep(150);
  await cdp.eval(`document.querySelector('.pick-player').click()`);
  await sleep(400);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('错误抢牌出局', snap.players[0].locked === true && snap.players[0].score === 0);
  await cdp.shot(shot('22-game-wrong.png'));

  // 等待本回合超时（8 秒）→ 除外
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'reveal'`, 12000);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('超时卡牌进除外区', snap.excluded === 1, `除外 ${snap.excluded}`);
  await cdp.shot(shot('23-game-timeout.png'));

  // 下一回合，关闭管理员视角
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'playing'`, 6000);
  await cdp.eval(`document.querySelector('[data-action="toggle-admin"]').click()`);
  await sleep(250);
  check('管理员视角可关闭', await cdp.eval(`!document.querySelector('#adminStrip').classList.contains('is-open')`));
  await cdp.eval(`document.querySelector('[data-action="toggle-admin"]').click()`);
  await sleep(200);

  // 结束对局
  await cdp.eval(`document.querySelector('[data-action="end-game"]').click()`);
  await cdp.waitFor(`!!document.querySelector('.modal')`, 3000);
  await cdp.shot(shot('24-game-end-confirm.png'));
  await cdp.eval(`document.querySelector('.modal-foot .btn--danger').click()`);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'finished'`, 5000);
  const finishText = await cdp.eval(`document.querySelector('#finish').innerText.replace(/\\n+/g, ' | ')`);
  check('管理员结束对局', finishText.includes('管理员结束对局'), finishText.slice(0, 80));
  await cdp.shot(shot('25-game-admin-finish.png'));

  // 再来一局
  await cdp.eval(`document.querySelector('[data-action="restart"]').click()`);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'playing'`, 12000);
  await sleep(400);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('再来一局', snap.remaining === 6 && snap.players.every((p) => p.score === 0), `牌桌 ${snap.remaining}`);

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

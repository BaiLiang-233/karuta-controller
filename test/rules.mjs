// V0.2.1 规则检查：参与者人数下限、管理员不参与计分、音频卡卡图跟随映出对象
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.RULES_URL || 'http://127.0.0.1:4795/';
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const startDisabled = `document.querySelector('#startGame').disabled`;
const reasonsText = `[...document.querySelectorAll('.summary-reasons li')].map((li) => li.textContent).join(' | ')`;

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);

  /* ---------------- A. 开局人数规则 ---------------- */
  await cdp.eval(`location.hash='#/reader'`);
  await cdp.waitFor(`!!document.querySelector('#readBtn')`);
  await cdp.eval(`document.querySelector('#readBtn').click()`);
  await cdp.waitFor(`document.querySelectorAll('.output-card').length > 0`, 12000);
  await cdp.eval(`document.querySelector('#sendToConfig').click()`);
  await cdp.waitFor(`document.body.dataset.view === 'config'`);
  await sleep(600);

  check('默认 2 位玩家可直接开局', (await cdp.eval(startDisabled)) === false);

  // 删到 1 位玩家（无管理员）→ 单人模式，允许开局
  await cdp.eval(`document.querySelectorAll('[data-remove]')[1].click()`);
  await sleep(300);
  check('只剩 1 位玩家（无管理员）可开局（单人模式）', (await cdp.eval(startDisabled)) === false);
  check('摘要标出单人模式', (await cdp.eval(`document.querySelector('#summary').innerText`)).includes('单人模式'));

  // 补回 1 位 → 恢复可开局
  await cdp.eval(`document.querySelector('#addPlayer').click()`);
  await sleep(300);
  check('补回玩家后可开局', (await cdp.eval(startDisabled)) === false);

  // 第三位设为管理员：2 玩家 + 1 管理员
  await cdp.eval(`document.querySelector('#addPlayer').click()`);
  await sleep(200);
  await cdp.eval(`(() => { const s=document.querySelectorAll('.player-role'); s[s.length-1].value='admin'; s[s.length-1].dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(300);
  check('2 玩家 + 1 管理员可开局', (await cdp.eval(startDisabled)) === false);
  check('摘要区分玩家与管理员', (await cdp.eval(`document.querySelector('#summary').innerText`)).includes('管理员'));

  // 再把普通玩家也设为管理员 → 0 玩家，禁止开局
  await cdp.eval(`(() => { const s=document.querySelectorAll('.player-role'); s[0].value='admin'; s[0].dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(300);
  check('没有玩家时禁止开局', (await cdp.eval(startDisabled)) === true);
  check('提示 1 管理员 + 2 玩家', (await cdp.eval(reasonsText)).includes('1 位管理员 + 2 位玩家'), await cdp.eval(reasonsText));
  await cdp.shot(shot('50-rules-player-min.png'));

  // 恢复：0 号管理员改回玩家
  await cdp.eval(`(() => { const s=document.querySelectorAll('.player-role'); s[0].value='player'; s[0].dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(300);

  // 1 玩家 + 1 管理员：有管理员时仍要求 2 位玩家
  await cdp.eval(`document.querySelectorAll('[data-remove]')[1].click()`);
  await sleep(300);
  check('1 玩家 + 1 管理员仍禁止开局', (await cdp.eval(startDisabled)) === true);
  check('仍提示 1 管理员 + 2 玩家', (await cdp.eval(reasonsText)).includes('1 位管理员 + 2 位玩家'), await cdp.eval(reasonsText));

  // 补回一位玩家 → 2 玩家 + 1 管理员，恢复可开局
  await cdp.eval(`document.querySelector('#addPlayer').click()`);
  await sleep(300);
  check('2 玩家 + 1 管理员恢复可开局', (await cdp.eval(startDisabled)) === false);

  /* ---------------- B. 管理员不参与对局 ---------------- */
  await cdp.eval(`(() => { const i=document.querySelector('#secondsInput'); i.value='30'; i.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(200);
  await cdp.eval(`document.querySelector('#startGame').click()`);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'playing'`, 15000);
  await sleep(700);

  let snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  check('三人参与（2 玩家 + 1 管理员）', snap.players.length === 3, snap.players.map((p) => `${p.name}:${p.role}`).join('/'));
  check('管理员行标注不参与计分', await cdp.eval(`!!document.querySelector('.admin-player') && document.querySelector('.admin-player').innerText.includes('不参与计分')`));

  // 选中任意一张桌牌，判定栏只应列出 2 位玩家
  const anyCard = snap.table.find((entry) => entry.status === 'table')?.cardId;
  await cdp.eval(`document.querySelector('.board-slot[data-card="${anyCard}"]').click()`);
  await sleep(250);
  const pickNames = await cdp.eval(`[...document.querySelectorAll('.pick-player b')].map((b) => b.textContent)`);
  const pickIds = await cdp.eval(`[...document.querySelectorAll('.pick-player')].map((b) => b.dataset.player)`);
  const adminId = snap.players.find((p) => p.role === 'admin')?.id;
  check('判定栏只列玩家', pickNames.length === 2, pickNames.join('/'));
  check('判定栏不含管理员', !pickIds.includes(adminId), pickNames.join('/'));
  await cdp.shot(shot('51-rules-pickbar.png'));

  // 抢正确答案 → 玩家 +1，管理员始终 0
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  const answerId = snap.round.answerId;
  if (snap.selected !== answerId) {
    await cdp.eval(`document.querySelector('.board-slot[data-card="${answerId}"]').click()`);
    await sleep(250);
  }
  await cdp.eval(`document.querySelector('.pick-player').click()`);
  await sleep(600);
  snap = await cdp.eval(`window.__karuta.game.snapshot()`);
  const scorer = snap.players.find((p) => p.role !== 'admin');
  const adminPlayer = snap.players.find((p) => p.role === 'admin');
  check('玩家抢对得 1 分', scorer?.score === 1, `score=${scorer?.score}`);
  check('管理员得分保持 0', adminPlayer?.score === 0, `score=${adminPlayer?.score}`);
  check('管理员没有库存', adminPlayer?.inventory.length === 0);

  // 结束对局，排名不含管理员
  await cdp.eval(`document.querySelector('[data-action="end-game"]').click()`);
  await cdp.waitFor(`!!document.querySelector('.modal')`, 4000);
  await cdp.eval(`document.querySelector('.modal-foot .btn--danger').click()`);
  await cdp.waitFor(`window.__karuta.game.snapshot().phase === 'finished'`, 6000);
  await sleep(400);
  const rankCount = await cdp.eval(`document.querySelectorAll('.rank-row').length`);
  check('终局排名只含玩家', rankCount === 2, `${rankCount} 行`);
  const finishText = await cdp.eval(`document.querySelector('#finish').innerText`);
  check('终局注明管理员不参与计分', finishText.includes('不参与计分'), '');
  await cdp.shot(shot('52-rules-finish.png'));

  /* ---------------- C. 音频卡卡图跟随映出对象 ---------------- */
  await cdp.eval(`location.hash='#/library'`);
  await cdp.waitFor(`document.body.dataset.view === 'library' && !!document.querySelector('.page--library')`, 12000);
  await sleep(600);

  const linked = await cdp.eval(`(() => {
    const card = document.querySelector('[data-id="card_read_hana"] .kcard');
    const img = card?.querySelector('.kcard-art img');
    return card ? { src: img?.getAttribute('src') || null, cls: card.className } : null;
  })()`);
  check('自带卡图的音频卡保留自己的图', !!linked?.src && linked.src.includes('read-hana'), String(linked?.src));
  check('自带卡图的音频卡不压暗', !!linked && !linked.cls.includes('kcard--derived'), linked?.cls || '');

  // 无映出的音频卡仍用类型默认牌面
  const tempId = await cdp.eval(`(async () => {
    const s = await import('/js/store.js');
    const card = s.createCard({ name: '临时音频卡', typeOverride: 'audio' });
    await s.flushSave();
    return card.id;
  })()`);
  await cdp.eval(`window.dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(600);
  const defaultArt = await cdp.eval(`(() => {
    const wrap = document.querySelector('[data-id="${tempId}"] .kcard-art');
    return wrap ? { hasImg: !!wrap.querySelector('img'), hasSvg: !!wrap.querySelector('svg') } : null;
  })()`);
  check('无映出的音频卡用默认音符牌面', defaultArt?.hasImg === false && defaultArt?.hasSvg === true, JSON.stringify(defaultArt));

  // 建立映出后立刻跟随目标卡图
  await cdp.eval(`(async () => {
    const s = await import('/js/store.js');
    s.addLink('${tempId}', 'card_hana');
    await s.flushSave();
  })()`);
  await cdp.eval(`location.hash='#/editor/${tempId}'`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 10000);
  await sleep(700);
  const tempArt = await cdp.eval(`(() => {
    const card = document.querySelector('#previewCard .kcard');
    const img = card?.querySelector('.kcard-art img');
    return card ? { src: img?.getAttribute('src') || null, cls: card.className } : null;
  })()`);
  check('新建映出后卡图变为目标卡图', !!tempArt?.src && tempArt.src.includes('art-hana'), String(tempArt?.src));
  check('借用卡图时改用墨线边框', !!tempArt && tempArt.cls.includes('border-sumi'), tempArt?.cls || '');
  check('借用卡图时标记压暗', !!tempArt && tempArt.cls.includes('kcard--derived'), tempArt?.cls || '');
  const veil = await cdp.eval(`(() => {
    const el = document.querySelector('#previewCard .kcard-art');
    return el ? getComputedStyle(el, '::after').backgroundColor : null;
  })()`);
  check('压暗遮罩为 50% 黑', String(veil).replace(/\s+/g, '') === 'rgba(23,21,18,0.5)', String(veil));

  // 解除映出后回到自己的边框与默认牌面
  await cdp.eval(`(async () => {
    const s = await import('/js/store.js');
    s.removeLink('${tempId}', 'card_hana');
    await s.flushSave();
  })()`);
  await cdp.eval(`window.dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(700);
  const restored = await cdp.eval(`(() => {
    const card = document.querySelector('#previewCard .kcard');
    return card ? { cls: card.className, hasImg: !!card.querySelector('.kcard-art img') } : null;
  })()`);
  check('解除映出后恢复自身边框', !!restored && restored.cls.includes('border-shu') && !restored.cls.includes('kcard--derived'), restored?.cls || '');
  await cdp.shot(shot('53-rules-audio-art.png'));

  // 清理临时卡
  await cdp.eval(`(async () => {
    const s = await import('/js/store.js');
    s.deleteCard('${tempId}');
    await s.flushSave();
  })()`);
  await sleep(400);

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

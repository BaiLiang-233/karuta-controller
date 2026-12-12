// V0.2.4 桌面布局：大量卡牌时顶部不能被裁掉，少量卡牌时仍然垂直居中
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.DESK_URL || 'http://127.0.0.1:4795/';
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 20000);
  await sleep(500);

  /* ---------- 1. 74 张：顶部可达 ---------- */
  const big = await cdp.eval(`(() => {
    const host = document.createElement('div');
    host.id = 'probeHost';
    host.style.cssText = 'position:fixed;left:0;top:0;width:1200px;height:600px;z-index:99999';
    host.innerHTML = '<div class="board is-dense is-tiny" id="probeBoard" style="height:100%;width:100%"></div>';
    document.body.append(host);
    const board = document.getElementById('probeBoard');
    board.style.setProperty('--cols', '6');
    board.innerHTML = Array.from({ length: 74 }, (_, i) =>
      '<div class="board-slot"><span class="slot-coord">P' + (i + 1) + '</span>'
      + '<div style="width:100%;aspect-ratio:3/4;background:#ddd"></div></div>').join('');
    const boardBox = board.getBoundingClientRect();
    const first = board.children[0].getBoundingClientRect();
    const info = {
      alignContent: getComputedStyle(board).alignContent,
      firstTop: Math.round(first.top),
      boardTop: Math.round(boardBox.top),
      scrollHeight: board.scrollHeight,
      clientHeight: board.clientHeight,
      clipped: first.top < boardBox.top - 1,
    };
    // 滚到底，最后一格应完整可见
    board.scrollTop = board.scrollHeight;
    const last = board.children[73].getBoundingClientRect();
    info.lastBottom = Math.round(last.bottom);
    info.boardBottom = Math.round(boardBox.bottom);
    info.lastVisible = last.bottom <= boardBox.bottom + 1;
    board.scrollTop = 0;
    return info;
  })()`);
  check('大量卡牌时顶部不被裁切', big.clipped === false, `first=${big.firstTop} board=${big.boardTop}`);
  check('内容超出后可滚动', big.scrollHeight > big.clientHeight, `${big.scrollHeight} / ${big.clientHeight}`);
  check('滚动到底能看到最后一格', big.lastVisible === true, `last=${big.lastBottom} board=${big.boardBottom}`);
  await cdp.shot(shot('63-desk-many-cards.png'));

  /* ---------- 2. 少量卡牌：仍然居中 ---------- */
  const small = await cdp.eval(`(() => {
    const board = document.getElementById('probeBoard');
    board.innerHTML = Array.from({ length: 6 }, () =>
      '<div class="board-slot"><div style="width:100%;aspect-ratio:3/4;background:#ddd"></div></div>').join('');
    const box = board.getBoundingClientRect();
    const slot = board.children[0].getBoundingClientRect();
    const topGap = slot.top - box.top;
    const bottomGap = box.bottom - slot.bottom;
    return { topGap: Math.round(topGap), bottomGap: Math.round(bottomGap), overflow: board.scrollHeight > board.clientHeight + 1 };
  })()`);
  check('少量卡牌时保持垂直居中', Math.abs(small.topGap - small.bottomGap) <= 30, `上= ${small.topGap} 下= ${small.bottomGap}`);
  check('少量卡牌时不出现滚动', small.overflow === false);
  await cdp.eval(`document.getElementById('probeHost')?.remove()`);

  /* ---------- 3. 真实对局：造 74 张可读咏的卡再开局 ---------- */
  const setup = await cdp.eval(`(async () => {
    const s = await import('/js/store.js');
    const donor = s.state.cards.find((c) => s.audioExts(c).length);
    if (!donor) return { skip: true };
    const ext = donor.ext.find((e) => e.kind === 'audio' && e.url);
    const terminal = s.createCard({ name: '压力测试终端', typeOverride: 'terminal' });
    const stamp = Date.now();
    for (let i = 0; i < 74; i += 1) {
      const answer = s.createCard({ name: '压力答案 ' + (i + 1) });
      s.addLink(answer.id, terminal.id);
      const voice = s.createCard({ name: '压力读咏 ' + (i + 1), typeOverride: 'audio' });
      voice.ext = [{ ...ext, id: 'ext_' + stamp + '_' + i }];
      s.addLink(voice.id, answer.id);
    }
    await s.flushSave();
    return { skip: false, terminal: terminal.name };
  })()`);

  if (setup.skip) {
    check('真实对局 74 点位（无音频样本，跳过）', true, 'skipped');
  } else {
    await cdp.eval(`location.hash = '#/reader'`);
    await cdp.waitFor(`!!document.querySelector('#readBtn')`, 12000);
    await cdp.eval(`document.querySelector('#readBtn').click()`);
    await cdp.waitFor(`document.querySelectorAll('.output-card').length > 0`, 15000);
    await cdp.eval(`document.querySelector('#sendToConfig').click()`);
    await cdp.waitFor(`document.body.dataset.view === 'config'`, 12000);
    await sleep(700);
    const pool = await cdp.eval(`(() => ({
      points: document.querySelectorAll('#poolGrid .pool-card').length,
      warn: document.querySelector('.step-warn')?.textContent?.trim() || '',
    }))()`);
    check('配置页识别出大量桌面点位', pool.points >= 74, `${pool.points} 张`);

    await cdp.eval(`document.querySelector('#startGame').click()`);
    await cdp.waitFor(`window.__karuta.game.snapshot().phase !== 'idle'`, 15000);
    await cdp.waitFor(`!!document.querySelector('.board-slot')`, 15000);
    // 发牌动画逐张延迟（第 N 张延 N*55ms），等它全部落位再测量
    await sleep(6200);
    const board = await cdp.eval(`(() => {
      const el = document.querySelector('.board');
      const slots = el.querySelectorAll('.board-slot').length;
      el.scrollTop = 0;
      const box = el.getBoundingClientRect();
      const first = el.children[0].getBoundingClientRect();
      const scrollable = el.scrollHeight > el.clientHeight + 1;
      el.scrollTop = el.scrollHeight;
      const last = el.children[el.children.length - 1].getBoundingClientRect();
      const lastVisible = last.bottom <= box.bottom + 1;
      el.scrollTop = 0;
      return {
        slots,
        clipped: first.top < box.top - 1,
        firstTop: Math.round(first.top),
        boardTop: Math.round(box.top),
        scrollable,
        lastVisible,
        alignContent: getComputedStyle(el).alignContent,
      };
    })()`);
    check('真实桌面点位数量正确', board.slots >= 74, `${board.slots} 格`);
    check('真实桌面顶部不被裁切', board.clipped === false, `first=${board.firstTop} board=${board.boardTop}`);
    check('真实桌面内容可滚动到底', board.scrollable && board.lastVisible, `scrollable=${board.scrollable}`);
    check('真实桌面使用 safe center', board.alignContent.includes('safe'), board.alignContent);
    await cdp.shot(shot('64-desk-real-game.png'));
  }

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

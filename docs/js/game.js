import {
  getCard, incoming, hintAudios, typeOf, TYPE_META, audioExts,
} from './store.js';
import { cardEl, cardArt } from './card.js';
import {
  esc, toast, icon, clamp, openModal, confirmDialog, splitSeconds, formatDuration,
} from './ui.js';
import { sfx } from './sound.js';

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

const G = {
  active: false,
  phase: 'idle', // idle | dealing | playing | reveal | finished
  config: null,
  players: [],
  table: [],
  round: null,
  roundNo: 0,
  history: [],
  adminView: true,
  selected: null,
  audio: null,
  audioState: 'idle',
  audioBlocked: false,
  audioStopping: false,
  endedReason: '',
  dealScheduled: false,
  dom: null,
  root: null,
  keyHandler: null,
  raf: 0,
  dealTimer: 0,
  endTimer: 0,
  advanceTimer: 0,
  flashTimer: 0,
  audioTimer: 0,
};

const PLAYER_COLORS = ['#c63a2b', '#d8a544', '#2e5c58', '#1d3550', '#b05c2a', '#6b4f8a', '#8a3d4a', '#4f6b3a'];

const shuffle = (list) => {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** 参与对局的玩家：管理员不参与计分，也不参与抢牌（V0.2.1） */
const scorers = () => G.players.filter((player) => player.role !== 'admin');
const admins = () => G.players.filter((player) => player.role === 'admin');
/** 单人模式：只有 1 位玩家、且没有管理员 —— 选卡后由系统直接判定（V0.2.6） */
const soloMode = () => admins().length === 0 && scorers().length === 1;

/* ------------------------------------------------------------------ */
/* 生命周期                                                            */
/* ------------------------------------------------------------------ */

export function isGameActive() {
  return G.active && G.phase !== 'finished';
}

/** 供测试 / 调试读取的对局快照（只读副本） */
export function gameSnapshot() {
  return {
    active: G.active,
    phase: G.phase,
    roundNo: G.roundNo,
    selected: G.selected,
    adminView: G.adminView,
    solo: soloMode(),
    seconds: G.config?.seconds || null,
    round: G.round ? {
      no: G.round.no,
      status: G.round.status,
      answerId: G.round.answerId,
      hintCardId: G.round.hintCardId,
      audioName: G.round.ext?.name || '',
      endsAt: G.round.endsAt,
    } : null,
    table: G.table.map((entry) => ({ ...entry })),
    players: G.players.map((player) => ({
      id: player.id,
      name: player.name,
      role: player.role,
      score: player.score,
      locked: player.locked,
      inventory: player.inventory.slice(),
    })),
    history: G.history.map((item) => ({ ...item })),
    excluded: G.table.filter((entry) => entry.status === 'excluded').length,
    remaining: G.table.filter((entry) => entry.status === 'table').length,
  };
}

export function beginGame(config) {
  const pool = (config.cardIds || [])
    .map((id) => getCard(id))
    .filter((card) => card && hintAudios(card).length > 0);
  if (pool.length < 2) {
    toast('有效牌堆不足 2 张，无法开局', { kind: 'error' });
    return false;
  }
  if (!Array.isArray(config.players) || config.players.length === 0) {
    toast('至少需要一位玩家才能开局', { kind: 'error' });
    return false;
  }
  const adminCount = config.players.filter((p) => p.role === 'admin').length;
  const scorerCount = config.players.filter((p) => p.role !== 'admin').length;
  // 单人模式：没有管理员时允许 1 位玩家；有管理员时仍要求至少 2 位玩家
  if (adminCount > 0 && scorerCount < 2) {
    toast('有管理员时至少需要 1 位管理员 + 2 位玩家', { kind: 'error' });
    return false;
  }
  if (scorerCount < 1) {
    toast('至少需要一位玩家才能开局', { kind: 'error' });
    return false;
  }
  const dropped = (config.cardIds || []).length - pool.length;

  abortGame();

  G.active = true;
  G.phase = 'dealing';
  G.config = {
    terminals: (config.terminals || []).slice(),
    cardIds: pool.map((card) => card.id),
    seconds: clamp(Number(config.seconds) || 25, 5, 120),
    players: (config.players || []).map((p) => ({ name: p.name, role: p.role })),
  };
  G.players = (config.players || []).slice(0, 8).map((player, index) => ({
    id: `p${index + 1}`,
    name: (player.name || `玩家 ${index + 1}`).trim().slice(0, 16) || `玩家 ${index + 1}`,
    role: player.role === 'admin' ? 'admin' : 'player',
    color: PLAYER_COLORS[index % PLAYER_COLORS.length],
    score: 0,
    inventory: [],
    locked: false,
  }));
  G.table = shuffle(pool.map((card) => card.id)).map((cardId, index) => ({
    cardId,
    position: index,
    status: 'table',
    winnerId: null,
    roundNo: null,
  }));
  G.round = null;
  G.roundNo = 0;
  G.history = [];
  // 单人模式没有管理员：默认不显示管理员视角（否则会直接看到答案），也不提供管理员操作
  G.adminView = !soloMode();
  G.selected = null;
  G.endedReason = '';
  G.dealScheduled = false;
  G.audioState = 'idle';
  G.audioBlocked = false;

  if (dropped > 0) toast(`已跳过 ${dropped} 张没有读咏来源的卡牌`, { kind: 'warn' });

  if (location.hash === '#/table') {
    renderGame(document.getElementById('view'));
  } else {
    location.hash = '#/table';
  }
  return true;
}

export function abortGame() {
  stopAudio();
  clearTimers();
  detachKeyboard();
  G.active = false;
  G.phase = 'idle';
  G.round = null;
  G.table = [];
  G.players = [];
  G.selected = null;
  G.dom = null;
  G.root = null;
  G.endedReason = '';
}

function clearTimers() {
  cancelAnimationFrame(G.raf);
  G.raf = 0;
  clearTimeout(G.dealTimer);
  G.dealTimer = 0;
  clearTimeout(G.endTimer);
  G.endTimer = 0;
  clearTimeout(G.advanceTimer);
  G.advanceTimer = 0;
  clearTimeout(G.flashTimer);
  G.flashTimer = 0;
  clearTimeout(G.audioTimer);
  G.audioTimer = 0;
}

/* ------------------------------------------------------------------ */
/* 渲染入口                                                            */
/* ------------------------------------------------------------------ */

export function renderGame(view) {
  if (!G.active) {
    renderIntro(view);
    return;
  }
  detachKeyboard();
  view.innerHTML = `
    <section class="game" id="gameRoot">
      <header class="game-top" id="gameTop"></header>
      <div class="admin-strip" id="adminStrip"></div>
      <div class="game-body">
        <aside class="rail rail--left">
          <section class="zone zone--deck" id="deckZone"></section>
          <section class="zone zone--excluded" id="excludedZone"></section>
        </aside>
        <main class="board-wrap">
          <div class="board-head" id="boardHead"></div>
          <div class="board" id="board"></div>
          <footer class="board-foot" id="boardFoot"></footer>
        </main>
        <aside class="rail rail--right" id="playerRail"></aside>
      </div>
      <div class="pickbar" id="pickbar"></div>
      <div class="round-flash" id="flash" aria-live="polite"></div>
      <div class="finish-overlay" id="finish"></div>
    </section>
  `;
  G.root = view.querySelector('#gameRoot');
  G.dom = {
    top: view.querySelector('#gameTop'),
    admin: view.querySelector('#adminStrip'),
    deck: view.querySelector('#deckZone'),
    excluded: view.querySelector('#excludedZone'),
    board: view.querySelector('#board'),
    boardHead: view.querySelector('#boardHead'),
    boardFoot: view.querySelector('#boardFoot'),
    rail: view.querySelector('#playerRail'),
    pickbar: view.querySelector('#pickbar'),
    flash: view.querySelector('#flash'),
    finish: view.querySelector('#finish'),
    timerText: null,
    timerBar: null,
    timerBox: null,
  };
  G.root.addEventListener('click', onGameClick);
  attachKeyboard();
  paintAll();

  if (G.phase === 'dealing' && !G.dealScheduled) {
    G.dealScheduled = true;
    G.dealTimer = setTimeout(() => {
      if (!G.active) return;
      G.phase = 'playing';
      startRound();
    }, 1350);
  } else if (G.phase === 'playing' && G.round) {
    const left = Math.max(0, G.round.endsAt - performance.now());
    updateTimerDom(left);
  } else if (G.phase === 'finished') {
    paintFinish();
  }
}

export function cleanupGame() {
  detachKeyboard();
  stopAudio();
  clearTimers();
}

function renderIntro(view) {
  view.innerHTML = `
    <div class="page page--intro">
      <header class="page-head">
        <div class="page-kicker"><span class="kicker-square"></span>TABLE / 可视化桌面</div>
        <div class="page-title-row">
          <div class="page-title-main">
            <h1>桌面<span class="title-sup">P</span></h1>
            <p class="page-lede">这是对局进行时的可视化桌面。<br/>牌堆、主桌面、除外区与每位玩家的库存，都在同一块屏幕上流转。</p>
          </div>
          <div class="page-actions">
            <a class="btn btn--primary" href="#/config">${icon('play')}去配置对局</a>
          </div>
        </div>
      </header>

      <div class="intro-board">
        <div class="intro-zone intro-zone--deck">
          <span class="intro-zone-no">A</span>
          <h3>牌堆</h3>
          <p>所有实体化卡牌的起点。开局时按随机顺序发往主桌面。</p>
        </div>
        <div class="intro-zone intro-zone--table">
          <span class="intro-zone-no">B</span>
          <h3>主桌面</h3>
          <p>按初始牌堆数量自动设置 P1…PN 预设点位。每张卡落在随机点位上。</p>
          <div class="intro-dots">${Array.from({ length: 8 }, (_, i) => `<i>P${i + 1}</i>`).join('')}</div>
        </div>
        <div class="intro-zone intro-zone--inventory">
          <span class="intro-zone-no">C</span>
          <h3>玩家库存</h3>
          <p>抢对的卡牌进入对应玩家的库存，每张记 1 分。</p>
        </div>
        <div class="intro-zone intro-zone--excluded">
          <span class="intro-zone-no">D</span>
          <h3>除外区</h3>
          <p>整回合无人抢到的卡牌进入除外区，不再参与后续回合。</p>
        </div>
      </div>

      <div class="intro-start">
        <div>
          <span class="intro-kicker">NO GAME IN SESSION</span>
          <h2>还没有进行中的对局</h2>
          <p>先读取终端卡、配置玩家与回合时长，桌面会自动铺开。</p>
        </div>
        <div class="intro-actions">
          <a class="btn btn--primary" href="#/config">${icon('play')}开始准备</a>
          <a class="btn btn--ghost" href="#/reader">${icon('scan')}读卡模块</a>
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* 绘制                                                                */
/* ------------------------------------------------------------------ */

function paintAll() {
  if (!G.dom) return;
  paintHeader();
  paintAdmin();
  paintZones();
  paintBoard();
  paintRails();
  paintPickbar();
}

function answerCard() {
  if (!G.round) return null;
  return getCard(G.round.answerId);
}

function currentLeft() {
  if (!G.round || G.phase !== 'playing') return 0;
  return Math.max(0, G.round.endsAt - performance.now());
}

function paintHeader() {
  const top = G.dom.top;
  const roundNo = G.round ? G.round.no : G.roundNo;
  const terminalNames = (G.config?.terminals || []).map((id) => getCard(id)?.name).filter(Boolean);
  top.innerHTML = `
    <div class="game-round">
      <span>ROUND</span>
      <b>${roundNo ? String(roundNo).padStart(2, '0') : '--'}</b>
      <small>${G.phase === 'finished' ? '终局' : G.phase === 'dealing' ? '发牌中' : `共 ${G.table.length} 点位`}</small>
    </div>
    <div class="game-timer" id="timerBox">
      <div class="timer-digits"><b id="timerText">--:--</b><small>SECONDS</small></div>
      <div class="timer-track"><i id="timerBar"></i></div>
    </div>
    <div class="game-audio" id="audioBox">${audioMarkup()}</div>
    <div class="game-meta">
      <span class="meta-label">TERMINAL</span>
      <b>${esc(terminalNames.join(' / ') || '—')}</b>
    </div>
    <div class="game-actions">
      <button class="game-btn ${G.adminView ? 'is-active' : ''} ${soloMode() ? 'is-hidden' : ''}" type="button" data-action="toggle-admin">
        ${icon('eye')}<span>管理员视角</span>
      </button>
      <button class="game-btn" type="button" data-action="exit">${icon('close')}<span>退出</span></button>
    </div>
  `;
  G.dom.timerText = top.querySelector('#timerText');
  G.dom.timerBar = top.querySelector('#timerBar');
  G.dom.timerBox = top.querySelector('#timerBox');
  updateTimerDom(currentLeft());
}

function audioMarkup() {
  let label = '等待回合开始';
  let tone = 'idle';
  if (G.phase === 'dealing') label = '正在实体化卡牌';
  else if (G.phase === 'finished') label = '对局已结束';
  else if (G.round) {
    if (G.audioBlocked) {
      label = '自动播放被拦截';
      tone = 'blocked';
    } else if (G.audioState === 'loading') {
      label = '正在载入读咏…';
      tone = 'loading';
    } else if (G.audioState === 'playing') {
      label = '读咏播放中';
      tone = 'playing';
    } else if (G.audioState === 'paused') {
      label = '读咏已暂停';
      tone = 'paused';
    } else if (G.audioState === 'ended') {
      label = '读咏已结束';
      tone = 'ended';
    } else {
      label = '准备播放';
    }
  }
  return `
    <div class="audio-status audio-status--${tone}">
      <span class="equalizer" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <div class="audio-copy"><b>读咏 / READING</b><small>${label}</small></div>
      ${tone === 'blocked' ? `<button class="mini-play" type="button" data-action="play-audio">${icon('play')}播放</button>` : ''}
    </div>
  `;
}

function paintAdmin() {
  const strip = G.dom.admin;
  if (soloMode() || !G.adminView || G.phase === 'idle' || G.phase === 'finished') {
    strip.className = 'admin-strip';
    strip.innerHTML = '';
    return;
  }
  strip.className = 'admin-strip is-open';
  if (G.phase === 'dealing' || !G.round) {
    strip.innerHTML = `
      <div class="admin-inner admin-inner--idle">
        <span class="admin-tag">ADMIN</span>
        <span class="admin-idle-text">${G.phase === 'finished' ? '对局已结束' : '等待本回合开始…'}</span>
      </div>
    `;
    return;
  }
  const answer = getCard(G.round.answerId);
  const hint = getCard(G.round.hintCardId);
  const ext = G.round.ext;
  const isReveal = G.phase === 'reveal';
  strip.innerHTML = `
    <div class="admin-inner">
      <span class="admin-tag">ADMIN</span>
      <div class="admin-answer">
        <span class="admin-card" id="adminAnswerCard"></span>
        <div class="admin-answer-copy">
          <span>本回合答案</span>
          <b>${esc(answer?.name || '—')}</b>
        </div>
      </div>
      <div class="admin-audio" id="adminAudio" title="${esc(hint?.name ? `来源卡牌：${hint.name}` : '')}">
        <span>${icon('music')}读咏</span>
        <b>${esc(ext?.name || '—')}</b>
        <small>${ext?.durationMs ? formatDuration(ext.durationMs) : ''}</small>
      </div>
      <div class="admin-actions">
        ${!isReveal ? `
          ${G.audioBlocked ? `
            <button class="admin-btn admin-btn--primary" type="button" data-action="play-audio">
              ${icon('play')}播放读咏
            </button>
          ` : `
            <button class="admin-btn" type="button" data-action="pause-audio">
              ${icon(G.audioState === 'playing' ? 'pause' : 'play')}${G.audioState === 'paused' ? '继续音频' : G.audioState === 'ended' ? '重播读咏' : '暂停音频'}
            </button>
          `}
          <button class="admin-btn" type="button" data-action="end-round" title="按无人抢到处理，卡牌进入除外区">
            ${icon('skip')}结束本回合
          </button>
        ` : `
          <button class="admin-btn admin-btn--primary" type="button" data-action="next-round">
            ${icon('arrowRight')}立即下一回合
          </button>
        `}
        <button class="admin-btn admin-btn--danger" type="button" data-action="end-game">${icon('flag')}结束对局</button>
      </div>
      <span class="admin-warn">仅管理员 / 操作员可见</span>
    </div>
  `;
  const holder = strip.querySelector('#adminAnswerCard');
  if (holder && answer) holder.append(cardEl(answer, { lazy: false, className: 'kcard--admin', badge: false }));
}

function paintZones() {
  const deckCount = G.phase === 'dealing' ? G.table.length : 0;
  const terminals = (G.config?.terminals || []).map((id) => getCard(id)).filter(Boolean);
  G.dom.deck.innerHTML = `
    <div class="zone-head"><span>牌堆</span><small>DECK</small></div>
    <div class="deck-stack ${G.phase === 'dealing' ? 'is-dealing' : ''}">
      <i></i><i></i><i></i><b>${deckCount}</b>
      <span>${G.phase === 'dealing' ? '实体化中' : '已发完'}</span>
    </div>
    <div class="zone-foot">
      <span>终端卡</span>
      <b>${esc(terminals.map((card) => card.name).join(' / ') || '—')}</b>
    </div>
  `;

  const excluded = G.table.filter((entry) => entry.status === 'excluded');
  G.dom.excluded.innerHTML = `
    <div class="zone-head"><span>除外区</span><small>EXCLUDED</small></div>
    <div class="excluded-count"><b>${excluded.length}</b><span>张</span></div>
    <div class="excluded-list">
      ${excluded.slice(-4).map((entry) => {
        const card = getCard(entry.cardId);
        return card ? `<span class="excluded-thumb" title="${esc(card.name)}">${cardArt(card) ? `<img src="${esc(cardArt(card).image)}" alt="">` : `<i>${TYPE_META[typeOf(card)].short}</i>`}</span>` : '';
      }).join('') || '<span class="zone-empty">—</span>'}
    </div>
    <p class="zone-note">无人抢到的卡牌会停在这里。</p>
  `;
}

function paintBoard() {
  const n = G.table.length;
  const cols = clamp(Math.ceil(Math.sqrt(n * 1.35)), 2, 6);
  G.dom.board.style.setProperty('--cols', cols);
  G.dom.board.classList.toggle('is-dense', n > 12);
  G.dom.board.classList.toggle('is-tiny', n > 20);
  G.dom.boardHead.innerHTML = `
    <span class="board-title">主桌面 <small>MAIN TABLE</small></span>
    <span class="board-sub">${G.table.filter((entry) => entry.status === 'table').length} 张在场 · 共 ${n} 个点位</span>
  `;
  const showStateFor = G.phase === 'reveal' ? G.round?.no : G.phase === 'finished' ? null : null;
  const frag = document.createDocumentFragment();

  G.table.forEach((entry) => {
    const card = getCard(entry.cardId);
    const showCard = entry.status === 'table'
      || (G.phase === 'reveal' && entry.roundNo === G.round?.no)
      || (G.phase === 'finished' && entry.status !== 'table');
    const slot = document.createElement('div');
    slot.className = 'board-slot';
    slot.dataset.slot = String(entry.position);
    slot.style.setProperty('--slot-i', String(entry.position));
    if (entry.status === 'table' && card) slot.dataset.card = entry.cardId;

    const coord = document.createElement('span');
    coord.className = 'slot-coord';
    coord.textContent = `P${entry.position + 1}`;
    slot.append(coord);

    if (showCard && card) {
      const node = cardEl(card, {
        lazy: false,
        badge: false,
        coordinate: false,
        className: 'kcard--table',
      });
      if (entry.status === 'won') {
        slot.classList.add('is-captured');
        slot.style.setProperty('--winner', G.players.find((p) => p.id === entry.winnerId)?.color || '#c63a2b');
        node.classList.add('is-won');
      } else if (entry.status === 'excluded') {
        slot.classList.add('is-excluded');
      }
      if (G.selected === entry.cardId && entry.status === 'table' && G.phase === 'playing') {
        slot.classList.add('is-selected');
      }
      if (G.adminView && G.phase === 'playing' && G.round?.answerId === entry.cardId) {
        slot.classList.add('is-answer');
      }
      if (G.phase === 'dealing') slot.classList.add('is-dealing');
      slot.append(node);
      const label = document.createElement('span');
      label.className = 'slot-label';
      if (entry.status === 'won') {
        label.textContent = `+1 · ${G.players.find((p) => p.id === entry.winnerId)?.name || ''}`;
      } else if (entry.status === 'excluded') {
        label.textContent = '除外';
      } else if (G.selected === entry.cardId && G.phase === 'playing') {
        label.textContent = '已选中';
      }
      if (label.textContent) slot.append(label);
    } else {
      slot.classList.add('is-empty');
      slot.innerHTML = `<span class="slot-coord">P${entry.position + 1}</span><span class="slot-empty-mark">空</span>`;
    }
    frag.append(slot);
  });

  G.dom.board.innerHTML = '';
  G.dom.board.append(frag);

  let hint = '点击卡牌，选择抢到它的玩家';
  if (G.phase === 'dealing') hint = '正在按随机顺序实体化卡牌…';
  else if (G.phase === 'reveal') hint = '本回合已结束，稍后进入下一回合';
  else if (G.phase === 'finished') hint = '对局已结束';
  else if (G.phase === 'playing') {
    const lockedCount = scorers().filter((player) => player.locked).length;
    if (soloMode()) {
      hint = lockedCount ? '本轮已选错，等待下一回合' : '点击卡牌，系统会直接判定是否得分';
    } else {
      hint = lockedCount ? `${lockedCount} 位玩家本轮已锁定` : '点击卡牌，选择抢到它的玩家';
    }
  }
  G.dom.boardFoot.innerHTML = `
    <span>${esc(hint)}</span>
    <span class="foot-meta">剩 1 张即终局 · 每张 +1 分</span>
  `;
}

function paintRails() {
  const list = scorers();
  const adminList = admins();
  G.dom.rail.innerHTML = `
    <div class="rail-head"><span>玩家</span><small>${list.length} PLAYERS${adminList.length ? ` · ${adminList.length} ADMIN` : ''}</small></div>
    <div class="player-stack">
      ${list.map((player, index) => {
        const inv = player.inventory.map((id) => getCard(id)).filter(Boolean);
        const thumbs = inv.slice(0, 4).map((card) => (cardArt(card)
          ? `<span class="inv-thumb" title="${esc(card.name)}"><img src="${esc(cardArt(card).image)}" alt="" /></span>`
          : `<span class="inv-thumb inv-thumb--text" title="${esc(card.name)}"><i>${esc(TYPE_META[typeOf(card)].short)}</i></span>`)).join('');
        return `
          <div class="player-card ${player.locked ? 'is-locked' : ''}" style="--pcolor:${player.color}">
            <span class="player-colorbar"></span>
            <div class="player-top">
              <span class="player-index">${String(index + 1).padStart(2, '0')}</span>
              <div class="player-name">
                <b>${esc(player.name)}</b>
                <small>玩家 / PLAYER</small>
              </div>
              <div class="player-score"><b>${player.score}</b><span>分</span></div>
            </div>
            <div class="player-inv">
              ${thumbs || '<span class="inv-empty">尚无战利品</span>'}
              ${inv.length > 4 ? `<span class="inv-more">+${inv.length - 4}</span>` : ''}
            </div>
            ${player.locked ? '<span class="player-locked">本轮已锁定</span>' : ''}
          </div>
        `;
      }).join('')}
    </div>
    ${adminList.length ? `
      <div class="admin-players">
        ${adminList.map((player) => `
          <div class="admin-player" style="--pcolor:${player.color}">
            <span class="admin-player-name">${esc(player.name)}</span>
            <small>管理员 · 不参与计分</small>
          </div>
        `).join('')}
      </div>
    ` : ''}
    <div class="rail-note">${icon('info')}库存中的每张卡牌记 1 分</div>
  `;
}

function paintPickbar() {
  const bar = G.dom.pickbar;
  // 单人模式：没有管理员，选卡即判定，不显示“判定给哪位玩家”
  if (soloMode() || !G.selected || G.phase !== 'playing' || G.round?.status !== 'playing') {
    bar.className = 'pickbar';
    bar.innerHTML = '';
    return;
  }
  const entry = G.table.find((item) => item.cardId === G.selected);
  const card = entry ? getCard(entry.cardId) : null;
  if (!card) {
    bar.className = 'pickbar';
    return;
  }
  const candidates = scorers();
  const available = candidates.filter((player) => !player.locked);
  const thumb = cardArt(card);
  bar.className = 'pickbar is-open';
  bar.innerHTML = `
    <div class="pickbar-inner">
      <div class="pickbar-card">
        <span class="pickbar-thumb">${thumb ? `<img src="${esc(thumb.image)}" alt="">` : ''}</span>
        <div><span>已选中</span><b>${esc(card.name)}</b></div>
      </div>
      <div class="pickbar-prompt">判定给哪位玩家？</div>
      <div class="pickbar-players">
        ${candidates.map((player, index) => `
          <button class="pick-player ${player.locked ? 'is-locked' : ''}" type="button"
                  data-action="pick" data-player="${player.id}"
                  style="--pcolor:${player.color}" ${player.locked ? 'disabled' : ''}>
            <i>${index + 1}</i><b>${esc(player.name)}</b><small>${player.locked ? '本轮已锁定' : `${player.score} 分`}</small>
          </button>
        `).join('')}
      </div>
      <button class="pick-cancel" type="button" data-action="cancel-pick" aria-label="取消选择">${icon('close')}</button>
    </div>
    <p class="pickbar-hint">${available.length ? '按数字键快速判定 · Esc 取消' : '所有玩家本轮均已锁定，等待下一回合'}</p>
  `;
}

function updateTimerDom(leftMs) {
  if (!G.dom?.timerText) return;
  const total = G.round ? G.round.totalMs : (G.config?.seconds || 25) * 1000;
  if (G.phase === 'dealing') {
    G.dom.timerText.textContent = '--:--';
    G.dom.timerBar.style.width = '100%';
    G.dom.timerBox?.classList.remove('is-danger', 'is-low');
    return;
  }
  if (G.phase === 'finished' || G.phase === 'idle') {
    G.dom.timerText.textContent = '00:00';
    G.dom.timerBar.style.width = '0%';
    return;
  }
  if (G.phase === 'reveal') {
    G.dom.timerText.textContent = '00:00';
    G.dom.timerBar.style.width = '0%';
    G.dom.timerBox?.classList.remove('is-danger');
    return;
  }
  const safe = Math.max(0, leftMs);
  const { text } = splitSeconds(safe / 1000);
  G.dom.timerText.textContent = text;
  const pct = total ? clamp((safe / total) * 100, 0, 100) : 0;
  G.dom.timerBar.style.width = `${pct}%`;
  G.dom.timerBox?.classList.toggle('is-danger', safe <= 5000);
  G.dom.timerBox?.classList.toggle('is-low', safe <= 10000);
}

/* ------------------------------------------------------------------ */
/* 回合流程                                                            */
/* ------------------------------------------------------------------ */

function remainingTable() {
  return G.table.filter((entry) => entry.status === 'table');
}

function startRound() {
  clearTimers();
  G.round = null;
  if (G.dom?.flash) {
    G.dom.flash.classList.remove('is-open');
    G.dom.flash.innerHTML = '';
  }
  if (!G.active || G.phase === 'finished') return;
  const remaining = remainingTable();
  if (remaining.length <= 1) {
    finishGame(remaining.length === 1 ? '桌面仅剩 1 张' : '桌面已清空');
    return;
  }

  G.roundNo += 1;
  G.phase = 'playing';
  G.selected = null;
  G.players.forEach((player) => { player.locked = false; });

  const entry = pick(remaining);
  const answer = getCard(entry.cardId);
  const hints = hintAudios(answer);
  if (!hints.length) {
    entry.status = 'excluded';
    entry.roundNo = G.roundNo;
    toast(`「${answer?.name || '卡牌'}」没有可播放的读咏，已移入除外区`, { kind: 'warn' });
    G.phase = 'reveal';
    paintAll();
    G.advanceTimer = setTimeout(nextRound, 900);
    return;
  }
  const hint = pick(hints);
  const totalMs = (G.config?.seconds || 25) * 1000;
  G.round = {
    no: G.roundNo,
    answerId: entry.cardId,
    hintCardId: hint.card.id,
    ext: hint.ext,
    startedAt: performance.now(),
    endsAt: performance.now() + totalMs,
    totalMs,
    status: 'playing',
    paused: false,
    wrongPlayers: [],
  };
  G.audioState = 'loading';
  G.audioBlocked = false;

  paintAll();
  playRoundAudio();
  startCountdown();
  sfx.deal();
}

function startCountdown() {
  clearTimeout(G.endTimer);
  const left = Math.max(0, G.round.endsAt - performance.now());
  G.endTimer = setTimeout(() => {
    if (G.round?.status === 'playing') handleTimeout();
  }, left + 40);

  cancelAnimationFrame(G.raf);
  const loop = () => {
    if (!G.active || G.phase !== 'playing' || G.round?.status !== 'playing') return;
    updateTimerDom(Math.max(0, G.round.endsAt - performance.now()));
    G.raf = requestAnimationFrame(loop);
  };
  G.raf = requestAnimationFrame(loop);
  updateTimerDom(left);
}

function handleTimeout() {
  if (G.phase !== 'playing' || G.round?.status !== 'playing') return;
  endRoundAsTimeout('timeout');
}

function endRoundAsTimeout(reason = 'timeout', delay = 2100) {
  if (!G.round) return;
  if (G.round.status !== 'playing') return;
  const answer = getCard(G.round.answerId);
  G.round.status = 'timeout';
  G.phase = 'reveal';
  G.selected = null;
  clearTimeout(G.endTimer);
  cancelAnimationFrame(G.raf);
  stopAudio();
  const entry = G.table.find((item) => item.cardId === G.round.answerId);
  if (entry) {
    entry.status = 'excluded';
    entry.roundNo = G.round.no;
  }
  G.history.push({
    no: G.round.no,
    type: 'timeout',
    cardId: G.round.answerId,
    reason,
  });
  const title = reason === 'admin'
    ? `管理员结束本回合`
    : reason === 'allwrong'
      ? '全员失误'
      : '无人抢到';
  showFlash(title, `「${answer?.name || '卡牌'}」进入除外区`, 'timeout');
  sfx.wrong();
  paintAll();
  scheduleAdvance(delay);
}

function winCard(player, entry) {
  if (!G.round || G.round.status !== 'playing') return;
  const card = getCard(entry.cardId);
  G.round.status = 'correct';
  G.phase = 'reveal';
  G.selected = null;
  clearTimeout(G.endTimer);
  cancelAnimationFrame(G.raf);
  stopAudio();
  entry.status = 'won';
  entry.winnerId = player.id;
  entry.roundNo = G.round.no;
  player.score += 1;
  player.inventory.push(entry.cardId);
  G.history.push({
    no: G.round.no,
    type: 'correct',
    cardId: entry.cardId,
    playerId: player.id,
  });
  showFlash(`${player.name} 抢到「${card?.name || ''}」`, '+1 分 · 卡牌进入库存', 'correct');
  sfx.correct();
  paintAll();
  scheduleAdvance(2100);
}

function wrongPick(player, entry) {
  if (!G.round || G.round.status !== 'playing') return;
  player.locked = true;
  G.round.wrongPlayers.push(player.id);
  G.selected = null;
  const slot = G.dom.board.querySelector(`[data-slot="${entry.position}"]`);
  if (slot) {
    slot.classList.add('is-wrong');
    slot.classList.remove('is-selected');
    const label = slot.querySelector('.slot-label');
    if (label && label.textContent === '已选中') label.remove();
    setTimeout(() => slot.classList.remove('is-wrong'), 650);
  }
  const card = getCard(entry.cardId);
  toast(`${player.name} 判定错误：「${card?.name || ''}」不是本回合答案 · 本轮锁定`, { kind: 'warn', ms: 2600 });
  sfx.wrong();
  paintRails();
  paintPickbar();
  const allLocked = scorers().every((item) => item.locked);
  if (allLocked) {
    toast('所有玩家本轮均已锁定', { kind: 'warn' });
    setTimeout(() => {
      if (G.round?.status === 'playing') endRoundAsTimeout('allwrong');
    }, 750);
  }
}

function scheduleAdvance(delay = 2100) {
  clearTimeout(G.advanceTimer);
  const remaining = remainingTable().length;
  G.advanceTimer = setTimeout(() => {
    if (!G.active || G.phase === 'finished') return;
    if (remaining <= 1) {
      finishGame(remaining === 1 ? '桌面仅剩 1 张' : '桌面已清空');
    } else {
      nextRound();
    }
  }, delay);
}

function nextRound() {
  clearTimeout(G.advanceTimer);
  G.advanceTimer = 0;
  if (!G.active || G.phase === 'finished') return;
  if (remainingTable().length <= 1) {
    finishGame(remainingTable().length === 1 ? '桌面仅剩 1 张' : '桌面已清空');
    return;
  }
  G.round = null;
  G.selected = null;
  startRound();
}

function finishGame(reason = '') {
  if (G.phase === 'finished') return;
  G.phase = 'finished';
  G.endedReason = reason;
  G.selected = null;
  clearTimers();
  stopAudio();
  paintAll();
  paintFinish();
  sfx.finish();
}

/* ------------------------------------------------------------------ */
/* 交互                                                                */
/* ------------------------------------------------------------------ */

function selectCard(cardId) {
  if (G.phase !== 'playing' || G.round?.status !== 'playing') return;
  const entry = G.table.find((item) => item.cardId === cardId);
  if (!entry || entry.status !== 'table') return;
  if (!scorers().some((player) => !player.locked)) return;
  // 单人模式：没有管理员时，点卡就由系统直接判定——命中答案计分，否则本轮锁定
  if (soloMode()) {
    const player = scorers()[0];
    if (player.locked) return;
    sfx.click();
    if (cardId === G.round.answerId) winCard(player, entry);
    else wrongPick(player, entry);
    return;
  }
  G.selected = G.selected === cardId ? null : cardId;
  sfx.click();
  paintBoard();
  paintPickbar();
}

async function onGameClick(event) {
  const actionEl = event.target.closest('[data-action]');
  if (actionEl) {
    event.preventDefault();
    await handleAction(actionEl.dataset.action, actionEl);
    return;
  }
  const slot = event.target.closest('[data-slot]');
  if (slot && slot.dataset.card) {
    selectCard(slot.dataset.card);
  }
}

async function handleAction(action, target) {
  switch (action) {
    case 'toggle-admin':
      if (soloMode()) break;
      G.adminView = !G.adminView;
      paintHeader();
      paintAdmin();
      paintBoard();
      toast(G.adminView ? '已打开管理员视角' : '已关闭管理员视角', { kind: 'info', ms: 1600 });
      break;
    case 'exit': {
      if (G.phase === 'finished') {
        abortGame();
        location.hash = '#/config';
        return;
      }
      const ok = await confirmDialog({
        title: '退出当前对局？',
        message: '本局进度不会保存；牌库与配置不受影响。',
        confirmLabel: '退出对局',
        danger: true,
      });
      if (!ok) return;
      abortGame();
      location.hash = '#/config';
      break;
    }
    case 'pause-audio':
      toggleAudioPause();
      break;
    case 'play-audio':
      G.audioBlocked = false;
      playRoundAudio();
      break;
    case 'end-round':
      if (G.phase === 'playing') {
        endRoundAsTimeout('admin', 1600);
        toast('管理员结束了本回合，即将进入下一回合', { kind: 'info' });
      }
      break;
    case 'next-round':
      if (G.phase === 'reveal') nextRound();
      break;
    case 'end-game': {
      const ok = await confirmDialog({
        title: '结束整局对局？',
        message: '当前比分将直接结算，桌面上的卡牌不再继续。',
        confirmLabel: '结束对局',
        danger: true,
      });
      if (!ok) return;
      finishGame('管理员结束对局');
      break;
    }
    case 'pick': {
      const player = G.players.find((item) => item.id === target.dataset.player);
      const entry = G.table.find((item) => item.cardId === G.selected);
      if (!player || !entry || player.locked) return;
      if (player.role === 'admin') {
        toast('管理员不参与计分，不能获得卡牌', { kind: 'warn' });
        return;
      }
      if (entry.cardId === G.round?.answerId) winCard(player, entry);
      else wrongPick(player, entry);
      break;
    }
    case 'cancel-pick':
      G.selected = null;
      paintBoard();
      paintPickbar();
      break;
    case 'restart':
      beginGame(G.config);
      break;
    case 'to-config':
      abortGame();
      location.hash = '#/config';
      break;
    case 'to-library':
      abortGame();
      location.hash = '#/library';
      break;
    default:
      break;
  }
}

function showFlash(title, sub, tone = '') {
  const node = G.dom?.flash;
  if (!node) return;
  node.className = `round-flash is-open ${tone}`;
  node.innerHTML = `<div class="flash-inner"><b>${esc(title)}</b><span>${esc(sub)}</span></div>`;
  clearTimeout(G.flashTimer);
  G.flashTimer = setTimeout(() => {
    node.classList.remove('is-open');
  }, 2600);
}

/* ------------------------------------------------------------------ */
/* 音频                                                                */
/* ------------------------------------------------------------------ */

function playRoundAudio() {
  if (!G.round?.ext?.url) return;
  stopAudio();
  G.audioBlocked = false;
  G.audioState = 'loading';
  paintHeader();
  paintAdmin();

  const ext = G.round.ext;
  const audio = new Audio();
  audio.preload = 'auto';
  audio.volume = 0.9;
  audio.src = ext.url;
  G.audio = audio;
  G.audioStopping = false;

  const start = (ext.startMs || 0) / 1000;
  const end = start + (ext.durationMs ? ext.durationMs / 1000 : Infinity);

  audio.addEventListener('loadedmetadata', () => {
    if (start > 0 && Number.isFinite(audio.duration)) {
      try { audio.currentTime = Math.min(start, Math.max(0, audio.duration - 0.3)); } catch { /* noop */ }
    }
  }, { once: true });

  audio.addEventListener('playing', () => {
    G.audioState = 'playing';
    G.audioBlocked = false;
    paintAudioOnly();
  });
  audio.addEventListener('pause', () => {
    if (G.audioStopping) return;
    if (G.round && G.phase === 'playing') {
      G.audioState = 'paused';
      paintAudioOnly();
    }
  });
  audio.addEventListener('ended', () => {
    G.audioState = 'ended';
    paintAudioOnly();
  });
  audio.addEventListener('error', () => {
    G.audioState = 'ended';
    paintAudioOnly();
  });
  audio.addEventListener('timeupdate', () => {
    if (Number.isFinite(end) && audio.currentTime >= end) {
      audio.pause();
      G.audioState = 'ended';
      paintAudioOnly();
    }
  });

  audio.play().then(() => {
    G.audioState = 'playing';
    paintAudioOnly();
  }).catch(() => {
    G.audioBlocked = true;
    G.audioState = 'blocked';
    paintAudioOnly();
    toast('浏览器拦截了自动播放，请点击「播放」', { kind: 'warn' });
  });
}

function paintAudioOnly() {
  if (!G.dom) return;
  const box = G.dom.top?.querySelector('#audioBox');
  if (box) box.innerHTML = audioMarkup();
  paintAdmin();
}

function toggleAudioPause() {
  if (!G.round) return;
  if (G.audioBlocked) {
    G.audioBlocked = false;
    playRoundAudio();
    return;
  }
  const audio = G.audio;
  if (!audio) {
    playRoundAudio();
    return;
  }
  if (G.audioState === 'ended') {
    playRoundAudio();
    return;
  }
  if (audio.paused) {
    audio.play().then(() => {
      G.audioState = 'playing';
      G.round.paused = false;
      paintAudioOnly();
    }).catch(() => {
      G.audioBlocked = true;
      G.audioState = 'blocked';
      paintAudioOnly();
    });
  } else {
    audio.pause();
    G.audioState = 'paused';
    G.round.paused = true;
    paintAudioOnly();
  }
}

function stopAudio() {
  if (G.audio) {
    G.audioStopping = true;
    try {
      G.audio.pause();
      G.audio.removeAttribute('src');
      G.audio.load();
    } catch { /* noop */ }
    G.audio = null;
  }
  G.audioState = 'idle';
  G.audioBlocked = false;
  G.audioStopping = false;
}

/* ------------------------------------------------------------------ */
/* 终局                                                                */
/* ------------------------------------------------------------------ */

function paintFinish() {
  const finish = G.dom?.finish;
  if (!finish) return;
  finish.classList.add('is-open');
  const ranked = scorers()
    .map((player) => ({ ...player, cards: player.inventory.map((id) => getCard(id)).filter(Boolean) }))
    .sort((a, b) => b.score - a.score || b.cards.length - a.cards.length || a.name.localeCompare(b.name, 'zh'));
  const top = ranked[0];
  const winners = top && top.score > 0 ? ranked.filter((p) => p.score === top.score) : [];
  const winnerText = winners.length
    ? winners.map((p) => p.name).join('、')
    : '本局无人得分';
  const excludedCount = G.table.filter((entry) => entry.status === 'excluded').length;
  const remaining = remainingTable();
  const remainingCard = remaining.length === 1 ? getCard(remaining[0].cardId) : null;
  const rounds = G.history.length;

  finish.innerHTML = `
    <div class="finish-panel">
      <header class="finish-head">
        <span class="finish-kicker">FINAL / 终局</span>
        <h2>对局结束</h2>
        <p>${esc(G.endedReason || '桌面仅剩 1 张')} · 共 ${rounds} 回合 · 除外 ${excludedCount} 张</p>
      </header>
      <div class="finish-winner">
        <span>WINNER</span>
        <b>${esc(winnerText)}</b>
        ${winners.length ? `<small>${winners[0].score} 分</small>` : '<small>桌面清空或管理员提前结束</small>'}
      </div>
      <div class="finish-ranking">
        ${ranked.map((player, index) => `
          <div class="rank-row" style="--pcolor:${player.color}">
            <span class="rank-no">${String(index + 1).padStart(2, '0')}</span>
            <div class="rank-name">
              <b>${esc(player.name)}</b>
              <small>${player.role === 'admin' ? '管理员' : '玩家'} · ${player.cards.length} 张卡</small>
            </div>
            <div class="rank-cards">
              ${player.cards.map((card) => `<span class="rank-card" title="${esc(card.name)}">${cardArt(card) ? `<img src="${esc(cardArt(card).image)}" alt="">` : `<i>${esc(card.name)}</i>`}</span>`).join('') || '<span class="rank-empty">—</span>'}
            </div>
            <div class="rank-score"><b>${player.score}</b><span>分</span></div>
          </div>
        `).join('')}
      </div>
      ${admins().length ? `<p class="finish-admins">管理员：${admins().map((a) => esc(a.name)).join('、')}（不参与计分）</p>` : ''}
      ${remainingCard ? `<p class="finish-remaining">桌面残牌：<b>${esc(remainingCard.name)}</b>（未被抢到，不计分）</p>` : ''}
      <div class="finish-actions">
        <button class="btn btn--primary" type="button" data-action="restart">${icon('refresh')}再来一局</button>
        <button class="btn btn--ghost" type="button" data-action="to-config">${icon('grid')}返回配置</button>
        <button class="btn btn--ghost" type="button" data-action="to-library">${icon('card')}牌库</button>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* 键盘                                                                */
/* ------------------------------------------------------------------ */

function attachKeyboard() {
  detachKeyboard();
  G.keyHandler = (event) => {
    if (event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return;
    if (event.key === 'Escape') {
      if (G.selected) {
        G.selected = null;
        paintBoard();
        paintPickbar();
      }
      return;
    }
    if (/^[1-8]$/.test(event.key) && G.selected && G.phase === 'playing') {
      const player = scorers()[Number(event.key) - 1];
      if (!player || player.locked) return;
      const entry = G.table.find((item) => item.cardId === G.selected);
      if (!entry) return;
      if (entry.cardId === G.round?.answerId) winCard(player, entry);
      else wrongPick(player, entry);
    }
  };
  document.addEventListener('keydown', G.keyHandler);
}

function detachKeyboard() {
  if (G.keyHandler) {
    document.removeEventListener('keydown', G.keyHandler);
    G.keyHandler = null;
  }
}

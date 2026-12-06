import { state, terminalCards, incoming, TYPE_META, setPendingTerminals, audioExts, hintAudios } from './store.js';
import { cardEl } from './card.js';
import { esc, emptyState, icon, toast, sleep } from './ui.js';
import { sfx } from './sound.js';

let selectedId = null;
let result = null;
let scanning = false;

export function cleanupReader() {
  scanning = false;
  result = null;
}

export function renderReader(view) {
  const terminals = terminalCards();
  const current = terminals.find((card) => card.id === selectedId) || terminals[0] || null;
  selectedId = current?.id || null;
  if (result && result.terminal.id !== selectedId) result = null;

  view.innerHTML = `
    <div class="page page--reader">
      <header class="page-head">
        <div class="page-kicker"><span class="kicker-square"></span>CARD READER / 读卡模块</div>
        <div class="page-title-row">
          <div class="page-title-main">
            <h1>读卡<span class="title-sup">CR-01</span></h1>
            <p class="page-lede">读取一张终端卡，取出它的一级映入卡牌。<br/>这些卡牌会在桌面上被实体化，成为本局的牌堆。</p>
          </div>
          <div class="page-actions">
            <a class="btn btn--ghost" href="#/library">${icon('card')}管理牌库</a>
          </div>
        </div>
      </header>

      ${terminals.length ? `
        <div class="reader-grid">
          <section class="reader-console">
            <header class="console-head">
              <span class="console-title">${icon('scan')} CR-01 · 终端读卡器</span>
              <span class="console-led ${scanning ? 'is-on' : ''}" id="consoleLed"><i></i>${scanning ? 'READING' : 'STANDBY'}</span>
            </header>
            <div class="console-screen">
              <div class="reader-slot" id="readerSlot"></div>
              <div class="reader-status" id="readerStatus">
                ${result ? '读取完成' : '等待放入终端卡'}
              </div>
              <div class="scan-beam" aria-hidden="true"></div>
              <span class="console-coord">X:00 · Y:00</span>
            </div>
            <div class="reader-select">
              <div class="reader-select-head"><span>选择终端卡</span><small>${terminals.length} 张可用</small></div>
              <div class="terminal-list" id="terminalList">
                ${terminals.map((card) => `<button type="button" class="terminal-item ${card.id === selectedId ? 'is-active' : ''}" data-terminal="${esc(card.id)}"></button>`).join('')}
              </div>
            </div>
            <button class="btn btn--primary btn--wide" id="readBtn" type="button" ${scanning ? 'disabled' : ''}>
              ${icon('scan')}${scanning ? '读取中…' : '读取终端卡'}
            </button>
            <p class="console-hint">V0.1.3 以软件模拟读卡流程；真实 NFC / 扫码读卡器可在后续版本接入。</p>
          </section>

          <section class="reader-output" id="readerOutput"></section>
        </div>
      ` : emptyState({
        title: '还没有终端卡',
        text: '终端卡是「只有映入、没有映出」的卡牌。读取它，就能把一级映入卡牌实体化到桌面。',
        action: '<a class="btn btn--primary" href="#/library">去牌库建卡</a>',
      })}
    </div>
  `;

  if (!terminals.length) return;

  // 终端卡列表缩略图
  for (const btn of view.querySelectorAll('[data-terminal]')) {
    const card = state.cards.find((item) => item.id === btn.dataset.terminal);
    if (card) {
      btn.append(cardEl(card, { lazy: false, className: 'kcard--terminal-mini' }));
      const label = document.createElement('span');
      label.className = 'terminal-item-label';
      label.innerHTML = `<b>${esc(card.name)}</b><small>映入 ${incoming(card.id).length}</small>`;
      btn.append(label);
    }
    btn.addEventListener('click', () => {
      if (scanning) return;
      selectedId = btn.dataset.terminal;
      result = null;
      sfx.click();
      renderReader(view);
    });
  }

  renderSlot(view, current);
  renderOutput(view, current);

  view.querySelector('#readBtn').addEventListener('click', () => scan(view, current));
}

function renderSlot(view, card) {
  const slot = view.querySelector('#readerSlot');
  if (!slot) return;
  slot.innerHTML = '';
  if (!card) {
    slot.innerHTML = '<div class="slot-empty"><span>读取终端卡</span><small>将卡放在感应区</small></div>';
    return;
  }
  slot.append(cardEl(card, { lazy: false, badge: true, className: 'kcard--reader' }));
}

function renderOutput(view, terminal) {
  const out = view.querySelector('#readerOutput');
  if (!out) return;
  if (!terminal) {
    out.innerHTML = emptyState({ title: '等待终端卡', text: '在左侧选择一张终端卡，然后读取。' });
    return;
  }
  if (!result) {
    const inc = incoming(terminal.id);
    out.innerHTML = `
      <header class="output-head">
        <div>
          <span class="output-kicker">READY / 待读取</span>
          <h2>${esc(terminal.name)}</h2>
          <p>${TYPE_META.terminal.label} · 映入 ${inc.length} 张 · 映出 ${terminal.links.length} 张</p>
        </div>
        <span class="output-status">未读取</span>
      </header>
      <div class="output-placeholder">
        <div class="output-placeholder-mark">${icon('scan')}</div>
        <p>读取后，这里会显示这张终端卡的一级映入卡牌，并初始化桌面牌堆。</p>
      </div>
      <div class="reader-guide">
        <div class="reader-guide-step"><b>01</b><strong>读取</strong><span>把终端卡放入感应区，读取它的卡牌信息。</span></div>
        <div class="reader-guide-step"><b>02</b><strong>取一级映入</strong><span>沿映射关系取出直接映入这张终端卡的卡牌。</span></div>
        <div class="reader-guide-step"><b>03</b><strong>初始化桌面</strong><span>去重后按随机顺序实体化到桌面预设点位。</span></div>
      </div>
    `;
    return;
  }

  const cards = result.cards;
  const canStart = cards.length >= 2;
  out.innerHTML = `
    <header class="output-head">
      <div>
        <span class="output-kicker">READ OK / 读取完成</span>
        <h2>${esc(result.terminal.name)}</h2>
        <p>一级映入 ${cards.length} 张 · 将作为桌面初始牌堆</p>
      </div>
      <span class="output-status output-status--ok">${icon('check')}已读取</span>
    </header>
    <div class="output-summary">
      <div><b>${cards.length}</b><span>一级映入</span></div>
      <div><b>${cards.filter((card) => card.links.length).length}</b><span>可继续映出</span></div>
      <div><b>${cards.filter((card) => hintAudios(card).length).length}</b><span>有读咏来源</span></div>
    </div>
    <div class="output-cards" id="outputCards"></div>
    ${cards.length === 0 ? `<p class="output-warn">${icon('alert')}这张终端卡没有映入任何卡牌，无法初始化桌面。先在编辑器里建立映射。</p>` : ''}
    ${cards.length === 1 ? `<p class="output-warn">${icon('alert')}只有 1 张映入卡牌，不足 2 张无法开局。</p>` : ''}
    ${cards.some((card) => !hintAudios(card).length) ? `<p class="output-warn">${icon('info')}部分卡牌没有可播放的读咏来源；对局配置中会提示并允许跳过。</p>` : ''}
    <div class="output-actions">
      <button class="btn btn--primary" id="sendToConfig" type="button" ${canStart ? '' : 'disabled'}>${icon('arrowRight')}送入对局配置</button>
      <button class="btn btn--ghost" id="readAgain" type="button">${icon('refresh')}重新读取</button>
    </div>
    <p class="output-note">对局配置中还可以继续添加其它终端卡；重复的一级映入卡牌会自动去重。</p>
  `;

  const grid = out.querySelector('#outputCards');
  for (const card of cards) {
    const node = document.createElement('div');
    node.className = 'output-card';
    node.append(cardEl(card, { lazy: false, badge: true }));
    const meta = document.createElement('span');
    meta.className = 'output-card-meta';
    meta.textContent = `${incoming(card.id).length} 映入 · ${card.links.length} 映出`;
    node.append(meta);
    node.addEventListener('click', () => { location.hash = `#/editor/${card.id}`; });
    grid.append(node);
  }

  out.querySelector('#sendToConfig').addEventListener('click', () => {
    setPendingTerminals([result.terminal.id]);
    location.hash = '#/config';
  });
  out.querySelector('#readAgain').addEventListener('click', () => {
    result = null;
    renderReader(view);
  });
}

async function scan(view, terminal) {
  if (scanning || !terminal) return;
  scanning = true;
  const btn = view.querySelector('#readBtn');
  const led = view.querySelector('#consoleLed');
  const status = view.querySelector('#readerStatus');
  btn.disabled = true;
  btn.innerHTML = `${icon('scan')}读取中…`;
  led.classList.add('is-on');
  led.innerHTML = '<i></i>READING';
  status.textContent = '正在读取终端卡…';
  view.querySelector('.console-screen')?.classList.add('is-scanning');

  await sleep(780);
  if (!view.isConnected || document.body.dataset.view !== 'reader' || !view.querySelector('#readerSlot')) {
    scanning = false;
    return;
  }
  const cards = incoming(terminal.id);
  result = { terminal, cards };
  sfx.scan();
  scanning = false;
  renderReader(view);
  view.querySelector('#readerStatus').textContent = `读取完成 · 一级映入 ${cards.length} 张`;
  toast(`已读取「${terminal.name}」：一级映入 ${cards.length} 张`, { kind: 'success' });
}

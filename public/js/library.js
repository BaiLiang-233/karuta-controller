import { state, TYPE_META, TYPE_ORDER, typeOf, stats, createCard, duplicateCard, deleteCard, incoming, audioExts } from './store.js';
import { cardEl } from './card.js';
import {
  esc, toast, confirmDialog, emptyState, icon, h, openModal, formatBytes,
} from './ui.js';
import { exportTerminalWithUI, importTerminalWithUI } from './bundle-ui.js';
import { batchImportWithUI } from './batch-ui.js';
import { exportCardImages } from './card-image.js';

let filter = 'all';
let query = '';
/** 多选模式：选择卡牌并导出卡图 */
let selecting = false;
const selected = new Set();

function typeCounts() {
  const counts = { all: state.cards.length, blank: 0, audio: 0, character: 0, composite: 0, terminal: 0 };
  for (const card of state.cards) counts[typeOf(card)] += 1;
  return counts;
}

function matches(card) {
  if (filter !== 'all' && typeOf(card) !== filter) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return card.name.toLowerCase().includes(q)
    || card.kana.toLowerCase().includes(q)
    || card.note.toLowerCase().includes(q);
}

function renderStats() {
  const s = stats();
  return `
    <div class="stat-row">
      <div class="stat stat--ink"><b>${s.total}</b><span>卡牌总数 / CARDS</span></div>
      <div class="stat stat--red"><b>${s.byType.terminal}</b><span>终端卡 / TERMINAL</span></div>
      <div class="stat stat--line"><b>${s.links}</b><span>映射关系 / LINKS</span></div>
      <div class="stat stat--line"><b>${s.audio}</b><span>音频拓展 / AUDIO</span></div>
    </div>
  `;
}

function renderMeter() {
  const s = stats();
  if (!s.total) return '';
  const segments = TYPE_ORDER
    .filter((type) => s.byType[type] > 0)
    .map((type) => `<span class="meter-seg meter-seg--${type}" style="flex:${s.byType[type]}" title="${TYPE_META[type].label} ${s.byType[type]}"></span>`)
    .join('');
  const legend = TYPE_ORDER
    .filter((type) => s.byType[type] > 0)
    .map((type) => `<span class="meter-key"><i class="dot dot--${type}"></i>${TYPE_META[type].label} <b>${s.byType[type]}</b></span>`)
    .join('');
  return `<div class="type-meter"><div class="meter-bar">${segments}</div><div class="meter-legend">${legend}</div></div>`;
}

function renderFilters() {
  const counts = typeCounts();
  const items = [['all', '全部'], ...TYPE_ORDER.map((type) => [type, TYPE_META[type].label])];
  return items.map(([key, label]) => `
    <button class="filter ${filter === key ? 'is-active' : ''}" data-filter="${key}" type="button">
      ${label}<b>${counts[key]}</b>
    </button>
  `).join('');
}

function itemMarkup(card) {
  const type = typeOf(card);
  const inc = incoming(card.id).length;
  const audio = audioExts(card).length;
  const relation = `<span>${inc} 映入</span><i>·</i><span>${card.links.length} 映出</span>${audio ? `<i>·</i><span class="has-audio">${icon('music')}${audio}</span>` : ''}`;
  return `
    <article class="lib-item" data-id="${esc(card.id)}">
      <span class="lib-check" aria-hidden="true"></span>
      <div class="lib-card-wrap" data-open="${esc(card.id)}"></div>
      <div class="lib-meta">
        <span class="lib-type lib-type--${type}">${TYPE_META[type].label}</span>
        <span class="lib-relations">${relation}</span>
      </div>
      <div class="lib-actions">
        ${type === 'terminal' ? `<button type="button" class="icon-action" data-action="export" title="导出终端卡包（音频压缩）">${icon('download')}</button><button type="button" class="icon-action" data-action="export-lossless" title="无损导出（保留原始音频）">${icon('wave')}</button>` : ''}
        <button type="button" class="icon-action" data-action="edit" title="编辑">${icon('edit')}</button>
        <button type="button" class="icon-action" data-action="duplicate" title="复制">${icon('copy')}</button>
        <button type="button" class="icon-action icon-action--danger" data-action="delete" title="删除">${icon('trash')}</button>
      </div>
    </article>
  `;
}

function renderGrid(grid) {
  const cards = state.cards.filter(matches);
  grid.innerHTML = '';
  if (!cards.length) {
    grid.innerHTML = emptyState({
      title: state.cards.length ? '没有匹配的卡牌' : '牌库还是空的',
      text: state.cards.length ? '换个筛选条件，或清空搜索关键词。' : '从一张空白卡开始：先做外形，再建立它与其它卡牌的映射。',
      action: state.cards.length
        ? '<button class="btn btn--ghost" data-clear-filter>清除筛选</button>'
        : '<button class="btn btn--primary" id="emptyNewCard">新建第一张卡牌</button>',
    });
    grid.querySelector('#emptyNewCard')?.addEventListener('click', newCard);
    grid.querySelector('[data-clear-filter]')?.addEventListener('click', () => {
      filter = 'all';
      query = '';
      renderLibrary(document.getElementById('view'));
    });
    return;
  }
  for (const card of cards) {
    const holder = document.createElement('div');
    holder.innerHTML = itemMarkup(card);
    const item = holder.firstElementChild;
    if (selected.has(card.id)) item.classList.add('is-selected');
    const wrap = item.querySelector('.lib-card-wrap');
    wrap.append(cardEl(card, { badge: false }));
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'button');
    wrap.setAttribute('aria-label', `编辑卡牌：${card.name}`);
    grid.append(item);
  }
}

function newCard() {
  const card = createCard({ name: '未命名卡牌' });
  location.hash = `#/editor/${card.id}`;
}

export function renderLibrary(view) {
  const s = stats();
  view.innerHTML = `
    <div class="page page--library">
      <header class="page-head">
        <div class="page-kicker"><span class="kicker-square"></span>CARD LIBRARY / 牌库</div>
        <div class="page-title-row">
          <div class="page-title-main">
            <h1>牌库<span class="title-sup">${s.total}</span></h1>
            <p class="page-lede">实体竞技歌牌的卡牌概念、外形、映射与拓展，都在这里管理。<br/>一张卡的价值，取决于它和哪些卡相连。</p>
          </div>
          <div class="page-actions">
            <button class="btn btn--ghost" id="importTerminal" type="button">${icon('download')}导入终端卡</button>
            <input type="file" id="importFile" accept=".karuta,.json,application/json" hidden />
            <button class="btn btn--ghost" id="batchImport" type="button">${icon('upload')}批量导入</button>
            <button class="btn btn--ghost" id="multiSelect" type="button">${icon('grid')}多选</button>
            <button class="btn btn--primary" id="newCard" type="button">${icon('plus')}新建卡牌</button>
            <a class="btn btn--ghost" href="#/reader">${icon('scan')}去读卡</a>
          </div>
        </div>
        ${renderStats()}
        ${renderMeter()}
      </header>

      <section class="quickstart">
        <div class="quickstart-step">
          <b>01</b>
          <div><strong>建卡</strong><span>导入卡图、自动压缩、裁剪构图，挂载读咏音频。</span></div>
        </div>
        <span class="quickstart-arrow">→</span>
        <div class="quickstart-step">
          <b>02</b>
          <div><strong>连映射</strong><span>发动「映出」，把读咏卡指向它要对应的牌。</span></div>
        </div>
        <span class="quickstart-arrow">→</span>
        <div class="quickstart-step">
          <b>03</b>
          <div><strong>开一局</strong><span>读取终端卡，桌面按预设点位实体化，开始计分。</span></div>
        </div>
        <a class="quickstart-link" href="#/config">去配置对局 ${icon('arrowRight')}</a>
      </section>

      <div class="library-toolbar">
        <div class="filters" id="filters">${renderFilters()}</div>
        <label class="search">
          ${icon('zoom')}
          <input type="search" id="search" placeholder="搜索名称 / 假名 / 备注" value="${esc(query)}" autocomplete="off" />
        </label>
      </div>

      <div class="select-bar" id="selectBar" hidden>
        <span class="select-count" id="selectCount">已选 0 张</span>
        <button class="btn btn--small btn--ghost" type="button" data-sel="all">全选</button>
        <button class="btn btn--small btn--ghost" type="button" data-sel="none">清空</button>
        <span class="select-spacer"></span>
        <button class="btn btn--small btn--primary" id="exportImages" type="button">${icon('image')}导出卡图</button>
        <button class="btn btn--small btn--ghost" type="button" data-sel="exit">退出多选</button>
      </div>

      <div class="card-grid" id="cardGrid"></div>
      <p class="grid-foot">共 ${state.cards.length} 张卡牌 · 点击卡牌进入编辑器</p>
    </div>
  `;

  const grid = view.querySelector('#cardGrid');
  renderGrid(grid);

  /* ---------------- 多选导出卡图 ---------------- */

  const selectBar = view.querySelector('#selectBar');
  const multiBtn = view.querySelector('#multiSelect');

  function syncSelectUI() {
    selectBar.hidden = !selecting;
    grid.classList.toggle('is-selecting', selecting);
    view.querySelector('#selectCount').textContent = `已选 ${selected.size} 张`;
    multiBtn.innerHTML = selecting ? `${icon('close')}退出多选` : `${icon('grid')}多选`;
    multiBtn.classList.toggle('btn--primary', selecting);
    multiBtn.classList.toggle('btn--ghost', !selecting);
    const exportBtn = view.querySelector('#exportImages');
    if (exportBtn) exportBtn.disabled = selected.size === 0;
  }

  function toggleSelected(id, item) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    if (item) item.classList.toggle('is-selected', selected.has(id));
    syncSelectUI();
  }

  async function exportSelected() {
    const cards = state.cards.filter((card) => selected.has(card.id));
    if (!cards.length) return;
    const node = h(`
      <div class="image-progress">
        <p class="image-progress-text">准备中…</p>
        <div class="bundle-bar"><i></i></div>
      </div>
    `);
    const text = node.querySelector('.image-progress-text');
    const fill = node.querySelector('.bundle-bar i');
    const modal = openModal({
      title: '导出卡图',
      subtitle: 'CARD IMAGE / EXPORT',
      content: node,
      size: 's',
      dismissible: false,
    });
    try {
      const result = await exportCardImages(cards, {
        onProgress: ({ current, total, name }) => {
          fill.style.width = `${total ? Math.round((current / total) * 100) : 0}%`;
          text.textContent = `${current} / ${total} · ${name}`;
        },
      });
      modal.close();
      toast(`已导出 ${result.count} 张卡图 · ${formatBytes(result.bytes)}`, { kind: 'success', ms: 5200 });
    } catch (err) {
      modal.close();
      toast(err.message || '导出失败', { kind: 'error', title: '导出失败', ms: 6000 });
    }
  }

  multiBtn.addEventListener('click', () => {
    selecting = !selecting;
    if (!selecting) selected.clear();
    renderGrid(grid);
    syncSelectUI();
  });

  selectBar.addEventListener('click', (event) => {
    const action = event.target.closest('[data-sel]')?.dataset.sel;
    if (action === 'all') {
      state.cards.filter(matches).forEach((card) => selected.add(card.id));
    } else if (action === 'none') {
      selected.clear();
    } else if (action === 'exit') {
      selecting = false;
      selected.clear();
    } else if (event.target.closest('#exportImages')) {
      exportSelected();
      return;
    } else {
      return;
    }
    renderGrid(grid);
    syncSelectUI();
  });

  syncSelectUI();

  view.querySelector('#newCard').addEventListener('click', newCard);

  view.querySelector('#batchImport').addEventListener('click', () => {
    batchImportWithUI({ onImported: () => renderLibrary(view) });
  });

  const importInput = view.querySelector('#importFile');
  view.querySelector('#importTerminal').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    importTerminalWithUI(file, {
      onImported: () => renderLibrary(view),
    });
  });

  view.querySelector('#filters').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-filter]');
    if (!btn) return;
    filter = btn.dataset.filter;
    view.querySelectorAll('.filter').forEach((node) => node.classList.toggle('is-active', node === btn));
    renderGrid(grid);
  });

  const search = view.querySelector('#search');
  search.addEventListener('input', () => {
    query = search.value;
    renderGrid(grid);
  });

  grid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const wrap = event.target.closest('.lib-card-wrap');
    if (!wrap) return;
    event.preventDefault();
    const item = wrap.closest('.lib-item');
    const id = item?.dataset.id;
    if (!id) return;
    if (selecting) {
      toggleSelected(id, item);
      return;
    }
    location.hash = `#/editor/${id}`;
  });

  grid.addEventListener('click', async (event) => {
    const item = event.target.closest('.lib-item');
    if (!item) return;
    const id = item.dataset.id;
    if (selecting) {
      event.preventDefault();
      toggleSelected(id, item);
      return;
    }
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'export') {
      event.stopPropagation();
      exportTerminalWithUI(id);
      return;
    }
    if (action === 'export-lossless') {
      event.stopPropagation();
      exportTerminalWithUI(id, { compress: false });
      return;
    }
    if (action === 'edit' || (!action && event.target.closest('.lib-card-wrap'))) {
      location.hash = `#/editor/${id}`;
      return;
    }
    if (action === 'duplicate') {
      const copy = duplicateCard(id);
      if (copy) {
        toast(`已复制「${copy.name}」`, { kind: 'success' });
        renderLibrary(view);
      }
      return;
    }
    if (action === 'delete') {
      const card = state.cards.find((c) => c.id === id);
      if (!card) return;
      const inc = incoming(id).length;
      const out = card.links.length;
      const ok = await confirmDialog({
        title: '删除这张卡牌？',
        message: `「${card.name}」将被永久删除；${inc} 条映入与 ${out} 条映出关系会同时移除。此操作不可撤销。`,
        confirmLabel: '删除卡牌',
        danger: true,
      });
      if (!ok) return;
      deleteCard(id);
      toast(`已删除「${card.name}」`, { kind: 'success' });
      renderLibrary(view);
    }
  });
}

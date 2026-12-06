import {
  state, getCard, incoming, outgoing, typeOf, TYPE_META,
  audioExts, hintAudios, touchCard, addLink, removeLink, deleteCard,
  duplicateCard, flushSave, subscribe, allowedTargetTypes, mappingRuleLabel,
} from './store.js';
import { api } from './api.js';
import { cardEl } from './card.js';
import {
  esc, toast, confirmDialog, openModal, emptyState, icon,
  formatDuration, formatBytes, formatClock, clamp,
} from './ui.js';
import { sfx } from './sound.js';
import { exportTerminalWithUI } from './bundle-ui.js';

let unsubSave = null;
let previewAudio = null;
let previewAudioUrl = null;
let cleanupFns = [];

export function cleanupEditor() {
  if (unsubSave) {
    unsubSave();
    unsubSave = null;
  }
  stopPreviewAudio();
  for (const fn of cleanupFns) {
    try { fn(); } catch { /* noop */ }
  }
  cleanupFns = [];
  flushSave();
}

/* ------------------------------------------------------------------ */
/* 图片处理                                                            */
/* ------------------------------------------------------------------ */

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法读取这张图片'));
    img.src = url;
  });
}

async function normalizeImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
  if (file.size > 24 * 1024 * 1024) throw new Error('图片过大（上限 24 MB）');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const targetW = 800;
    const targetH = 1000;
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#efe6d5';
    ctx.fillRect(0, 0, targetW, targetH);
    const scale = Math.max(targetW / img.naturalWidth, targetH / img.naturalHeight);
    const srcW = targetW / scale;
    const srcH = targetH / scale;
    const sx = (img.naturalWidth - srcW) / 2;
    const sy = (img.naturalHeight - srcH) / 2;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, srcW, srcH, 0, 0, targetW, targetH);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error('图片压缩失败');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function probeAudio(url) {
  return new Promise((resolve) => {
    const audio = new Audio();
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      audio.src = '';
      resolve(value);
    };
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => {
      finish(Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0);
    });
    audio.addEventListener('error', () => finish(0));
    audio.src = url;
    setTimeout(() => finish(0), 5000);
  });
}

function stopPreviewAudio() {
  if (previewAudio) {
    previewAudio.pause();
    previewAudio.removeAttribute('src');
    previewAudio.load();
    previewAudio = null;
  }
  previewAudioUrl = null;
}

/* ------------------------------------------------------------------ */
/* 主渲染                                                              */
/* ------------------------------------------------------------------ */

export function renderEditor(view, cardId) {
  cleanupEditor();
  let cropAbort = null;
  const card = getCard(cardId);
  if (!card) {
    view.innerHTML = emptyState({
      title: '找不到这张卡牌',
      text: '它可能已经被删除。回到牌库重新选择一张吧。',
      action: '<a class="btn btn--primary" href="#/library">返回牌库</a>',
    });
    return;
  }

  const type = typeOf(card);
  const meta = TYPE_META[type];

  view.innerHTML = `
    <div class="page page--editor">
      <div class="editor-top">
        <a class="back-link" href="#/library">${icon('arrowLeft')}牌库</a>
        <span class="crumb">卡牌编辑器 <i>/</i> <em>${esc(card.id.slice(-6))}</em></span>
        <span class="save-state" id="saveState"></span>
        <span class="top-spacer"></span>
        <button class="btn btn--small btn--ghost is-hidden" id="exportCard" type="button">${icon('download')}导出卡包</button>
        <button class="btn btn--small btn--ghost" id="duplicateCard" type="button">${icon('copy')}复制</button>
        <button class="btn btn--small btn--ghost btn--danger-ghost" id="deleteCard" type="button">${icon('trash')}删除</button>
      </div>

      <div class="editor-grid">
        <aside class="editor-aside">
          <div class="preview-panel">
            <div class="panel-label">牌面预览 <span>CARD PREVIEW</span></div>
            <div class="preview-card" id="previewCard"></div>
            <div class="preview-foot" id="previewFoot"></div>
          </div>
          <div class="side-stats" id="sideStats"></div>
          <div class="side-note">
            <span class="side-note-mark">!</span>
            <p>卡牌类型由映射关系自动判定；需要时可在右侧手动指定。<br/>未实体化的卡牌可以先不填坐标。</p>
          </div>
        </aside>

        <div class="editor-main">
          <header class="editor-title">
            <div class="editor-title-top">
              <span class="field-kicker">卡牌名称 / NAME</span>
              <span id="typeBadge"></span>
            </div>
            <input id="nameInput" class="title-input" type="text" maxlength="40"
                   value="${esc(card.name)}" placeholder="给这张卡起一个名字" aria-label="卡牌名称" />
            <div class="title-hint" id="derivedHint"></div>
          </header>

          <section class="panel" id="panel-basic">
            <header class="panel-head"><h2>基本信息</h2><span class="panel-no">01</span></header>
            <div class="panel-body">
              <div class="field-grid">
                <label class="field"><span>假名 / 读音</span>
                  <input type="text" id="kanaInput" maxlength="40" value="${esc(card.kana)}" placeholder="例：はな" />
                </label>
                <label class="field"><span>卡牌类型</span>
                  <select id="typeSelect">
                    <option value="">自动判定（${meta.label}）</option>
                    ${Object.entries(TYPE_META).map(([key, m]) => `<option value="${key}" ${card.typeOverride === key ? 'selected' : ''}>${m.label}（手动）</option>`).join('')}
                  </select>
                </label>
              </div>
              <div class="field-grid field-grid--coords">
                <label class="field"><span>坐标 X <i>可选</i></span>
                  <input type="number" id="coordX" step="1" value="${card.coordinate ? card.coordinate.x : ''}" placeholder="—" />
                </label>
                <label class="field"><span>坐标 Y <i>可选</i></span>
                  <input type="number" id="coordY" step="1" value="${card.coordinate ? card.coordinate.y : ''}" placeholder="—" />
                </label>
                <p class="field-note">实体化卡牌时必须拥有坐标；未实体化时可以留空。桌面会按初始牌堆数量自动分配预设点位。</p>
              </div>
              <label class="field"><span>备注 / 设定</span>
                <textarea id="noteInput" rows="3" maxlength="400" placeholder="这张卡在牌组里承担什么作用？">${esc(card.note)}</textarea>
              </label>
            </div>
          </section>

          <section class="panel" id="panel-art">
            <header class="panel-head"><h2>外形</h2><span class="panel-no">02</span></header>
            <div class="panel-body">
              <div class="art-editor">
                <div class="crop-column">
                  <div class="crop-stage" id="cropStage" tabindex="0" aria-label="牌面裁剪区"></div>
                  <div class="crop-actions">
                    <button class="btn btn--small btn--primary" id="uploadImageBtn" type="button">${icon('plus')}${card.appearance.image ? '更换图片' : '导入图片'}</button>
                    <button class="btn btn--small btn--ghost" id="removeImageBtn" type="button" ${card.appearance.image ? '' : 'disabled'}>移除</button>
                    <input type="file" id="imageFile" accept="image/*" hidden />
                  </div>
                  <p class="field-note">拖动画布调整构图，滚轮或滑杆缩放。导入时自动压缩并裁切为 800×1000（4:5），与所有卡牌同一级别。</p>
                </div>
                <div class="art-controls">
                  <label class="field"><span>缩放 <b id="zoomValue">100%</b></span>
                    <input type="range" id="zoomRange" min="100" max="250" step="1" value="${Math.round(card.appearance.crop.scale * 100)}" ${card.appearance.image ? '' : 'disabled'} />
                  </label>
                  <button class="btn btn--small btn--ghost" id="resetCropBtn" type="button" ${card.appearance.image ? '' : 'disabled'}>${icon('refresh')}复位构图</button>

                  <div class="field"><span>边框</span>
                    <div class="border-tiles" id="borderTiles">
                      ${[
                        ['shu', '朱印', '朱红粗框'],
                        ['sumi', '墨线', '双线细框'],
                        ['kiri', '切角', '斜切留白'],
                        ['none', '无', '仅牌面'],
                      ].map(([key, label, desc]) => `
                        <button type="button" class="border-tile ${card.appearance.border === key ? 'is-active' : ''}" data-border="${key}">
                          <span class="border-sample border-sample--${key}"><i></i></span>
                          <b>${label}</b><small>${desc}</small>
                        </button>
                      `).join('')}
                    </div>
                  </div>

                  <label class="switch">
                    <input type="checkbox" id="showNameToggle" ${card.appearance.showName ? 'checked' : ''} />
                    <span class="switch-track" aria-hidden="true"><i></i></span>
                    <span>展示卡牌名字</span>
                  </label>
                </div>
              </div>
            </div>
          </section>

          <section class="panel" id="panel-links">
            <header class="panel-head"><h2>映射关系</h2><span class="panel-no">03</span></header>
            <div class="panel-body" id="linksBody"></div>
          </section>

          <section class="panel" id="panel-ext">
            <header class="panel-head"><h2>拓展</h2><span class="panel-no">04</span></header>
            <div class="panel-body" id="extBody"></div>
          </section>
        </div>
      </div>
    </div>
  `;

  const nameInput = view.querySelector('#nameInput');

  function refreshPreview() {
    const currentType = typeOf(card);
    const holder = view.querySelector('#previewCard');
    holder.innerHTML = '';
    holder.append(cardEl(card, { badge: true, lazy: false, coordinate: true }));
    const currentMeta = TYPE_META[currentType];
    view.querySelector('#previewFoot').innerHTML = `
      <span>${currentMeta.label}</span><i>·</i>
      <span>${card.appearance.showName ? '展示名字' : '隐藏名字'}</span><i>·</i>
      <span>${borderLabel(card.appearance.border)}</span>
    `;
    const badge = view.querySelector('#typeBadge');
    const override = card.typeOverride ? ' · 手动' : '';
    badge.innerHTML = `<span class="type-pill type-pill--${currentMeta.tone}">${currentMeta.label}${override}</span>`;
    badge.className = 'type-pill-wrap';
    const exportBtn = view.querySelector('#exportCard');
    if (exportBtn) exportBtn.classList.toggle('is-hidden', currentType !== 'terminal');
    const autoOption = view.querySelector('#typeSelect option[value=""]');
    if (autoOption) autoOption.textContent = `自动判定（${currentMeta.label}）`;
    view.querySelector('#derivedHint').innerHTML = card.typeOverride
      ? `手动指定为「${currentMeta.label}」；按映射自动判定为「${TYPE_META[deriveLabel(card)].label}」`
      : `按映射自动判定：<b>${currentMeta.label}</b> · ${currentMeta.rule} · 映入 ${incoming(card.id).length} / 映出 ${card.links.length}`;
    renderSideStats();
    renderLinks();
    renderExt();
  }

  function deriveLabel(c) {
    const out = c.links.length;
    const inc = incoming(c.id).length;
    if (out === 0 && inc === 0) return 'blank';
    if (out > 0 && inc === 0) return 'audio';
    if (out > 0 && inc > 0) return 'character';
    return 'terminal';
  }

  function renderSideStats() {
    const inc = incoming(card.id).length;
    const audios = audioExts(card).length;
    const hints = hintAudios(card).length;
    const isTerminal = typeOf(card) === 'terminal';
    view.querySelector('#sideStats').innerHTML = `
      <div class="side-stat"><b>${inc}</b><span>映入 / IN</span></div>
      <div class="side-stat"><b>${card.links.length}</b><span>映出 / OUT</span></div>
      <div class="side-stat"><b>${audios}</b><span>音频 / AUDIO</span></div>
      ${isTerminal ? `<p class="side-callout">这张终端卡可实体化 <b>${inc}</b> 张一级映入卡牌。</p>` : ''}
      ${typeOf(card) !== 'terminal' && hints ? `<p class="side-callout">作为答案时，有 <b>${hints}</b> 段可播放的映入读咏。</p>` : ''}
    `;
  }

  /* ---------------- 基础信息 ---------------- */

  nameInput.addEventListener('input', () => {
    card.name = nameInput.value.trim() || '未命名卡牌';
    touchCard(card, { silent: true });
    const nameNode = view.querySelector('#previewCard .kcard-name b');
    if (nameNode) nameNode.textContent = card.name;
  });
  nameInput.addEventListener('blur', () => {
    if (!nameInput.value.trim()) nameInput.value = card.name;
  });

  view.querySelector('#kanaInput').addEventListener('input', (event) => {
    card.kana = event.target.value;
    touchCard(card, { silent: true });
    const kanaNode = view.querySelector('#previewCard .kcard-name small');
    if (kanaNode) kanaNode.textContent = card.kana;
    else if (card.kana) {
      const nameNode = view.querySelector('#previewCard .kcard-name');
      if (nameNode) nameNode.insertAdjacentHTML('beforeend', `<small>${esc(card.kana)}</small>`);
    }
  });

  view.querySelector('#typeSelect').addEventListener('change', (event) => {
    card.typeOverride = event.target.value || null;
    touchCard(card);
    refreshPreview();
  });

  function readCoord() {
    const x = view.querySelector('#coordX').value.trim();
    const y = view.querySelector('#coordY').value.trim();
    if (x === '' || y === '') {
      card.coordinate = null;
    } else {
      card.coordinate = { x: Number(x), y: Number(y) };
    }
    touchCard(card, { silent: true });
    refreshPreview();
  }
  view.querySelector('#coordX').addEventListener('change', readCoord);
  view.querySelector('#coordY').addEventListener('change', readCoord);

  view.querySelector('#noteInput').addEventListener('input', (event) => {
    card.note = event.target.value;
    touchCard(card, { silent: true });
  });

  /* ---------------- 外形 ---------------- */

  function borderLabel(key) {
    return ({ shu: '朱印边框', sumi: '墨线边框', kiri: '切角边框', none: '无边框' }[key] || '朱印边框');
  }

  function applyImageCrop() {
    const crop = card.appearance.crop;
    const img = view.querySelector('#cropStage img');
    if (img) {
      img.style.setProperty('--crop-s', crop.scale);
      img.style.setProperty('--crop-x', `${crop.x}%`);
      img.style.setProperty('--crop-y', `${crop.y}%`);
    }
    const previewImg = view.querySelector('#previewCard .kcard-art img');
    if (previewImg) {
      previewImg.style.setProperty('--crop-s', crop.scale);
      previewImg.style.setProperty('--crop-x', `${crop.x}%`);
      previewImg.style.setProperty('--crop-y', `${crop.y}%`);
    }
    const zoom = view.querySelector('#zoomRange');
    if (zoom) zoom.value = String(Math.round(crop.scale * 100));
    const zoomValue = view.querySelector('#zoomValue');
    if (zoomValue) zoomValue.textContent = `${Math.round(crop.scale * 100)}%`;
    view.querySelector('#resetCropBtn').disabled = !card.appearance.image;
  }

  function renderCropStage() {
    const stage = view.querySelector('#cropStage');
    stage.innerHTML = '';
    stage.onclick = null;
    stage.onkeydown = null;
    cropAbort?.abort();
    cropAbort = new AbortController();
    if (!card.appearance.image) {
      stage.classList.add('is-empty');
      stage.innerHTML = `
        <div class="crop-empty">
          <div class="crop-empty-icon">${icon('card')}</div>
          <b>导入一张卡图</b>
          <span>PNG / JPG / WebP · 自动压缩</span>
        </div>
      `;
      const openPicker = () => view.querySelector('#imageFile').click();
      stage.addEventListener('click', openPicker, { signal: cropAbort.signal });
      stage.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openPicker();
        }
      }, { signal: cropAbort.signal });
      return;
    }
    stage.classList.remove('is-empty');
    const img = document.createElement('img');
    img.src = card.appearance.image;
    img.alt = '卡图裁剪预览';
    img.draggable = false;
    stage.append(img);
    const grid = document.createElement('div');
    grid.className = 'crop-grid';
    grid.innerHTML = '<i></i><i></i><i></i><i></i>';
    stage.append(grid);
    const hint = document.createElement('span');
    hint.className = 'crop-hint';
    hint.textContent = '拖动构图 · 滚轮缩放';
    stage.append(hint);
    attachCropInteractions(stage, cropAbort.signal);
    applyImageCrop();
  }

  function attachCropInteractions(stage, signal) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;

    const onPointerDown = (event) => {
      if (event.button !== 0) return;
      dragging = true;
      startX = event.clientX;
      startY = event.clientY;
      originX = card.appearance.crop.x;
      originY = card.appearance.crop.y;
      stage.setPointerCapture(event.pointerId);
      stage.classList.add('is-dragging');
      event.preventDefault();
    };
    const onPointerMove = (event) => {
      if (!dragging) return;
      const rect = stage.getBoundingClientRect();
      const dx = ((event.clientX - startX) / rect.width) * 100;
      const dy = ((event.clientY - startY) / rect.height) * 100;
      const limit = (card.appearance.crop.scale - 1) * 50;
      card.appearance.crop.x = clamp(originX + dx, -limit, limit);
      card.appearance.crop.y = clamp(originY + dy, -limit, limit);
      applyImageCrop();
      touchCard(card, { silent: true });
    };
    const onPointerUp = (event) => {
      if (!dragging) return;
      dragging = false;
      stage.classList.remove('is-dragging');
      try { stage.releasePointerCapture(event.pointerId); } catch { /* noop */ }
    };
    const onWheel = (event) => {
      event.preventDefault();
      const crop = card.appearance.crop;
      const next = clamp(crop.scale + (event.deltaY < 0 ? 0.06 : -0.06), 1, 2.5);
      if (next === crop.scale) return;
      crop.scale = next;
      const limit = (next - 1) * 50;
      crop.x = clamp(crop.x, -limit, limit);
      crop.y = clamp(crop.y, -limit, limit);
      applyImageCrop();
      touchCard(card, { silent: true });
    };
    stage.addEventListener('pointerdown', onPointerDown, { signal });
    stage.addEventListener('pointermove', onPointerMove, { signal });
    stage.addEventListener('pointerup', onPointerUp, { signal });
    stage.addEventListener('pointercancel', onPointerUp, { signal });
    stage.addEventListener('wheel', onWheel, { passive: false, signal });
  }

  async function handleImageFile(file) {
    if (!file) return;
    const stage = view.querySelector('#cropStage');
    stage.classList.add('is-busy');
    try {
      const blob = await normalizeImage(file);
      const base = (file.name || 'card').replace(/\.[^.]+$/, '');
      const uploaded = await api.upload(blob, `${base}.jpg`);
      if (!stage.isConnected) return;
      card.appearance.image = uploaded.url;
      card.appearance.crop = { scale: 1, x: 0, y: 0 };
      touchCard(card, { silent: true });
      await flushSave();
      renderCropStage();
      refreshPreview();
      view.querySelector('#removeImageBtn').disabled = false;
      view.querySelector('#imageFile').value = '';
      sfx.click();
      toast('卡图已导入并压缩到 800×1000', { kind: 'success' });
    } catch (err) {
      toast(err.message, { kind: 'error', title: '导入失败' });
    } finally {
      stage.classList.remove('is-busy');
    }
  }

  view.querySelector('#uploadImageBtn').addEventListener('click', () => view.querySelector('#imageFile').click());
  view.querySelector('#imageFile').addEventListener('change', (event) => {
    handleImageFile(event.target.files?.[0]);
  });

  view.querySelector('#removeImageBtn').addEventListener('click', async () => {
    if (!card.appearance.image) return;
    const ok = await confirmDialog({
      title: '移除卡图？',
      message: '将回到该类型的默认牌面，边框和名字仍会保留。',
      confirmLabel: '移除图片',
      danger: true,
    });
    if (!ok) return;
    card.appearance.image = null;
    card.appearance.crop = { scale: 1, x: 0, y: 0 };
    touchCard(card);
    renderCropStage();
    refreshPreview();
    view.querySelector('#removeImageBtn').disabled = true;
    view.querySelector('#zoomRange').disabled = true;
    view.querySelector('#resetCropBtn').disabled = true;
  });

  view.querySelector('#zoomRange').addEventListener('input', (event) => {
    if (!card.appearance.image) return;
    const scale = clamp(Number(event.target.value) / 100, 1, 2.5);
    card.appearance.crop.scale = scale;
    const limit = (scale - 1) * 50;
    card.appearance.crop.x = clamp(card.appearance.crop.x, -limit, limit);
    card.appearance.crop.y = clamp(card.appearance.crop.y, -limit, limit);
    applyImageCrop();
    touchCard(card, { silent: true });
  });

  view.querySelector('#resetCropBtn').addEventListener('click', () => {
    card.appearance.crop = { scale: 1, x: 0, y: 0 };
    applyImageCrop();
    touchCard(card, { silent: true });
  });

  view.querySelector('#borderTiles').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-border]');
    if (!btn) return;
    card.appearance.border = btn.dataset.border;
    view.querySelectorAll('.border-tile').forEach((node) => node.classList.toggle('is-active', node === btn));
    const preview = view.querySelector('#previewCard .kcard');
    if (preview) {
      preview.classList.remove('border-shu', 'border-sumi', 'border-kiri', 'border-none');
      preview.classList.add(`border-${btn.dataset.border}`);
    }
    view.querySelector('#previewFoot').innerHTML = `
      <span>${TYPE_META[typeOf(card)].label}</span><i>·</i>
      <span>${card.appearance.showName ? '展示名字' : '隐藏名字'}</span><i>·</i>
      <span>${borderLabel(card.appearance.border)}</span>
    `;
    touchCard(card, { silent: true });
  });

  view.querySelector('#showNameToggle').addEventListener('change', (event) => {
    card.appearance.showName = event.target.checked;
    const preview = view.querySelector('#previewCard .kcard');
    if (preview) preview.classList.toggle('kcard--noname', !card.appearance.showName);
    view.querySelector('#previewFoot').innerHTML = `
      <span>${TYPE_META[typeOf(card)].label}</span><i>·</i>
      <span>${card.appearance.showName ? '展示名字' : '隐藏名字'}</span><i>·</i>
      <span>${borderLabel(card.appearance.border)}</span>
    `;
    touchCard(card, { silent: true });
  });

  // 拖放导入
  const stage = view.querySelector('#cropStage');
  stage.addEventListener('dragover', (event) => {
    event.preventDefault();
    stage.classList.add('is-drop');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('is-drop'));
  stage.addEventListener('drop', (event) => {
    event.preventDefault();
    stage.classList.remove('is-drop');
    const file = event.dataTransfer?.files?.[0];
    if (file) handleImageFile(file);
  });

  /* ---------------- 映射关系 ---------------- */

  function renderLinks() {
    const body = view.querySelector('#linksBody');
    if (!body) return;
    const outs = outgoing(card);
    const ins = incoming(card.id);
    const statsLine = `<div class="link-summary">
      <span><b>${ins.length}</b> 映入</span>
      <span class="link-arrow-inline">→ 本卡 →</span>
      <span><b>${card.links.length}</b> 映出</span>
    </div>`;

    const outRows = outs.length
      ? outs.map((target) => `
        <div class="link-row" data-target="${esc(target.id)}">
          <span class="link-thumb" data-thumb="${esc(target.id)}"></span>
          <div class="link-copy">
            <b>${esc(target.name)}</b>
            <small>${TYPE_META[typeOf(target)].label} · 对象卡牌</small>
          </div>
          <span class="link-direction">本卡 映出 →</span>
          <button class="icon-action icon-action--danger" type="button" data-unlink="${esc(target.id)}" title="解除映出">${icon('close')}</button>
        </div>
      `).join('')
      : `<div class="link-empty">尚未设置映出对象。发动「映出」，把这张卡指向另一张卡。</div>`;

    const inRows = ins.length
      ? ins.map((source) => `
        <div class="link-row link-row--in" data-source="${esc(source.id)}">
          <span class="link-thumb" data-thumb="${esc(source.id)}"></span>
          <div class="link-copy">
            <b>${esc(source.name)}</b>
            <small>${TYPE_META[typeOf(source)].label} · 来源卡牌</small>
          </div>
          <span class="link-direction">→ 映入本卡</span>
          <button class="icon-action" type="button" data-goto="${esc(source.id)}" title="打开来源卡牌">${icon('arrowRight')}</button>
        </div>
      `).join('')
      : `<div class="link-empty">还没有卡牌映入本卡。作为答案时，将没有可播放的读咏。</div>`;

    body.innerHTML = `
      ${statsLine}
      <div class="mapping-rule">
        <b>映射规则</b>
        <span>${TYPE_META[typeOf(card)].label} → ${mappingRuleLabel(card)}</span>
        <small>发动映出时默认只显示符合规则的卡牌；ALL 可查看并选择全部。</small>
      </div>
      <div class="link-columns">
        <div class="link-column">
          <h3 class="subhead">本卡的映出 <span>${outs.length}</span></h3>
          <p class="subnote">A 映出到 B，即 A → B；B 的映入为 A。</p>
          <div class="link-list" id="outList">${outRows}</div>
          <button class="btn btn--primary btn--small" id="fireLink" type="button">${icon('spark')}发动「映出」</button>
        </div>
        <div class="link-column">
          <h3 class="subhead">本卡的映入 <span>${ins.length}</span></h3>
          <p class="subnote">由其它卡牌的映出关系自动生成，只读。</p>
          <div class="link-list" id="inList">${inRows}</div>
        </div>
      </div>
      <div class="link-explain">
        <div><b>解释 ①</b><span>某种程度上可以理解为游戏王的「字段」。</span></div>
        <div><b>解释 ②</b><span>类似输入 / 输出，或链接、指针：是有方向的关系。</span></div>
      </div>
    `;

    for (const node of body.querySelectorAll('[data-thumb]')) {
      const target = getCard(node.dataset.thumb);
      if (target) node.append(cardEl(target, { lazy: false, className: 'kcard--thumb' }));
    }

    body.querySelector('#fireLink').addEventListener('click', openLinkPicker);

    body.querySelector('#outList').addEventListener('click', async (event) => {
      const targetId = event.target.closest('[data-unlink]')?.dataset.unlink;
      if (targetId) {
        const target = getCard(targetId);
        removeLink(card.id, targetId);
        refreshPreview();
        toast(`已解除「${card.name}」→「${target?.name || targetId}」`, { kind: 'success' });
        return;
      }
      const row = event.target.closest('[data-target]');
      if (row && !event.target.closest('button')) location.hash = `#/editor/${row.dataset.target}`;
    });

    body.querySelector('#inList').addEventListener('click', (event) => {
      const sourceId = event.target.closest('[data-goto]')?.dataset.goto
        || event.target.closest('[data-source]')?.dataset.source;
      if (sourceId) location.hash = `#/editor/${sourceId}`;
    });
  }

  function openLinkPicker() {
    const sourceType = typeOf(card);
    const allowed = allowedTargetTypes(card);
    const ruleLabel = mappingRuleLabel(card);
    let showAll = false;

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.id = 'pickerAll';
    allBtn.className = 'all-toggle';
    allBtn.textContent = 'ALL';
    allBtn.title = '显示所有卡牌（忽略默认映射限制）';
    allBtn.setAttribute('aria-pressed', 'false');

    const wrap = document.createElement('div');
    wrap.className = 'picker';
    wrap.innerHTML = `
      <div class="picker-head">
        <div class="picker-copy">
          <p>从牌库中选择一张卡，建立 <b>「${esc(card.name)}」 → 对象</b> 的映出关系。</p>
          <p class="picker-rule" id="pickerRule"></p>
        </div>
        <label class="search search--s">${icon('zoom')}<input type="search" id="pickerSearch" placeholder="搜索卡牌" autocomplete="off" /></label>
      </div>
      <div class="picker-all-warning" id="pickerAllWarning" hidden>
        ${icon('alert')}<span>ALL 模式：已忽略默认映射规则，可以选择任意类型的卡牌。</span>
      </div>
      <div class="picker-grid" id="pickerGrid"></div>
      <p class="picker-foot">已建立的映出会以红色标注；不能映出到自己。默认隐藏不符合规则的卡牌，右上角 ALL 可查看全部。</p>
    `;
    const modal = openModal({
      title: '发动「映出」',
      subtitle: `SOURCE / ${card.name}`,
      content: wrap,
      size: 'l',
      headerActions: allBtn,
    });
    const grid = wrap.querySelector('#pickerGrid');
    const search = wrap.querySelector('#pickerSearch');
    const ruleNode = wrap.querySelector('#pickerRule');
    const warning = wrap.querySelector('#pickerAllWarning');

    const paintRule = () => {
      if (showAll) {
        ruleNode.innerHTML = `<b>ALL</b> 模式：显示全部卡牌；可越过默认映射规则。`;
      } else {
        ruleNode.innerHTML = `当前规则：<b>${TYPE_META[sourceType].label} → ${ruleLabel}</b>；默认只显示符合规则的卡牌。`;
      }
      warning.hidden = !showAll;
      allBtn.classList.toggle('is-active', showAll);
      allBtn.setAttribute('aria-pressed', String(showAll));
    };

    const paint = (keyword = '') => {
      const q = keyword.trim().toLowerCase();
      const list = state.cards
        .filter((item) => item.id !== card.id)
        .map((item) => {
          const targetType = typeOf(item);
          return { item, targetType, restricted: !allowed.includes(targetType) };
        })
        .filter((entry) => showAll || !entry.restricted)
        .filter((entry) => !q
          || entry.item.name.toLowerCase().includes(q)
          || entry.item.kana.toLowerCase().includes(q))
        .sort((a, b) => Number(a.restricted) - Number(b.restricted));

      grid.innerHTML = '';
      if (!list.length) {
        grid.innerHTML = emptyState({
          title: q ? '没有匹配的卡牌' : '没有符合规则的对象',
          text: q
            ? '换个关键词，或清空搜索。'
            : '点击右上角 ALL 可以查看并选择全部卡牌。',
        });
        return;
      }
      for (const entry of list) {
        const { item, targetType, restricted } = entry;
        const linked = card.links.includes(item.id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `picker-item ${linked ? 'is-linked' : ''} ${restricted ? 'is-restricted' : ''}`;
        btn.dataset.id = item.id;
        btn.append(cardEl(item, { lazy: false, badge: true }));
        const label = document.createElement('span');
        label.className = 'picker-label';
        label.innerHTML = `<b>${esc(item.name)}</b><small>${TYPE_META[targetType].label}${restricted ? ' · 超出规则' : ''}${linked ? ' · 已映出' : ''}</small>`;
        btn.append(label);
        if (restricted) {
          const flag = document.createElement('span');
          flag.className = 'picker-restricted-flag';
          flag.textContent = 'ALL';
          btn.append(flag);
        }
        btn.addEventListener('click', () => {
          if (linked) {
            toast('这两张卡之间已经有映出关系了', { kind: 'warn' });
            return;
          }
          if (addLink(card.id, item.id)) {
            const bypassed = restricted;
            modal.close();
            refreshPreview();
            sfx.click();
            toast(
              bypassed
                ? `ALL 模式：已建立超出默认规则的映出「${card.name}」→「${item.name}」`
                : `已建立「${card.name}」映出 →「${item.name}」`,
              { kind: bypassed ? 'warn' : 'success' },
            );
          }
        });
        grid.append(btn);
      }
    };

    allBtn.addEventListener('click', () => {
      showAll = !showAll;
      paintRule();
      paint(search.value);
    });
    paintRule();
    paint();
    search.addEventListener('input', (event) => paint(event.target.value));
  }

  /* ---------------- 拓展 ---------------- */

  function renderExt() {
    const body = view.querySelector('#extBody');
    if (!body) return;
    const audios = audioExts(card);
    const rows = audios.length ? audios.map((ext) => `
      <div class="ext-row" data-ext="${esc(ext.id)}">
        <button class="ext-play" type="button" data-play="${esc(ext.id)}" aria-label="试听">${icon('play')}</button>
        <div class="ext-copy">
          <b>${esc(ext.name)}</b>
          <small>${ext.mime || 'audio'} · ${formatDuration(ext.durationMs)} · ${formatBytes(ext.size)}${ext.note ? ` · ${esc(ext.note)}` : ''}</small>
        </div>
        <div class="ext-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <button class="icon-action icon-action--danger" type="button" data-ext-del="${esc(ext.id)}" title="移除音频">${icon('trash')}</button>
      </div>
    `).join('') : `<div class="link-empty">还没有挂载音频。读咏卡通常在这里挂载一段音频文件。</div>`;

    body.innerHTML = `
      <div class="ext-head">
        <p>挂载音频、附件等拓展文件。读咏卡通常在这里挂载一段音频。</p>
        <button class="btn btn--small btn--primary" id="uploadAudioBtn" type="button">${icon('plus')}上传音频</button>
        <input type="file" id="audioFile" accept="audio/*" hidden />
      </div>
      <div class="ext-list" id="extList">${rows}</div>
      <div class="ext-hint">
        <span class="ext-hint-mark">${icon('music')}</span>
        <p>当这张卡作为某张答案卡的一级映入时，它的音频会被随机选中播放。<br/>支持 MP3 / WAV / M4A / OGG，单个文件上限 32 MB。</p>
      </div>
    `;

    body.querySelector('#uploadAudioBtn').addEventListener('click', () => body.querySelector('#audioFile').click());
    body.querySelector('#audioFile').addEventListener('change', (event) => handleAudioFile(event.target.files?.[0]));

    body.querySelector('#extList').addEventListener('click', async (event) => {
      const playId = event.target.closest('[data-play]')?.dataset.play;
      if (playId) {
        const ext = card.ext.find((item) => item.id === playId);
        if (!ext) return;
        const row = event.target.closest('.ext-row');
        if (previewAudioUrl === ext.url && previewAudio && !previewAudio.paused) {
          stopPreviewAudio();
          row?.classList.remove('is-playing');
          return;
        }
        stopPreviewAudio();
        view.querySelectorAll('.ext-row.is-playing').forEach((node) => node.classList.remove('is-playing'));
        previewAudioUrl = ext.url;
        previewAudio = new Audio(ext.url);
        previewAudio.volume = 0.9;
        previewAudio.play().then(() => {
          row?.classList.add('is-playing');
          previewAudio.addEventListener('ended', () => {
            row?.classList.remove('is-playing');
            stopPreviewAudio();
          }, { once: true });
        }).catch(() => toast('浏览器阻止了音频播放，请再点一次', { kind: 'warn' }));
        return;
      }
      const delId = event.target.closest('[data-ext-del]')?.dataset.extDel;
      if (delId) {
        const ext = card.ext.find((item) => item.id === delId);
        if (!ext) return;
        const ok = await confirmDialog({
          title: '移除这段音频？',
          message: `「${ext.name}」将从卡牌上移除，媒体文件本身保留在本地媒体库中。`,
          confirmLabel: '移除',
          danger: true,
        });
        if (!ok) return;
        stopPreviewAudio();
        card.ext = card.ext.filter((item) => item.id !== delId);
        touchCard(card);
        refreshPreview();
        toast('音频已移除', { kind: 'success' });
      }
    });
  }

  async function handleAudioFile(file) {
    if (!file) return;
    if (!file.type.startsWith('audio/')) {
      toast('请选择音频文件', { kind: 'error' });
      return;
    }
    const body = view.querySelector('#extBody');
    const btn = body.querySelector('#uploadAudioBtn');
    btn.disabled = true;
    btn.innerHTML = `${icon('clock')}上传中…`;
    try {
      const uploaded = await api.upload(file, file.name);
      const durationMs = await probeAudio(uploaded.url);
      if (!body.isConnected) return;
      card.ext.push({
        id: `ext_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
        kind: 'audio',
        name: uploaded.name || file.name,
        url: uploaded.url,
        mime: uploaded.mime || file.type,
        size: uploaded.size || file.size,
        durationMs,
        startMs: 0,
        note: '',
      });
      touchCard(card);
      await flushSave();
      refreshPreview();
      view.querySelector('#audioFile').value = '';
      sfx.click();
      toast(`已挂载音频「${uploaded.name || file.name}」`, { kind: 'success' });
    } catch (err) {
      toast(err.message, { kind: 'error', title: '上传失败' });
    } finally {
      const currentBtn = view.querySelector('#uploadAudioBtn');
      if (currentBtn) {
        currentBtn.disabled = false;
        currentBtn.innerHTML = `${icon('plus')}上传音频`;
      }
    }
  }

  /* ---------------- 保存状态 ---------------- */

  function paintSaveState() {
    const node = view.querySelector('#saveState');
    if (!node) return;
    if (state.saving) {
      node.className = 'save-state is-saving';
      node.innerHTML = `<i></i>保存中…`;
    } else if (state.saveError) {
      node.className = 'save-state is-error';
      node.innerHTML = `<i></i>保存失败`;
      node.title = state.saveError;
    } else if (state.savedAt) {
      node.className = 'save-state is-saved';
      node.innerHTML = `<i></i>已保存 ${formatClock(state.savedAt)}`;
    } else {
      node.className = 'save-state';
      node.innerHTML = `<i></i>本地已就绪`;
    }
  }
  unsubSave = subscribe((reason) => {
    if (reason === 'save' || reason === 'load') paintSaveState();
  });
  paintSaveState();

  /* ---------------- 操作 ---------------- */

  view.querySelector('#duplicateCard').addEventListener('click', () => {
    const copy = duplicateCard(card.id);
    if (copy) {
      toast(`已复制为「${copy.name}」`, { kind: 'success' });
      location.hash = `#/editor/${copy.id}`;
    }
  });

  view.querySelector('#exportCard').addEventListener('click', () => {
    if (typeOf(card) !== 'terminal') {
      toast('只有终端卡可以导出为迁移卡包', { kind: 'warn' });
      return;
    }
    exportTerminalWithUI(card.id);
  });

  view.querySelector('#deleteCard').addEventListener('click', async () => {
    const inc = incoming(card.id).length;
    const ok = await confirmDialog({
      title: '删除这张卡牌？',
      message: `「${card.name}」将被永久删除，${inc} 条映入与 ${card.links.length} 条映出关系会一起移除。`,
      confirmLabel: '删除卡牌',
      danger: true,
    });
    if (!ok) return;
    deleteCard(card.id);
    toast('卡牌已删除', { kind: 'success' });
    location.hash = '#/library';
  });

  /* ---------------- 初始化 ---------------- */

  renderCropStage();
  refreshPreview();
  paintSaveState();
}

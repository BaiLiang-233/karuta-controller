/**
 * 批量导入卡牌。
 *
 * 入口在牌库工具栏：一次选择多个同类文件，或选择一个包含多个同类文件的文件夹。
 *   - 音频（.mp3 等）→ 每个文件建一张「音频卡」，仅挂载音频，类型固定为音频。
 *   - 图片（.jpg / .png 等）→ 每个文件建一张「人物卡」，仅附带卡图，类型固定为人物。
 *
 * 类型用 card.typeOverride 固定，导入后仍可在编辑器里把「手动」改回自动推导。
 */
import { createCard, flushSave } from './store.js';
import { api } from './api.js';
import { normalizeImage, probeAudio } from './media.js';
import {
  esc, h, icon, openModal, formatBytes,
} from './ui.js';
import { sfx } from './sound.js';

const MODES = {
  audio: {
    type: 'audio',
    typeLabel: '音频卡',
    title: '音频 → 音频卡',
    sub: '每个音频文件建一张音频卡，以文件名命名',
    icon: 'music',
    defaultPrefix: '音频卡',
    exts: ['mp3', 'wav', 'm4a', 'ogg', 'oga', 'flac', 'webm'],
    accept: '.mp3,.wav,.m4a,.ogg,.oga,.flac,.webm,audio/*',
    maxBytes: 32 * 1024 * 1024,
  },
  image: {
    type: 'character',
    typeLabel: '人物卡',
    title: '图片 → 人物卡',
    sub: '每个图片文件建一张人物卡，只附带卡图',
    icon: 'image',
    defaultPrefix: '人物卡',
    exts: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'],
    accept: '.png,.jpg,.jpeg,.webp,.gif,.svg,image/*',
    maxBytes: 24 * 1024 * 1024,
  },
};

function fileExt(name = '') {
  const matched = /\.([^.]+)$/.exec(String(name));
  return matched ? matched[1].toLowerCase() : '';
}

function displayName(file) {
  return file.webkitRelativePath || file.name || '未命名文件';
}

/** 音频卡直接用文件名当卡名：去掉扩展名，去掉首尾空白 */
function audioCardName(file) {
  const base = String(file.name || '').replace(/\.[^.]+$/, '').trim();
  return base || '未命名音频';
}

function ordinal(index) {
  return String(index + 1).padStart(2, '0');
}

export function batchImportWithUI({ onImported = null } = {}) {
  let mode = 'audio';
  let entries = [];
  let skipped = 0;
  let running = false;
  let aborted = false;

  const content = h(`
    <div class="batch">
      <div class="batch-modes" role="radiogroup" aria-label="批量导入类型">
        ${Object.entries(MODES).map(([key, spec]) => `
          <button type="button" class="batch-mode" data-mode="${key}" role="radio" aria-checked="false">
            <span class="batch-mode-icon">${icon(spec.icon)}</span>
            <span class="batch-mode-copy">
              <b>${esc(spec.title)}</b>
              <small>${esc(spec.sub)}</small>
            </span>
          </button>`).join('')}
      </div>

      <div class="batch-field-row">
        <label class="batch-field" id="batchPrefixField">
          <span>卡牌前缀</span>
          <input id="batchPrefix" type="text" maxlength="24" autocomplete="off" spellcheck="false" />
        </label>
        <p class="batch-preview" id="batchPreview"></p>
      </div>

      <div class="batch-picker">
        <button class="btn btn--ghost" id="batchPickFiles" type="button">${icon('upload')}选择文件</button>
        <button class="btn btn--ghost" id="batchPickDir" type="button">${icon('folder')}选择文件夹</button>
        <span class="batch-meta" id="batchMeta">尚未选择文件</span>
      </div>

      <input type="file" id="batchFiles" multiple hidden />
      <input type="file" id="batchDir" webkitdirectory directory multiple hidden />

      <div class="batch-list" id="batchList" hidden></div>

      <div class="batch-progress" id="batchProgress" hidden>
        <div class="batch-bar"><i></i></div>
        <p class="batch-progress-text" id="batchProgressText">准备中…</p>
      </div>

      <p class="batch-hint" id="batchHint"></p>
    </div>
  `);

  const modeButtons = [...content.querySelectorAll('[data-mode]')];
  const prefixField = content.querySelector('#batchPrefixField');
  const prefixInput = content.querySelector('#batchPrefix');
  const previewEl = content.querySelector('#batchPreview');
  const metaEl = content.querySelector('#batchMeta');
  const listEl = content.querySelector('#batchList');
  const filesInput = content.querySelector('#batchFiles');
  const dirInput = content.querySelector('#batchDir');
  const progressEl = content.querySelector('#batchProgress');
  const barEl = progressEl.querySelector('i');
  const progressText = content.querySelector('#batchProgressText');
  const hintEl = content.querySelector('#batchHint');

  let modal = null;
  let startBtn = null;
  let cancelBtn = null;

  function prefixValue() {
    return (prefixInput.value || '').trim() || MODES[mode].defaultPrefix;
  }

  function paintPreview() {
    if (MODES[mode].type === 'audio') {
      previewEl.innerHTML = '卡名直接取音频文件名（去掉扩展名）';
      return;
    }
    const prefix = esc(prefixValue());
    const count = entries.length;
    const sample = count >= 2
      ? `「${prefix} 01」「${prefix} 02」…「${prefix} ${ordinal(count - 1)}」`
      : `「${prefix} 01」`;
    previewEl.innerHTML = `将生成 ${sample}`;
  }

  function updateMeta() {
    const total = entries.reduce((sum, entry) => sum + entry.file.size, 0);
    if (!entries.length) {
      metaEl.textContent = skipped ? `没有可导入的文件（已跳过 ${skipped} 个）` : '尚未选择文件';
      return;
    }
    const parts = [`${entries.length} 个文件 · ${formatBytes(total)}`];
    if (skipped) parts.push(`已跳过 ${skipped} 个（类型不支持或过大）`);
    metaEl.textContent = parts.join(' · ');
  }

  function setRowState(entry, text, tone) {
    const stateEl = entry.el?.querySelector('.batch-file-state');
    if (!stateEl) return;
    stateEl.textContent = text;
    stateEl.className = `batch-file-state is-${tone}`;
    if (tone === 'fail' && entry.error) {
      entry.el.title = entry.error;
      entry.el.dataset.state = 'fail';
    }
  }

  function renderList() {
    listEl.innerHTML = '';
    listEl.hidden = entries.length === 0;
    entries.forEach((entry, index) => {
      const row = h(`
        <div class="batch-file">
          <span class="batch-file-index">${ordinal(index)}</span>
          <span class="batch-file-name" title="${esc(displayName(entry.file))}">${esc(displayName(entry.file))}</span>
          <span class="batch-file-size">${formatBytes(entry.file.size)}</span>
          <span class="batch-file-state">待导入</span>
        </div>
      `);
      entry.el = row;
      listEl.append(row);
    });
    updateMeta();
    paintPreview();
    if (startBtn) startBtn.disabled = running || entries.length === 0;
  }

  function paintMode() {
    const spec = MODES[mode];
    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    filesInput.accept = spec.accept;
    dirInput.accept = spec.accept;
    prefixField.hidden = spec.type === 'audio';
    hintEl.textContent = `支持 ${spec.exts.map((ext) => `.${ext}`).join(' / ')}；选择文件夹时会包含子目录。`
      + `${spec.type === 'audio' ? '卡名取自音频文件名' : '卡名按「前缀 + 序号」生成'}；`
      + `导入后类型固定为「${spec.typeLabel}」，可在编辑器里把类型改回自动推导。`;
    if (running) return;
    entries = [];
    skipped = 0;
    prefixInput.value = spec.defaultPrefix;
    renderList();
  }

  function addFiles(fileList) {
    const spec = MODES[mode];
    const seen = new Set(entries.map((entry) => `${displayName(entry.file)}|${entry.file.size}|${entry.file.lastModified}`));
    let large = 0;
    for (const file of fileList) {
      if (!spec.exts.includes(fileExt(file.name))) {
        skipped += 1;
        continue;
      }
      if (file.size > spec.maxBytes) {
        large += 1;
        continue;
      }
      const key = `${displayName(file)}|${file.size}|${file.lastModified}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        file, status: 'ready', error: '', el: null,
      });
    }
    skipped += large;
    entries.sort((a, b) => displayName(a.file).localeCompare(displayName(b.file), 'zh-CN', { numeric: true }));
    renderList();
  }

  async function createOne(file, name, spec) {
    if (spec.type === 'audio') {
      const uploaded = await api.upload(file, file.name);
      const durationMs = await probeAudio(uploaded.url);
      createCard({
        name,
        typeOverride: 'audio',
        ext: [{
          kind: 'audio',
          name: uploaded.name || file.name,
          url: uploaded.url,
          mime: uploaded.mime || file.type || 'audio/mpeg',
          size: uploaded.size || file.size,
          durationMs,
          startMs: 0,
          note: '',
        }],
      });
      return;
    }
    const blob = await normalizeImage(file);
    const base = (file.name || 'card').replace(/\.[^.]+$/, '');
    const uploaded = await api.upload(blob, `${base}.jpg`);
    createCard({
      name,
      typeOverride: 'character',
      appearance: {
        image: uploaded.url,
        border: 'shu',
        showName: true,
        crop: { scale: 1, x: 0, y: 0 },
      },
    });
  }

  function showSummary({
    spec, prefix, ok, failures, total, stopped,
  }) {
    const failList = failures.slice(0, 8).map((item) => `
      <p class="batch-fail"><b>${esc(item.name)}</b><span>${esc(item.error)}</span></p>
    `).join('');
    const more = failures.length > 8
      ? `<p class="batch-fail-more">另有 ${failures.length - 8} 个文件失败</p>`
      : '';
    const body = h(`
      <div class="batch-summary">
        <span class="batch-summary-kicker">BATCH IMPORT / DONE</span>
        <h3>${ok} 张「${esc(spec.typeLabel)}」已加入牌库</h3>
        <div class="batch-summary-stats">
          <div><b>${ok}</b><span>成功</span></div>
          <div><b>${failures.length}</b><span>失败</span></div>
          <div><b>${total}</b><span>总计</span></div>
        </div>
        ${stopped ? '<p class="batch-summary-note">已手动停止，剩余文件没有处理。</p>' : ''}
        ${ok ? `<p class="batch-summary-note">${spec.type === 'audio'
    ? '卡名取自音频文件名（去掉扩展名）。'
    : `命名从「${esc(prefix)} ${ordinal(0)}」开始，按文件名顺序编号。`}</p>` : ''}
        ${failList ? `<div class="batch-summary-fails">${failList}${more}</div>` : ''}
      </div>
    `);
    openModal({
      title: '批量导入完成',
      subtitle: 'BATCH IMPORT',
      content: body,
      size: 's',
      actions: [
        { label: '留在牌库', kind: 'ghost', onClick: (close) => close() },
        {
          label: '查看牌库',
          kind: 'primary',
          icon: 'arrowRight',
          onClick: (close) => {
            close();
            location.hash = '#/library';
          },
        },
      ],
    });
  }

  async function runImport() {
    if (running || !entries.length) return;
    running = true;
    aborted = false;
    const spec = MODES[mode];
    const prefix = prefixValue();
    const total = entries.length;

    startBtn.textContent = '停止导入';
    startBtn.classList.remove('btn--primary');
    startBtn.classList.add('btn--danger');
    cancelBtn.disabled = true;
    progressEl.hidden = false;
    barEl.style.width = '0%';

    let ok = 0;
    const failures = [];

    for (let index = 0; index < entries.length; index += 1) {
      if (aborted) break;
      const entry = entries[index];
      setRowState(entry, '处理中', 'busy');
      progressText.textContent = `${index + 1} / ${total} · ${displayName(entry.file)}`;
      try {
        const cardName = spec.type === 'audio'
          ? audioCardName(entry.file)
          : `${prefix} ${ordinal(index)}`;
        await createOne(entry.file, cardName, spec);
        setRowState(entry, '已创建', 'done');
        ok += 1;
      } catch (err) {
        entry.error = err?.message || '导入失败';
        setRowState(entry, '失败', 'fail');
        failures.push({ name: displayName(entry.file), error: entry.error });
      }
      barEl.style.width = `${Math.round(((index + 1) / total) * 100)}%`;
    }

    progressText.textContent = aborted ? '已停止' : '正在保存…';
    await flushSave();
    running = false;
    modal.close();
    if (ok) sfx.click();
    if (typeof onImported === 'function') onImported();
    showSummary({
      spec, prefix, ok, failures, total, stopped: aborted,
    });
  }

  modal = openModal({
    title: '批量导入卡牌',
    subtitle: 'BATCH IMPORT',
    content,
    size: 'm',
    dismissible: false,
    actions: [
      { label: '取消', kind: 'ghost', onClick: (close) => { if (!running) close(); } },
      {
        label: '开始导入',
        kind: 'primary',
        onClick: (close, btn) => {
          if (running) {
            aborted = true;
            btn.disabled = true;
            progressText.textContent = '正在停止…';
            return;
          }
          runImport();
        },
      },
    ],
  });

  const footButtons = [...modal.backdrop.querySelectorAll('.modal-foot .btn')];
  const foundCancel = footButtons[0] || null;
  startBtn = footButtons[1] || null;
  cancelBtn = foundCancel;

  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (running || btn.dataset.mode === mode) return;
      mode = btn.dataset.mode;
      paintMode();
    });
  });

  prefixInput.addEventListener('input', paintPreview);
  content.querySelector('#batchPickFiles').addEventListener('click', () => filesInput.click());
  content.querySelector('#batchPickDir').addEventListener('click', () => dirInput.click());

  filesInput.addEventListener('change', () => {
    addFiles([...filesInput.files]);
    filesInput.value = '';
  });
  dirInput.addEventListener('change', () => {
    addFiles([...dirInput.files]);
    dirInput.value = '';
  });

  paintMode();

  return {
    close: () => modal.close(),
  };
}

/** 终端卡迁移 UI：导出 / 导入进度与结果汇总 */
import {
  openModal, toast, icon, esc, formatBytes, h,
} from './ui.js';
import {
  buildTerminalBundle, downloadBundle, importTerminalBundle,
} from './bundle.js';

const PHASE_LABEL = {
  collect: '正在收集映入链…',
  media: '正在打包媒体…',
  compress: '正在压缩音频…',
  pack: '正在生成卡包…',
  read: '正在读取卡包…',
  cards: '正在写入牌库…',
};

function progressNode() {
  const node = h(`
    <div class="bundle-progress">
      <div class="bundle-progress-mark"><span></span><span></span><span></span></div>
      <p class="bundle-status">准备中…</p>
      <div class="bundle-bar"><i></i></div>
      <p class="bundle-meta"></p>
    </div>
  `);
  const status = node.querySelector('.bundle-status');
  const bar = node.querySelector('.bundle-bar i');
  const meta = node.querySelector('.bundle-meta');
  return {
    node,
    update(progress) {
      const current = Number(progress.current) || 0;
      const total = Number(progress.total) || 0;
      const pct = total ? Math.min(100, Math.round((current / total) * 100)) : 12;
      status.textContent = PHASE_LABEL[progress.phase] || '处理中…';
      bar.style.width = `${pct}%`;
      if (progress.phase === 'media' && total) meta.textContent = `${current} / ${total}`;
      else if (progress.phase === 'compress' && total) meta.textContent = `${current} / ${total} · 裁到 2 分钟、压到 4 MB 以内`;
      else if (progress.phase === 'collect') meta.textContent = '递归展开一级映入、映入的映入…';
      else if (progress.phase === 'pack') meta.textContent = '媒体将以内嵌方式写入单文件';
      else if (progress.phase === 'read') meta.textContent = '校验格式与终端卡根节点…';
      else if (progress.phase === 'cards') meta.textContent = '解析映射关系、处理 ID 冲突…';
      else meta.textContent = '';
    },
  };
}

export async function exportTerminalWithUI(terminalId, { compress = true } = {}) {
  const progress = progressNode();
  progress.update({ phase: 'collect' });
  const modal = openModal({
    title: compress ? '导出终端卡包' : '无损导出终端卡包',
    subtitle: compress ? 'MIGRATION / EXPORT' : 'MIGRATION / EXPORT · LOSSLESS',
    content: progress.node,
    size: 's',
    dismissible: false,
  });
  try {
    const bundle = await buildTerminalBundle(terminalId, {
      compressAudio: compress,
      onProgress: (value) => progress.update(value),
    });
    progress.update({ phase: 'pack', current: 1, total: 1 });
    const { filename, size } = downloadBundle(bundle, { suffix: compress ? '' : '（无损）' });
    modal.close();
    const extras = [];
    if (bundle.compressedAudio) extras.push(`压缩 ${bundle.compressedAudio} 段音频`);
    else if (!compress) extras.push('原始音频未压缩');
    if (bundle.droppedLinks) extras.push(`移除 ${bundle.droppedLinks} 条卡包外映出`);
    if (bundle.missingMedia) extras.push(`跳过 ${bundle.missingMedia} 个缺失媒体`);
    toast(`已导出「${bundle.rootName}」：${bundle.cards.length} 张卡 · ${formatBytes(size)}${extras.length ? ` · ${extras.join(' / ')}` : ''}`, {
      kind: 'success',
      ms: 5200,
    });
    if (!compress && size > 256 * 1024 * 1024) {
      toast(`无损包 ${formatBytes(size)} 超过 256 MB 导入上限，可能无法再导入`, {
        kind: 'warn', title: '包体过大', ms: 6500,
      });
    }
    void filename;
  } catch (err) {
    modal.close();
    toast(err.message || '导出失败', { kind: 'error', title: '导出失败', ms: 6500 });
  }
}

export async function importTerminalWithUI(file, { onImported = null } = {}) {
  if (!file) return;
  if (file.size > 150 * 1024 * 1024) {
    toast(`卡包约 ${formatBytes(file.size)}，解析需要一些时间，请不要关闭页面`, { kind: 'info', ms: 4200 });
  }
  const progress = progressNode();
  progress.update({ phase: 'read' });
  const modal = openModal({
    title: '导入终端卡包',
    subtitle: 'MIGRATION / IMPORT',
    content: progress.node,
    size: 's',
    dismissible: false,
  });
  try {
    const result = await importTerminalBundle(file, {
      onProgress: (value) => progress.update(value),
    });
    modal.close();
    if (typeof onImported === 'function') onImported(result);
    showImportSummary(result);
  } catch (err) {
    modal.close();
    toast(err.message || '导入失败', { kind: 'error', title: '导入失败', ms: 7000 });
  }
}

function showImportSummary(result) {
  const notes = [
    '已按「终端卡 → 一级映入 → 映入的映入」自动展开。',
  ];
  if (result.collisions) notes.push(`${result.collisions} 张卡与现有卡牌 ID 冲突，已生成新 ID。`);
  if (result.droppedLinks) notes.push(`${result.droppedLinks} 条指向卡包外的映出已移除。`);
  if (result.skippedMedia) notes.push(`${result.skippedMedia} 个媒体文件缺失或无法读取。`);

  const body = h(`
    <div class="bundle-summary">
      <span class="bundle-summary-kicker">MIGRATION / IMPORTED</span>
      <h3>${esc(result.rootName)}</h3>
      <div class="bundle-stats">
        <div><b>${result.cards}</b><span>张卡牌</span></div>
        <div><b>${result.mediaCount}</b><span>个媒体</span></div>
        <div><b>${result.collisions}</b><span>个 ID 冲突</span></div>
      </div>
      <div class="bundle-notes">
        ${notes.map((note) => `<p>${esc(note)}</p>`).join('')}
      </div>
    </div>
  `);

  openModal({
    title: '导入完成',
    subtitle: 'MIGRATION / IMPORTED',
    content: body,
    size: 's',
    actions: [
      { label: '留在牌库', kind: 'ghost', onClick: (close) => close() },
      {
        label: '打开终端卡',
        kind: 'primary',
        icon: 'arrowRight',
        onClick: (close) => {
          close();
          location.hash = `#/editor/${result.rootId}`;
        },
      },
    ],
  });
}

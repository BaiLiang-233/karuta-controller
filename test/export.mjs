// V0.2.2 导出音频压缩：裁到 2 分钟、压到 4MB 内；小音频不处理；包上限 256MB
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.EXPORT_URL || 'http://127.0.0.1:4795/';
// 版本号会随每次发版变化，这里直接取服务端当前版本，避免测试写死
const APP_VERSION = await fetch(BASE + 'api/health')
  .then((res) => res.json())
  .then((data) => data.version)
  .catch(() => '');
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library' && !!window.__karuta`, 15000);
  await sleep(500);

  /* ---------- 1. 包体上限 ---------- */
  const limit = await cdp.eval(`(async () => (await import('/js/bundle.js')).BUNDLE_MAX_BYTES)()`);
  check('卡包上限为 256MB', limit === 256 * 1024 * 1024, `${(limit / 1048576).toFixed(0)} MB`);

  /* ---------- 2. 构造 150 秒 / 26MB 的长音频 ---------- */
  const built = await cdp.eval(`(async () => {
    const s = await import('/js/store.js');
    const { api } = await import('/js/api.js');

    const SR = 44100;
    const SECS = 150;
    const ctx = new OfflineAudioContext(2, SR * SECS, SR);
    const osc = ctx.createOscillator();
    osc.frequency.value = 220;
    const gain = ctx.createGain();
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    const buffer = await ctx.startRendering();

    const len = buffer.length;
    const ch = buffer.numberOfChannels;
    const bytes = 44 + len * ch * 2;
    const ab = new ArrayBuffer(bytes);
    const view = new DataView(ab);
    const put = (off, str) => { for (let i = 0; i < str.length; i += 1) view.setUint8(off + i, str.charCodeAt(i)); };
    put(0, 'RIFF'); view.setUint32(4, bytes - 8, true); put(8, 'WAVE');
    put(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, ch, true); view.setUint32(24, SR, true);
    view.setUint32(28, SR * ch * 2, true); view.setUint16(32, ch * 2, true); view.setUint16(34, 16, true);
    put(36, 'data'); view.setUint32(40, len * ch * 2, true);
    const planes = [];
    for (let c = 0; c < ch; c += 1) planes.push(buffer.getChannelData(c));
    let off = 44;
    for (let i = 0; i < len; i += 1) {
      for (let c = 0; c < ch; c += 1) {
        const v = Math.max(-1, Math.min(1, planes[c][i]));
        view.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
        off += 2;
      }
    }
    const wav = new Blob([ab], { type: 'audio/wav' });
    const uploaded = await api.upload(wav, 'long-test.wav');

    const terminal = s.createCard({ name: '导出测试终端', typeOverride: 'terminal' });
    const audio = s.createCard({
      name: '长音频卡',
      typeOverride: 'audio',
      ext: [{
        kind: 'audio',
        name: 'long-test.wav',
        url: uploaded.url,
        mime: 'audio/wav',
        size: wav.size,
        durationMs: SECS * 1000,
        startMs: 0,
        note: '',
      }],
    });
    s.addLink(audio.id, terminal.id);
    await s.flushSave();

    return { terminalId: terminal.id, audioId: audio.id, url: uploaded.url, wavBytes: wav.size, seconds: SECS };
  })()`);
  check('构造 150 秒测试音频', built.wavBytes > 20 * 1024 * 1024, `${(built.wavBytes / 1048576).toFixed(1)} MB / ${built.seconds}s`);

  /* ---------- 3. 导出触发压缩 ---------- */
  const exported = await cdp.eval(`(async () => {
    const b = await import('/js/bundle.js');
    const bundle = await b.buildTerminalBundle('${built.terminalId}');
    const entry = bundle.media['${built.url}'];
    const base64 = String(entry?.dataUrl || '').split(',')[1] || '';
    const bytes = Math.floor(base64.length * 3 / 4);
    const card = bundle.cards.find((c) => c.name === '长音频卡');
    return {
      compressedAudio: bundle.compressedAudio,
      mime: entry?.mime || null,
      dataUrlHead: String(entry?.dataUrl || '').slice(0, 32),
      mediaBytes: bytes,
      ext: card?.ext?.[0] || null,
      appVersion: bundle.appVersion,
    };
  })()`);
  check('导出压缩了 1 段音频', exported.compressedAudio === 1, `compressed=${exported.compressedAudio}`);
  check('导出媒体 MIME 变为 audio/aac', exported.mime === 'audio/aac', String(exported.mime));
  check('导出媒体小于 4MB', exported.mediaBytes > 0 && exported.mediaBytes <= 4 * 1024 * 1024, `${(exported.mediaBytes / 1048576).toFixed(2)} MB`);
  check('导出媒体 dataUrl 是 aac', exported.dataUrlHead.startsWith('data:audio/aac'), exported.dataUrlHead);
  check('卡牌扩展信息同步为 aac', exported.ext?.mime === 'audio/aac' && Math.abs((exported.ext?.size || 0) - exported.mediaBytes) <= 4, JSON.stringify({ mime: exported.ext?.mime, size: exported.ext?.size, decoded: exported.mediaBytes }));
  check('时长裁到 2 分钟内', (exported.ext?.durationMs || 0) <= 120000 && (exported.ext?.durationMs || 0) > 100000, `${exported.ext?.durationMs} ms`);
  check('导出记录的版本与当前版本一致', exported.appVersion === APP_VERSION && !!APP_VERSION, `${exported.appVersion} / ${APP_VERSION}`);
  await cdp.shot(shot('60-export-compress.png'));

  /* ---------- 3b. 无损导出 ---------- */
  const lossless = await cdp.eval(`(async () => {
    const b = await import('/js/bundle.js');
    const bundle = await b.buildTerminalBundle('${built.terminalId}', { compressAudio: false });
    const entry = bundle.media['${built.url}'];
    const base64 = String(entry?.dataUrl || '').split(',')[1] || '';
    const card = bundle.cards.find((c) => c.name === '长音频卡');
    return {
      lossless: bundle.lossless,
      compressedAudio: bundle.compressedAudio,
      mime: entry?.mime || null,
      bytes: Math.floor(base64.length * 3 / 4),
      extMime: card?.ext?.[0]?.mime || null,
      extDuration: card?.ext?.[0]?.durationMs || 0,
    };
  })()`);
  check('无损导出标记为 lossless', lossless.lossless === true && lossless.compressedAudio === 0, JSON.stringify({ lossless: lossless.lossless, compressed: lossless.compressedAudio }));
  check('无损导出保留原始音频', lossless.mime === 'audio/wav' && Math.abs(lossless.bytes - built.wavBytes) <= 4, `${(lossless.bytes / 1048576).toFixed(1)} MB / 原始 ${(built.wavBytes / 1048576).toFixed(1)} MB`);
  check('无损导出保留原始时长', lossless.extDuration === 150000, `${lossless.extDuration} ms`);

  /* ---------- 3c. 两个导出入口 ---------- */
  await cdp.eval(`location.hash = '#/editor/${built.terminalId}'`);
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 10000);
  await sleep(700);
  const editorButtons = await cdp.eval(`(() => {
    const a = document.querySelector('#exportCard');
    const b2 = document.querySelector('#exportCardLossless');
    return { comp: !!a && !a.classList.contains('is-hidden'), loss: !!b2 && !b2.classList.contains('is-hidden') };
  })()`);
  check('编辑器有压缩/无损两个导出按钮', editorButtons.comp && editorButtons.loss, JSON.stringify(editorButtons));
  await cdp.shot(shot('61-export-lossless-button.png'));

  await cdp.eval(`location.hash = '#/library'`);
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 10000);
  await sleep(600);
  const libAction = await cdp.eval(`!!document.querySelector('[data-action="export-lossless"]')`);
  check('牌库终端卡有无损导出按钮', libAction === true);

  /* ---------- 4. 导回来自洽 ---------- */
  const imported = await cdp.eval(`(async () => {
    const b = await import('/js/bundle.js');
    const s = await import('/js/store.js');
    const bundle = await b.buildTerminalBundle('${built.terminalId}');
    const file = new File([JSON.stringify(bundle)], 'resize.karuta', { type: 'application/json' });
    const result = await b.importTerminalBundle(file, {});
    await s.flushSave();
    const root = s.getCard(result.rootId);
    const audioCard = s.state.cards.find((c) => c.id !== '${built.audioId}' && c.name === '长音频卡' && c.ext?.length);
    const ext = audioCard?.ext?.[0] || null;
    let duration = null;
    if (ext?.url) {
      duration = await new Promise((resolve) => {
        const a = document.createElement('audio');
        a.preload = 'metadata';
        a.addEventListener('loadedmetadata', () => resolve(Math.round(a.duration * 1000)));
        a.addEventListener('error', () => resolve('ERROR'));
        setTimeout(() => resolve(null), 8000);
        a.src = ext.url;
      });
    }
    return {
      cards: result.cards,
      rootName: root?.name || '',
      extUrl: ext?.url || '',
      extMime: ext?.mime || '',
      extSize: ext?.size || 0,
      duration,
      mediaCount: result.mediaCount,
    };
  })()`);
  check('导入展开卡牌', imported.cards >= 2, `${imported.cards} 张`);
  check('导入媒体为 .aac', imported.extUrl.endsWith('.aac'), imported.extUrl);
  check('导入后 MIME 仍为 aac', imported.extMime === 'audio/aac', imported.extMime);
  check('导入后音频可播放且约 2 分钟', imported.duration === 120000 || (typeof imported.duration === 'number' && imported.duration > 115000 && imported.duration <= 121500), `${imported.duration} ms`);

  /* ---------- 5. 小音频保持原样 ---------- */
  const small = await cdp.eval(`(async () => {
    const b = await import('/js/bundle.js');
    const s = await import('/js/store.js');
    const terminal = s.getCard('card_terminal_first') || s.terminalCards().find((c) => c.name !== '导出测试终端');
    if (!terminal) return { skipped: true };
    const bundle = await b.buildTerminalBundle(terminal.id);
    const mimes = Object.values(bundle.media).map((m) => m.mime);
    return {
      skipped: false,
      compressed: bundle.compressedAudio,
      audioMimes: [...new Set(mimes.filter((m) => String(m).startsWith('audio/')))],
      rootName: bundle.rootName,
    };
  })()`);
  if (small.skipped) {
    check('小音频保持原样（无内置终端卡，跳过）', true, 'skipped');
  } else {
    check('小音频不压缩', small.compressed === 0 && small.audioMimes.includes('audio/mpeg'), `${small.rootName} · ${small.audioMimes.join(',')}`);
  }

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

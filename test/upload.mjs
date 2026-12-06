// 编辑器上传：卡图（自动压缩）与音频（时长探测）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:4781/';
const IMAGE = path.join(ROOT, 'seed', 'media', 'art-hana.png');
const AUDIO = path.join(ROOT, 'seed', 'media', 'read-hana.mp3');

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE + '#/editor/card_blank' });
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 12000);
  await sleep(600);
  const setFiles = async (selector, files) => {
    const { root } = await cdp.send('DOM.getDocument', { depth: 1 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    await cdp.send('DOM.setFileInputFiles', { files, nodeId });
  };

  // 上传图片
  await setFiles('#imageFile', [IMAGE]);
  await cdp.waitFor(`!!document.querySelector('#previewCard .kcard-art img')`, 15000);
  await sleep(800);
  const imgInfo = await cdp.eval(`(() => { const i=document.querySelector('#previewCard .kcard-art img'); return { src:i.getAttribute('src'), w:i.naturalWidth, h:i.naturalHeight }; })()`);
  check('图片上传并压缩', /^\/media\/.*\.jpg$/.test(imgInfo.src) && imgInfo.w === 800 && imgInfo.h === 1000, JSON.stringify(imgInfo));
  await cdp.eval(`window.scrollTo(0, document.querySelector('#panel-art').getBoundingClientRect().top + window.scrollY - 80)`);
  await sleep(400);
  await cdp.shot(path.join(OUT, '19-editor-image-upload.png'));

  // 上传音频
  await cdp.eval(`window.scrollTo(0, document.querySelector('#panel-ext').getBoundingClientRect().top + window.scrollY - 80)`);
  await sleep(300);
  await setFiles('#audioFile', [AUDIO]);
  await cdp.waitFor(`document.querySelectorAll('.ext-row').length > 0`, 15000);
  await sleep(700);
  const extText = await cdp.eval(`document.querySelector('.ext-row').innerText.replace(/\\n/g, ' ')`);
  check('音频上传并探测时长', extText.includes('24 秒') || extText.includes('24秒'), extText.slice(0, 80));
  await cdp.shot(path.join(OUT, '20-editor-audio-upload.png'));

  // 刷新后仍在
  await sleep(1000);
  await cdp.send('Page.reload');
  await cdp.waitFor(`document.body.dataset.view === 'editor'`, 12000);
  await sleep(900);
  const persisted = await cdp.eval(`(() => ({ img: !!document.querySelector('#previewCard .kcard-art img'), ext: document.querySelectorAll('.ext-row').length }))()`);
  check('上传结果持久化', persisted.img && persisted.ext === 1, JSON.stringify(persisted));

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

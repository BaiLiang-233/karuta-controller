// 批量导入卡牌检查（音频 → 音频卡、图片 → 人物卡、混合跳过、持久化）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.BATCH_URL || 'http://127.0.0.1:4781/';
const shot = (name) => path.join(OUT, name);

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

/** 用同源 fetch 取真实媒体字节，构造 File 塞进 input.files 并触发 change */
const INJECT = `async (selector, items) => {
  const dt = new DataTransfer();
  for (const item of items) {
    const buf = await (await fetch(item.url)).arrayBuffer();
    dt.items.add(new File([buf], item.name, { type: item.type }));
  }
  const input = document.querySelector(selector);
  input.files = dt.files;
  const count = input.files.length;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return count;
}`;

function inject(cdp, selector, items) {
  return cdp.eval(`(${INJECT})(${JSON.stringify(selector)}, ${JSON.stringify(items)})`);
}

const IMAGES = [
  { name: 'batch-a.png', type: 'image/png', url: '/media/art-hana.png' },
  { name: 'batch-b.png', type: 'image/png', url: '/media/art-tsuki.png' },
  { name: 'batch-c.png', type: 'image/png', url: '/media/art-yuki.png' },
];
const AUDIOS = [
  { name: 'batch-a.mp3', type: 'audio/mpeg', url: '/media/read-hana.mp3' },
  { name: 'batch-b.mp3', type: 'audio/mpeg', url: '/media/read-hoshi.mp3' },
];

const countTyped = (type) => `window.__karuta.state.cards.filter((c) => c.typeOverride === '${type}').length`;

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library' && !!document.querySelector('.page--library')`, 12000);
  await sleep(600);

  const baseImage = await cdp.eval(countTyped('character'));
  const baseAudio = await cdp.eval(countTyped('audio'));

  check('牌库有「批量导入」按钮', await cdp.eval(`!!document.querySelector('#batchImport')`));

  // 打开弹窗：默认音频模式
  await cdp.eval(`document.querySelector('#batchImport').click()`);
  await cdp.waitFor(`!!document.querySelector('.batch')`);
  await sleep(300);
  check('弹窗打开', await cdp.eval(`document.querySelector('.modal-head h2').textContent.trim() === '批量导入卡牌'`));
  check('默认音频模式', await cdp.eval(`document.querySelector('.batch-mode.is-active')?.dataset.mode === 'audio'`));
  check('音频模式隐藏前缀输入', await cdp.eval(`document.querySelector('#batchPrefixField').offsetParent === null`));
  check('音频模式提示按文件名命名', (await cdp.eval(`document.querySelector('#batchPreview').textContent`)).includes('音频文件名'));
  check('文件夹输入带 webkitdirectory', await cdp.eval(`document.querySelector('#batchDir').hasAttribute('webkitdirectory')`));
  await cdp.shot(shot('40-batch-audio.png'));

  // 切到图片模式
  await cdp.eval(`document.querySelector('.batch-mode[data-mode="image"]').click()`);
  await sleep(250);
  check('切到图片模式', await cdp.eval(`document.querySelector('.batch-mode.is-active')?.dataset.mode === 'image'`));
  check('图片模式显示前缀输入', await cdp.eval(`document.querySelector('#batchPrefixField').offsetParent !== null`));
  check('前缀随模式变成「人物卡」', (await cdp.eval(`document.querySelector('#batchPrefix').value`)) === '人物卡');

  // 选 3 张图片
  const injectedImages = await inject(cdp, '#batchFiles', IMAGES);
  await sleep(400);
  check('注入 3 个图片文件', injectedImages === 3, `files=${injectedImages}`);
  check('列表显示 3 行', (await cdp.eval(`document.querySelectorAll('.batch-file').length`)) === 3);
  check('提示 3 个文件', (await cdp.eval(`document.querySelector('#batchMeta').textContent`)).includes('3 个文件'));
  check('预览命名示例', (await cdp.eval(`document.querySelector('#batchPreview').textContent`)).includes('人物卡 03'));
  await cdp.shot(shot('41-batch-image-list.png'));

  // 开始导入
  await cdp.eval(`document.querySelector('.modal-foot .btn--primary').click()`);
  await cdp.waitFor(`!!document.querySelector('.batch-summary')`, 60000);
  await sleep(400);
  const imageSummary = await cdp.eval(`document.querySelector('.batch-summary h3').textContent`);
  check('图片导入完成 3 张', imageSummary.includes('3 张「人物卡」'), imageSummary.trim());
  await cdp.shot(shot('42-batch-summary.png'));

  // 关闭汇总回牌库
  await cdp.eval(`document.querySelector('.modal-foot .btn--primary').click()`);
  await sleep(700);
  const imageAdded = (await cdp.eval(countTyped('character'))) - baseImage;
  check('牌库新增 3 张人物卡', imageAdded === 3, `新增 ${imageAdded}`);
  const imageCard = await cdp.eval(`(() => {
    const card = window.__karuta.state.cards.find((c) => c.name === '人物卡 01');
    return card ? { type: card.typeOverride, image: !!card.appearance.image, links: card.links.length, ext: card.ext.length } : null;
  })()`);
  check('人物卡类型固定为 character', imageCard?.type === 'character', JSON.stringify(imageCard));
  check('人物卡附带卡图', imageCard?.image === true);
  check('人物卡不带映射与拓展', imageCard?.links === 0 && imageCard?.ext === 0);
  check('牌库列表出现人物卡 01', await cdp.eval(`[...document.querySelectorAll('.lib-item')].some((el) => el.textContent.includes('人物卡 01'))`));

  // 音频批量
  await cdp.eval(`document.querySelector('#batchImport').click()`);
  await cdp.waitFor(`!!document.querySelector('.batch')`);
  await sleep(300);
  check('重开弹窗回到默认音频模式', await cdp.eval(`document.querySelector('.batch-mode.is-active')?.dataset.mode === 'audio'`));
  const injectedAudio = await inject(cdp, '#batchFiles', AUDIOS);
  await sleep(400);
  check('注入 2 个音频文件', injectedAudio === 2, `files=${injectedAudio}`);
  await cdp.eval(`document.querySelector('.modal-foot .btn--primary').click()`);
  await cdp.waitFor(`!!document.querySelector('.batch-summary')`, 60000);
  await sleep(400);
  const audioSummary = await cdp.eval(`document.querySelector('.batch-summary h3').textContent`);
  check('音频导入完成 2 张', audioSummary.includes('2 张「音频卡」'), audioSummary.trim());
  await cdp.eval(`document.querySelector('.modal-foot .btn--primary').click()`);
  await sleep(700);
  const audioAdded = (await cdp.eval(countTyped('audio'))) - baseAudio;
  check('牌库新增 2 张音频卡', audioAdded === 2, `新增 ${audioAdded}`);
  const audioCard = await cdp.eval(`(() => {
    const card = window.__karuta.state.cards.find((c) => c.name === 'batch-a');
    return card ? { name: card.name, type: card.typeOverride, ext: card.ext.map((e) => ({ kind: e.kind, url: e.url, durationMs: e.durationMs })) } : null;
  })()`);
  check('音频卡用文件名命名（去掉扩展名）', audioCard?.name === 'batch-a', audioCard?.name);
  check('音频卡类型固定为 audio', audioCard?.type === 'audio', JSON.stringify(audioCard?.type));
  check('音频卡挂载 1 条音频', audioCard?.ext.length === 1 && audioCard?.ext[0].kind === 'audio');
  check('音频时长已探测', (audioCard?.ext[0].durationMs || 0) > 1000, `${audioCard?.ext[0].durationMs} ms`);

  // 混合类型：图片模式下混入音频，应被跳过
  await cdp.eval(`document.querySelector('#batchImport').click()`);
  await cdp.waitFor(`!!document.querySelector('.batch')`);
  await sleep(300);
  await cdp.eval(`document.querySelector('.batch-mode[data-mode="image"]').click()`);
  await sleep(250);
  await inject(cdp, '#batchFiles', [IMAGES[0], AUDIOS[0]]);
  await sleep(400);
  check('混合选择只保留同类文件', (await cdp.eval(`document.querySelectorAll('.batch-file').length`)) === 1);
  check('提示已跳过 1 个', (await cdp.eval(`document.querySelector('#batchMeta').textContent`)).includes('已跳过 1 个'));
  await cdp.eval(`document.querySelector('.modal-foot .btn--ghost').click()`);
  await sleep(400);
  check('取消后弹窗关闭', await cdp.eval(`!document.querySelector('.batch')`));

  // 持久化
  await sleep(900);
  await cdp.send('Page.reload');
  await cdp.waitFor(`document.body.dataset.view === 'library' && !!document.querySelector('.page--library')`, 12000);
  await sleep(900);
  const persistedImage = (await cdp.eval(countTyped('character'))) - baseImage;
  const persistedAudio = (await cdp.eval(countTyped('audio'))) - baseAudio;
  check('刷新后人物卡仍在', persistedImage === 3, `人物卡 ${persistedImage}`);
  check('刷新后音频卡仍在', persistedAudio === 2, `音频卡 ${persistedAudio}`);

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

// 发动「映出」的类型限制与 ALL 模式
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'screenshots');
const BASE = process.env.MAPPING_URL || 'http://127.0.0.1:4781/';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const { cdp, close } = await launch();
try {
  await cdp.send('Page.navigate', { url: BASE + '#/library' });
  await cdp.waitFor(`document.body.dataset.view === 'library'`, 12000);
  await cdp.waitFor(`window.__karuta.state.cards.length > 0`, 12000);

  const gotoEditor = async (id) => {
    await cdp.eval(`location.hash = '#/editor/${id}'`);
    await cdp.waitFor(`document.body.dataset.view === 'editor'`, 12000);
    await cdp.waitFor(`!!document.querySelector('#fireLink')`, 12000);
    await sleep(500);
  };
  const openPicker = async () => {
    await cdp.eval(`document.querySelector('#fireLink').click()`);
    await cdp.waitFor(`!!document.querySelector('#pickerGrid')`);
    await sleep(300);
  };
  const closePicker = async () => {
    await cdp.eval(`document.querySelector('.modal-x')?.click()`);
    await cdp.waitFor(`!document.querySelector('.modal-backdrop')`, 4000);
  };
  const countItems = () => cdp.eval(`document.querySelectorAll('#pickerGrid .picker-item').length`);
  const hasItem = (id) => cdp.eval(`!!document.querySelector('#pickerGrid .picker-item[data-id="${id}"]')`);
  const ruleText = () => cdp.eval(`document.querySelector('.mapping-rule').innerText.replace(/\\n+/g, ' ')`);

  // 音频卡来源：空白 / 人物 / 终端
  await gotoEditor('card_read_hana');
  const audioRule = await ruleText();
  check('音频卡规则提示', audioRule.includes('音频卡 → 空白卡 / 人物卡 / 终端卡'), audioRule);
  await openPicker();
  check('音频卡可选目标数量', (await countItems()) === 8, `${await countItems()} 个`);
  check('音频卡显示空白目标', await hasItem('card_blank'));
  check('音频卡显示人物目标', await hasItem('card_hana'));
  check('音频卡显示终端目标', await hasItem('card_terminal_first'));
  check('音频卡默认隐藏音频目标', !(await hasItem('card_read_tsuki')));
  check('ALL 按钮位于弹窗头部', await cdp.eval(`!!document.querySelector('.modal-head-actions #pickerAll')`));
  await cdp.shot(path.join(OUT, '30-mapping-audio-filtered.png'));

  // ALL 模式
  await cdp.eval(`document.querySelector('#pickerAll').click()`);
  await sleep(300);
  check('ALL 显示全部卡牌', (await countItems()) === 13, `${await countItems()} 个`);
  check('ALL 显示音频目标', await hasItem('card_read_tsuki'));
  check('ALL 警告条显示', await cdp.eval(`!document.querySelector('#pickerAllWarning').hidden`));
  check('ALL 标记超出规则', (await cdp.eval(`document.querySelectorAll('#pickerGrid .picker-item.is-restricted').length`)) === 5);
  await cdp.shot(path.join(OUT, '31-mapping-audio-all.png'));
  await closePicker();

  // 人物卡来源：空白 / 终端
  await gotoEditor('card_hana');
  const charRule = await ruleText();
  check('人物卡规则提示', charRule.includes('人物卡 → 空白卡 / 终端卡'), charRule);
  await openPicker();
  check('人物卡可选目标数量', (await countItems()) === 2, `${await countItems()} 个`);
  check('人物卡显示空白目标', await hasItem('card_blank'));
  check('人物卡显示终端目标', await hasItem('card_terminal_first'));
  check('人物卡隐藏音频目标', !(await hasItem('card_read_hana')));
  check('人物卡隐藏人物目标', !(await hasItem('card_tsuki')));
  await closePicker();

  // 空白卡来源：任意卡
  await gotoEditor('card_blank');
  const blankRule = await ruleText();
  check('空白卡规则提示', blankRule.includes('空白卡 → 任意卡'), blankRule);
  await openPicker();
  check('空白卡不限制目标', (await countItems()) === 13, `${await countItems()} 个`);
  await closePicker();

  // 终端卡来源：空白 / 终端
  await gotoEditor('card_terminal_first');
  const terminalRule = await ruleText();
  check('终端卡规则提示', terminalRule.includes('终端卡 → 空白卡 / 终端卡'), terminalRule);
  await openPicker();
  check('终端卡可选目标数量', (await countItems()) === 1, `${await countItems()} 个`);
  check('终端卡显示空白目标', await hasItem('card_blank'));
  check('终端卡隐藏音频目标', !(await hasItem('card_read_hana')));
  await closePicker();

  // ALL 越过限制实际建立关系
  await gotoEditor('card_read_hana');
  await openPicker();
  await cdp.eval(`document.querySelector('#pickerAll').click()`);
  await sleep(300);
  await cdp.eval(`document.querySelector('#pickerGrid .picker-item[data-id="card_read_tsuki"]').click()`);
  await cdp.waitFor(`!document.querySelector('.modal-backdrop')`, 4000);
  await sleep(500);
  check('ALL 可建立越界关系', (await cdp.eval(`document.querySelectorAll('#outList .link-row').length`)) === 2);
  await cdp.eval(`document.querySelectorAll('#outList [data-unlink]')[1].click()`);
  await sleep(400);
  check('越界关系可解除', (await cdp.eval(`document.querySelectorAll('#outList .link-row').length`)) === 1);

  // 关闭后限制恢复默认
  await openPicker();
  check('重新打开默认过滤', !(await hasItem('card_read_tsuki')));
  await closePicker();

  const errors = cdp.errors.filter((e) => !e.includes('favicon'));
  check('无页面错误', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) process.exit(1);

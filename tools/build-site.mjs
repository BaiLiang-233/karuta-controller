/**
 * 构建 GitHub Pages 静态站：
 *
 *   node tools/build-site.mjs [输出目录，默认 docs/]
 *
 * 产物 = public/ 的全部文件 + 随站点发布的示例牌组（seed）：
 *   docs/
 *   ├─ index.html        （注入 window.__KARUTA_STATIC__ = true）
 *   ├─ seed-db.json      （示例牌库）
 *   ├─ media/            （示例牌组的图片与音频）
 *   ├─ assets/ css/ js/
 *   └─ .nojekyll        （禁止 GitHub Pages 的 Jekyll 处理）
 *
 * 与 tools/build.mjs（测试分发包）互不影响。
 * 页面里不需要任何 /api 请求：卡库与访客导入的素材都存在浏览器 IndexedDB。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'docs'));
const PUBLIC = path.join(ROOT, 'public');
const SEED = path.join(ROOT, 'seed');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

function countFiles(dir) {
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    n += entry.isDirectory() ? countFiles(full) : 1;
  }
  return n;
}

console.log(`\n[build-site] 准备 ${path.relative(ROOT, OUT) || OUT}`);

if (OUT === ROOT || OUT === PUBLIC || OUT === SEED) {
  console.error('[build-site] 输出目录不能是项目根目录、public 或 seed');
  process.exit(1);
}

// 只清理本次输出目录；其它目录（尤其是 dist 里用户的数据）一律不碰
rmrf(OUT);
fs.mkdirSync(OUT, { recursive: true });

// 1) 软件本体
fs.cpSync(PUBLIC, OUT, { recursive: true });
console.log('[build-site] public/ -> 静态站');

// 2) 示例牌组：db + media 跟着站点发布（不含任何第三方素材）
if (fs.existsSync(path.join(SEED, 'db.json'))) {
  fs.copyFileSync(path.join(SEED, 'db.json'), path.join(OUT, 'seed-db.json'));
  if (fs.existsSync(path.join(SEED, 'media'))) {
    fs.cpSync(path.join(SEED, 'media'), path.join(OUT, 'media'), { recursive: true });
  }
  console.log(`[build-site] 示例牌组已附带：${countFiles(path.join(OUT, 'media'))} 个素材`);
} else {
  console.warn('[build-site] 未找到 seed/db.json，静态站将没有示例牌组');
}

// 3) 打开静态模式（index.html 里的模块脚本之前）
const indexPath = path.join(OUT, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
const marker = '<script>window.__KARUTA_STATIC__ = true;</script>';
if (!html.includes('__KARUTA_STATIC__')) {
  const anchor = '<script type="module"';
  if (!html.includes(anchor)) {
    console.error('[build-site] index.html 里找不到模块脚本标签');
    process.exit(1);
  }
  html = html.replace(anchor, `${marker}\n  ${anchor}`);
}
fs.writeFileSync(indexPath, html);
console.log('[build-site] 已注入静态模式标记（window.__KARUTA_STATIC__）');

// 4) 禁止 GitHub Pages 走 Jekyll（否则下划线开头的文件会被忽略）
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

const mb = dirSize(OUT) / 1024 / 1024;
console.log(`[build-site] 完成 v${pkg.version}：${countFiles(OUT)} 个文件，${mb.toFixed(2)} MB`);
console.log(`[build-site] 目录：${OUT}`);
console.log('[build-site] GitHub Pages：仓库 Settings → Pages → Source 选 main /docs，');
console.log('[build-site] 得到 https://<你的用户名>.github.io/karuta-controller/');

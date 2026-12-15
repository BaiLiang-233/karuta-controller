#!/usr/bin/env node
/**
 * 生成「测试分发包」。
 *
 * 特征：
 *   - 自带 Node 运行时（node/node.exe），测试员解压双击即可；
 *   - 不含任何卡牌、素材与 seed/ 示例牌库，首次启动自动建空卡库；
 *   - 软件与数据分离：app/ 是软件本体，data/ 是运行时数据。
 *   - 构建只清理「本次同名版本」；其它版本的目录与其中的 data/ 一律保留。
 *     同一版本重建时，若非空 data/ 会被自动备份到 dist/_backup/。
 *     `node tools/build.mjs --prune` 才会清理旧版本（清理前同样先备份数据）。
 *
 * 用法：
 *   node tools/build.mjs
 *   node tools/build.mjs --no-node     # 不内置 Node（仅 0.4 MB）
 *
 * 产物：dist/karuta-controller-v<版本>-test/ 以及同名 zip。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const WITH_NODE = !process.argv.includes('--no-node');

const DIST = process.env.BUILD_DIST
  ? path.resolve(process.env.BUILD_DIST)
  : path.join(ROOT, 'dist');
const NAME = `karuta-controller-v${VERSION}-test`;
const OUT = path.join(DIST, NAME);
const ZIP = path.join(DIST, `${NAME}.zip`);

/** 只带运行时需要的东西，测试脚本、截图、示例牌库都不进包 */
const RUNTIME_FILES = ['server.mjs', 'package.json', 'README.md'];

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** 只清 dist 里的子项，避免对 dist 目录本身 rm 时被外部占用卡住 */

/* ---------------- 安全清理：不碰别的版本，也不删别人的数据 ---------------- */

const BACKUP_DIR = path.join(DIST, '_backup');
const PRUNE = process.argv.includes('--prune');

function dataCardCount(dir) {
  try {
    const db = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
    return Array.isArray(db.cards) ? db.cards.length : 0;
  } catch {
    return 0;
  }
}

/** 删除前把 data/ 里的卡库备份到 dist/_backup/，返回备份信息 */
function backupData(target) {
  const dataDir = path.join(target, 'data');
  const cards = dataCardCount(dataDir);
  if (!fs.existsSync(dataDir) || cards === 0) return null;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(BACKUP_DIR, `${path.basename(target)}-data-${stamp}`);
  fs.cpSync(dataDir, dest, { recursive: true });
  return { dest, cards };
}

function removeEntry(target) {
  if (!fs.existsSync(target)) return null;
  try {
    if (fs.statSync(target).isDirectory()) {
      const kept = backupData(target);
      rmrf(target);
      return { removed: true, kept };
    }
    fs.rmSync(target, { force: true });
    return { removed: true, kept: null };
  } catch (err) {
    return { removed: false, error: err.message };
  }
}

/** 构建前只清理「本次要生成的那个版本」；其他版本一律保留 */
function cleanTargets() {
  const warnings = [];
  const backups = [];
  for (const entry of [OUT, ZIP]) {
    const result = removeEntry(entry);
    if (result && result.kept) backups.push(result.kept);
    if (result && !result.removed) warnings.push(`${entry}（被占用：${result.error}）`);
  }
  if (PRUNE && fs.existsSync(DIST)) {
    for (const entry of fs.readdirSync(DIST)) {
      const full = path.join(DIST, entry);
      if (full === OUT || full === ZIP || entry === '_backup') continue;
      if (!/^karuta-controller-v.+\.(zip|test)$/.test(entry)) continue;
      const result = removeEntry(full);
      if (result && result.kept) backups.push(result.kept);
      if (result && result.removed) console.log(`[build] --prune 已删除旧版本：${entry}`);
    }
  }
  return { warnings, backups };
}

function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true });
}

function banner(text) {
  console.log(`\n[build] ${text}`);
}

/* ---------------- 目录 ---------------- */

banner(`准备 dist/${NAME}`);
const { warnings, backups } = cleanTargets();
for (const warning of warnings) {
  console.warn(`[build] 无法清理：${warning}`);
  console.warn('[build] 如果旧包正在运行，先关掉它的窗口再重跑。');
}
for (const backup of backups) {
  console.warn(`[build] 旧包里有 ${backup.cards} 张卡的数据，已备份到：${backup.dest}`);
}
fs.mkdirSync(OUT, { recursive: true });

const appDir = path.join(OUT, 'app');
fs.mkdirSync(appDir, { recursive: true });

for (const file of RUNTIME_FILES) {
  fs.copyFileSync(path.join(ROOT, file), path.join(appDir, file));
}
copyTree(path.join(ROOT, 'public'), path.join(appDir, 'public'));

banner(`运行时文件：${RUNTIME_FILES.length + 1} 项`);

/* ---------------- Node 运行时 ---------------- */

if (WITH_NODE) {
  const nodeDir = path.join(OUT, 'node');
  fs.mkdirSync(nodeDir, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(nodeDir, 'node.exe'));
  const license = path.join(ROOT, 'tools', 'build', 'node-LICENSE.txt');
  if (fs.existsSync(license)) {
    fs.copyFileSync(license, path.join(nodeDir, 'LICENSE.txt'));
  }
  banner(`内置 Node ${process.version}（${(fs.statSync(process.execPath).size / 1048576).toFixed(1)} MB）`);
}

/* ---------------- 启动脚本 ---------------- */

const startCmd = `@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "APP_ROOT=%~dp0"
set "APP_DIR=%APP_ROOT%app"
set "DATA_DIR=%APP_ROOT%data"
set "NODE_EXE=%APP_ROOT%node\\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

set "APP_PORT=4780"
if not "%PORT%"=="" set "APP_PORT=%PORT%"
set "ALT_TRY="

:port_ready
set "PORT=%APP_PORT%"
set "APP_URL=http://127.0.0.1:%APP_PORT%"

echo.
echo  Karuta Controller V${VERSION}  ^(test build^)
echo  ---------------------------------
echo  URL : %APP_URL%
echo  Data: %DATA_DIR%
echo.

rem 端口上已经有服务时不能直接打开：那可能是别的实例，数据不是这个包的
curl.exe -s -f "%APP_URL%/api/health" -o "%TEMP%\\karuta-health.json" >nul 2>nul
if errorlevel 1 goto :start_server

echo  [karuta] Port %APP_PORT% already has a running service.
echo  [karuta] If you open it, you will see THAT instance's data ^(not this package's^).
echo.
type "%TEMP%\\karuta-health.json" 2>nul
echo.
echo    1^) Open the existing service
echo    2^) Start this package on port 4781 instead
echo.
if "%ALT_TRY%"=="1" (
  echo  [karuta] Port 4781 is busy too. Close the other window, or run:  set PORT=xxxx  then start.cmd
  echo.
  pause
  exit /b 1
)
choice /c 12 /n /m "Choose [1/2]: "
if errorlevel 2 goto :use_alt_port
start "" "%APP_URL%"
echo.
echo  Press any key to close this window.
pause
exit /b 0

:use_alt_port
set "APP_PORT=4781"
set "ALT_TRY=1"
goto :port_ready

:start_server
if not exist "%NODE_EXE%" (
  where node >nul 2>nul
  if errorlevel 1 (
    echo.
    echo  [karuta] Node.js runtime was not found.
    echo  Keep the "node" folder next to this file, or install Node.js 20+.
    echo.
    pause
    exit /b 1
  )
  set "NODE_EXE=node"
)

echo  [karuta] Starting local server from THIS package...
echo  [karuta] Keep this window open while testing.
echo.

if not "%KARUTA_NO_BROWSER%"=="1" start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process '%APP_URL%'"
"%NODE_EXE%" "%APP_DIR%\\server.mjs"

echo.
echo  [karuta] Server stopped.
pause
`;

fs.writeFileSync(path.join(OUT, 'start.cmd'), startCmd.replace(/\r?\n/g, '\r\n'), 'utf8');

/* ---------------- 测试说明 ---------------- */

const readme = `# 歌牌控制器 · 测试版 V${VERSION}

这是一个**独立测试包**：不含任何卡牌，也不含开发者的牌组与素材。首次启动会创建一个空牌库。

## 启动

1. 解压整个文件夹（**不要**只解压 app 子目录）
2. 双击 **start.cmd**
3. 浏览器会自动打开 http://127.0.0.1:4780
4. 关闭那个黑色窗口 = 停止服务

> 包内已自带 Node 运行时，不需要另外安装任何东西。系统要求 Windows 10 / 11。

### 打开后发现有卡牌 / 不是这个包？

说明 4780 端口上已经有一个别的实例在运行（可能是上一版、开发版，或另一个测试包）。启动脚本探测到服务后不会强行接管，而是让你选：

- 选 **1**：打开正在运行的那个服务（看到的是它的数据）
- 选 **2**：改用 **4781** 端口启动本包（数据仍写在本包的 \`data/\`）

所以如果一打开就看到一堆卡牌，先关掉那个黑窗口，重新双击 \`start.cmd\` 并选择 2；或者先关掉占用 4780 的窗口再启动。

## 目录结构（软件与数据分离）

\`\`\`
start.cmd        启动脚本
app/             软件本体（升级时只替换这个目录）
data/            你的数据（首次启动自动创建）
node/            自带的 Node 运行时
\`\`\`

- \`data/db.json\` 是卡库，\`data/media/\` 是图片与音频。
- **每个版本的包各自带一个 \`data/\`，版本之间互不相通。** 换新版本时，把旧包整个 \`data/\`
  复制到新包目录下（或先删掉新包的 \`data/\` 再放旧的），卡牌和素材就带过去了。
- 备份、迁移、上报问题，只需要打包 \`data/\` 目录。

## 换端口 / 换数据目录

\`\`\`bat
set PORT=4781
start.cmd
\`\`\`

\`DATA_DIR\` 同理，可以指向别的目录。

## 快速上手

1. **牌库** → 新建卡牌，或「批量导入」：音频文件建音频卡、图片建人物卡。
2. **编辑器**里给卡牌连「映出」关系，并挂上读咏音频。
3. **读卡模块**读取一张终端卡（终端卡 = 至少一条映入、没有映出）。
4. **对局配置**确认牌堆、玩家与管理员，开始游戏。
5. 详细说明见 \`app/README.md\`。

## 反馈问题时请附上

- 你做了什么（点哪里、什么顺序）
- 期望看到什么、实际看到什么
- 有报错就把黑窗口里的文字截图；能复现的话备注一下
- 必要时打包 \`data/\` 目录（注意里面可能有你自己的素材）

## 这一版的重点测试点

- 管理员不参与对局：不计分、判定栏里没有管理员、终局排名不出现管理员
- 开局人数：无管理员至少 2 位玩家；有管理员至少 1 管理员 + 2 玩家
- 音频卡连了映出之后，牌面会借用对方卡图，并压暗、改用墨线边框
- 批量导入：多选文件或直接选文件夹，命名与失败汇总
`;

fs.writeFileSync(path.join(OUT, '测试说明.md'), readme, 'utf8');

/* ---------------- 更新公告（如果有） ---------------- */

const announce = path.join(ROOT, '..', `歌牌控制器【更新至V${VERSION}】.docx`);
if (fs.existsSync(announce)) {
  fs.copyFileSync(announce, path.join(OUT, '更新公告.docx'));
  banner('已附上更新公告.docx');
}

/* ---------------- 打包 ---------------- */

banner('压缩……');
rmrf(ZIP);
let zipped = false;
try {
  // Windows 10+ 自带 bsdtar，压缩 zip 比 Compress-Archive 快很多
  execFileSync('tar', ['-a', '-c', '-f', ZIP, '-C', DIST, NAME], { stdio: 'inherit' });
  zipped = true;
} catch {
  banner('tar 不可用，改用 Compress-Archive');
}
if (!zipped) {
  execFileSync('powershell', [
    '-NoProfile', '-Command',
    `Compress-Archive -Path '${OUT}\\*' -DestinationPath '${ZIP}' -Force`,
  ], { stdio: 'inherit' });
}

/* ---------------- 汇总 ---------------- */

function dirSize(dir) {
  let sum = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    sum += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return sum;
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;
console.log(`
[build] 完成
  目录: ${OUT}
  zip : ${ZIP}
  解压后: ${mb(dirSize(OUT))}
  zip大小: ${mb(fs.statSync(ZIP).size)}
  卡牌: 0（不含 seed/，首次启动创建空卡库）
  Node: ${WITH_NODE ? `内置 ${process.version}` : '未内置（需要系统 Node 20+）'}
`);

import { init, state } from './store.js';
import { STATIC_MODE } from './api.js';
import { renderLibrary } from './library.js';
import { renderEditor, cleanupEditor } from './editor.js';
import { renderReader, cleanupReader } from './reader.js';
import { renderConfig } from './config.js';
import { renderGame, cleanupGame, abortGame, isGameActive, gameSnapshot } from './game.js';
import { confirmDialog, toast } from './ui.js';
import { isSoundEnabled, setSoundEnabled, sfx } from './sound.js';

const VIEWS = ['library', 'editor', 'reader', 'config', 'table'];
let currentView = 'loading';

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [name, param] = raw.split('/');
  if (!VIEWS.includes(name)) return { name: 'library', param: '' };
  return { name, param: decodeURIComponent(param || '') };
}

function setNav(name) {
  document.querySelectorAll('[data-nav]').forEach((link) => {
    link.classList.toggle('is-active', link.dataset.nav === name);
  });
}

async function renderView() {
  const view = document.getElementById('view');
  if (!view) return;
  const { name, param } = parseRoute();

  // 离开对局：浏览器后退等无法自定义确认的路径，直接结束本局。
  if (currentView === 'table' && name !== 'table') {
    if (isGameActive()) {
      abortGame();
      toast('已离开对局，本局进度未保存', { kind: 'info' });
    } else {
      cleanupGame();
    }
  }
  if (currentView === 'editor' && name !== 'editor') cleanupEditor();
  if (currentView === 'reader' && name !== 'reader') cleanupReader();

  document.body.dataset.view = name;
  setNav(name);
  currentView = name;
  window.scrollTo(0, 0);

  switch (name) {
    case 'editor':
      if (param) renderEditor(view, param);
      else {
        location.replace('#/library');
        return;
      }
      break;
    case 'reader':
      renderReader(view);
      break;
    case 'config':
      renderConfig(view);
      break;
    case 'table':
      renderGame(view);
      break;
    case 'library':
    default:
      renderLibrary(view);
      break;
  }
  view.focus({ preventScroll: true });
}

function showBootError(error) {
  const view = document.getElementById('view');
  document.body.dataset.view = 'error';
  view.innerHTML = `
    <div class="boot boot--error">
      <div class="boot-mark">!</div>
      <h1>牌库没有打开</h1>
      <p>${error.message || '无法连接本地服务'}</p>
      <p class="boot-hint">${STATIC_MODE
        ? '浏览器本地存储不可用。若在无痕 / 隐私窗口，请换普通窗口重试。'
        : '请确认已在项目目录运行 <code>node server.mjs</code>，然后刷新页面。'}</p>
      <button class="btn btn--primary" type="button" onclick="location.reload()">重新加载</button>
    </div>
  `;
}

function paintSoundButton() {
  const btn = document.getElementById('btnSound');
  if (!btn) return;
  const on = isSoundEnabled();
  btn.classList.toggle('is-off', !on);
  btn.innerHTML = `<span>${on ? '♪' : '×'}</span>`;
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? '界面音效：开' : '界面音效：关';
}

function guardNav() {
  const nav = document.getElementById('nav');
  const brand = document.querySelector('.brand');
  const handle = async (event) => {
    const link = event.currentTarget === brand ? brand : event.target.closest('a[data-nav]');
    if (!link) return;
    const target = link.getAttribute('href');
    if (!target) return;
    if (currentView === 'table' && isGameActive() && target !== '#/table') {
      event.preventDefault();
      const ok = await confirmDialog({
        title: '离开对局？',
        message: '当前对局尚未结束，本局进度不会保存。',
        confirmLabel: '离开',
        danger: true,
      });
      if (!ok) return;
      abortGame();
      location.hash = target;
    }
  };
  nav?.addEventListener('click', handle);
  brand?.addEventListener('click', handle);
}

async function boot() {
  paintSoundButton();
  document.getElementById('btnSound')?.addEventListener('click', () => {
    const next = !isSoundEnabled();
    setSoundEnabled(next);
    paintSoundButton();
    if (next) sfx.click();
  });

  try {
    await init();
    document.getElementById('connDot')?.classList.add('is-ok');
    document.getElementById('connText').textContent = STATIC_MODE ? '浏览器本地' : '本地运行';
  } catch (error) {
    document.getElementById('connDot')?.classList.add('is-error');
    document.getElementById('connText').textContent = '连接失败';
    showBootError(error);
    return;
  }

  await renderView();
  window.addEventListener('hashchange', renderView);
  guardNav();

  window.addEventListener('beforeunload', (event) => {
    if (state.saving || state.pending) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

window.__karuta = {
  state,
  game: {
    snapshot: gameSnapshot,
  },
  navigate: (hash) => { location.hash = hash; },
};

window.addEventListener('unhandledrejection', (event) => {
  console.error(event.reason);
});

boot();

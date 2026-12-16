import { TYPE_META, typeOf, getCard, incoming } from './store.js';
import { esc } from './ui.js';

/* ------------------------------------------------------------------ */
/* 默认牌面（未导入卡图时）                                            */
/* ------------------------------------------------------------------ */

const DEFAULT_ART = {
  character: `
    <svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="300" height="400" fill="#e8dfca"/>
      <circle cx="222" cy="92" r="62" fill="#c63a2b"/>
      <path d="M0 330 L300 250 L300 400 L0 400 Z" fill="#171512"/>
      <g stroke="#171512" stroke-width="18" stroke-linecap="square" fill="none">
        <circle cx="145" cy="116" r="30" fill="#171512" stroke="none"/>
        <path d="M138 150 L114 238"/>
        <path d="M120 188 L48 158"/>
        <path d="M120 198 L212 226"/>
        <path d="M114 238 L72 330"/>
        <path d="M114 238 L172 322"/>
      </g>
      <rect x="24" y="24" width="40" height="40" fill="#171512"/>
    </svg>`,
  audio: `
    <svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="300" height="400" fill="#171512"/>
      <rect x="0" y="0" width="300" height="120" fill="#c63a2b"/>
      <g fill="#efe6d5">
        <circle cx="92" cy="300" r="34"/>
        <circle cx="218" cy="272" r="34"/>
        <rect x="116" y="120" width="18" height="180"/>
        <rect x="242" y="96" width="18" height="176"/>
        <path d="M116 120 L260 96 L260 132 L116 156 Z"/>
      </g>
      <g stroke="#efe6d5" stroke-width="6" fill="none" opacity=".6">
        <path d="M40 200 q20 -28 40 0 t40 0"/>
        <path d="M40 232 q20 -28 40 0 t40 0"/>
      </g>
      <rect x="24" y="24" width="40" height="40" fill="#efe6d5"/>
    </svg>`,
  terminal: `
    <svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="300" height="400" fill="#efe6d5"/>
      <rect x="40" y="52" width="220" height="276" fill="none" stroke="#171512" stroke-width="10"/>
      <rect x="64" y="76" width="172" height="228" fill="#171512"/>
      <path d="M108 150 h84 v100 h-84z" fill="none" stroke="#efe6d5" stroke-width="6"/>
      <path d="M150 118 v70 M126 164 l24 24 24-24" stroke="#c63a2b" stroke-width="12" fill="none"/>
      <rect x="0" y="352" width="300" height="48" fill="#c63a2b"/>
      <g fill="#efe6d5"><rect x="24" y="366" width="18" height="20"/><rect x="52" y="366" width="18" height="20"/></g>
    </svg>`,
  blank: `
    <svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="300" height="400" fill="#efe6d5"/>
      <rect x="40" y="40" width="220" height="320" fill="none" stroke="#171512" stroke-width="4" stroke-dasharray="14 12"/>
      <path d="M150 168 v64 M118 200 h64" stroke="#c63a2b" stroke-width="10"/>
      <rect x="0" y="0" width="300" height="18" fill="#171512"/>
    </svg>`,
  composite: `
    <svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="300" height="400" fill="#efe6d5"/>
      <circle cx="118" cy="160" r="80" fill="#c63a2b"/>
      <rect x="120" y="180" width="130" height="160" fill="#171512"/>
      <circle cx="196" cy="196" r="38" fill="#d8a544"/>
      <path d="M0 320 L300 240 L300 400 L0 400 Z" fill="#2e5c58"/>
      <path d="M40 40 h70 M40 40 v70" stroke="#171512" stroke-width="8"/>
      <path d="M260 40 h-70 M260 40 v70" stroke="#171512" stroke-width="8"/>
    </svg>`,
};

export function defaultArt(type) {
  return DEFAULT_ART[type] || DEFAULT_ART.blank;
}

/* ------------------------------------------------------------------ */
/* 卡图来源                                                            */
/* ------------------------------------------------------------------ */

/**
 * 卡牌实际显示的卡图。
 * - 自己设了卡图就用自己；
 * - 音频卡一旦建立了映出关系，卡图显示为「映出对象」的卡图（V0.2.1）。
 *
 * `derived: true` 表示这张图是借来的：牌面会压暗并强制墨线边框，和原卡区分开。
 *
 * @returns {{image: string, crop: object, derived: boolean}|null} null 表示用类型默认牌面
 */
export function cardArt(card) {
  if (!card) return null;
  if (card.appearance.image) {
    return { image: card.appearance.image, crop: card.appearance.crop, derived: false };
  }
  if (typeOf(card) === 'audio') {
    for (const id of card.links || []) {
      const target = getCard(id);
      if (target?.appearance?.image) {
        return { image: target.appearance.image, crop: target.appearance.crop, derived: true };
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 牌面元素                                                            */
/* ------------------------------------------------------------------ */

function cropVars(crop) {
  const value = crop || { scale: 1, x: 0, y: 0 };
  return `--crop-s:${value.scale};--crop-x:${value.x}%;--crop-y:${value.y}%;`;
}

export function cardEl(card, {
  badge = false,
  coordinate = false,
  className = '',
  lazy = true,
  tilt = 0,
  onClick = null,
  title = '',
} = {}) {
  if (!card) return null;
  const type = typeOf(card);
  const meta = TYPE_META[type];
  const resolved = cardArt(card);
  const derived = resolved?.derived === true;
  // 借用映出对象的卡图时，边框固定墨线，和原卡区分开
  const border = derived ? 'sumi' : (card.appearance.border || 'shu');
  const article = document.createElement('article');
  article.className = `kcard kcard--${type} border-${border} ${derived ? 'kcard--derived' : ''} ${className}`.trim();
  article.dataset.cardId = card.id;
  article.setAttribute('aria-label', `${meta.label}：${card.name}`);
  if (title) article.title = title;
  if (!card.appearance.showName) article.classList.add('kcard--noname');
  if (tilt) article.style.setProperty('--tilt', `${tilt}deg`);

  const art = document.createElement('div');
  art.className = 'kcard-art';
  if (resolved) {
    const img = document.createElement('img');
    img.src = resolved.image;
    img.alt = '';
    img.loading = lazy ? 'lazy' : 'eager';
    img.decoding = 'async';
    img.draggable = false;
    img.style.cssText = cropVars(resolved.crop);
    img.addEventListener('error', () => {
      img.remove();
      art.innerHTML = defaultArt(type);
    });
    art.append(img);
  } else {
    art.innerHTML = defaultArt(type);
  }

  const frame = document.createElement('div');
  frame.className = 'kcard-frame';
  frame.setAttribute('aria-hidden', 'true');

  const name = document.createElement('div');
  name.className = 'kcard-name';
  name.innerHTML = `<b>${esc(card.name)}</b>${card.kana ? `<small>${esc(card.kana)}</small>` : ''}`;

  article.append(art, frame, name);

  if (badge) {
    const tag = document.createElement('span');
    tag.className = `kcard-type kcard-type--${meta.tone}`;
    tag.textContent = meta.short;
    article.append(tag);
  }

  if (coordinate && card.coordinate) {
    const coord = document.createElement('span');
    coord.className = 'kcard-coord';
    coord.textContent = `${card.coordinate.x},${card.coordinate.y}`;
    article.append(coord);
  }

  if (onClick) {
    article.tabIndex = 0;
    article.setAttribute('role', 'button');
    article.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick(card, event);
    });
    article.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onClick(card, event);
      }
    });
  }

  return article;
}

export function cardChip(card, { onClick = null, extra = '', removable = false } = {}) {
  const type = typeOf(card);
  const meta = TYPE_META[type];
  const node = document.createElement('div');
  node.className = 'card-chip';
  node.dataset.cardId = card.id;
  node.innerHTML = `
    <span class="card-chip-thumb"></span>
    <span class="card-chip-copy">
      <b>${esc(card.name)}</b>
      <small>${meta.label}${extra ? ` · ${esc(extra)}` : ''}</small>
    </span>
    ${removable ? '<button class="card-chip-x" type="button" aria-label="移除">×</button>' : ''}
  `;
  const thumb = cardEl(card, { lazy: false, className: 'kcard--chip' });
  node.querySelector('.card-chip-thumb').append(thumb);
  if (onClick) {
    node.classList.add('is-clickable');
    node.addEventListener('click', (event) => {
      if (event.target.closest('.card-chip-x')) return;
      onClick(card, event);
    });
  }
  return node;
}

export function cardName(card) {
  return card ? card.name : '（已删除卡牌）';
}

export function relationSummary(card) {
  const inc = incoming(card.id).length;
  const out = card.links.length;
  return { inc, out, text: `映入 ${inc} · 映出 ${out}` };
}

export function safeCard(id) {
  return getCard(id);
}

/* 供视图使用的类型配色 */
export function typeTone(type) {
  return (TYPE_META[type] || TYPE_META.blank).tone;
}

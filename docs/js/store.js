import { api } from './api.js';
import { toast, uid } from './ui.js';

/* ------------------------------------------------------------------ */
/* 类型定义                                                            */
/* ------------------------------------------------------------------ */

export const TYPE_META = {
  blank: { label: '空白卡', short: '空白', en: 'BLANK', tone: 'blank', rule: '无映入，无映出' },
  audio: { label: '音频卡', short: '音频', en: 'AUDIO', tone: 'audio', rule: '无映入，至少一个映出' },
  character: { label: '人物卡', short: '人物', en: 'CHARACTER', tone: 'character', rule: '至少一个映入，至少一个映出' },
  composite: { label: '复合卡', short: '复合', en: 'COMPOSITE', tone: 'composite', rule: '其他情况（手动指定）' },
  terminal: { label: '终端卡', short: '终端', en: 'TERMINAL', tone: 'terminal', rule: '至少一个映入，无映出' },
};

export const TYPE_ORDER = ['blank', 'audio', 'character', 'composite', 'terminal'];

/**
 * 「发动映出」时的默认目标类型限制。
 * 空白卡 → 任意卡；复合卡规范未定义，暂不限制。
 */
export const MAPPING_RULES = {
  blank: TYPE_ORDER.slice(),
  audio: ['blank', 'character', 'terminal'],
  character: ['blank', 'terminal'],
  terminal: ['blank', 'terminal'],
  composite: TYPE_ORDER.slice(),
};

export function allowedTargetTypes(cardOrType, cards = state.cards) {
  const type = typeof cardOrType === 'string' ? cardOrType : typeOf(cardOrType, cards);
  return MAPPING_RULES[type] || TYPE_ORDER.slice();
}

export function isMappingAllowed(source, target, cards = state.cards) {
  return allowedTargetTypes(source, cards).includes(typeOf(target, cards));
}

export function mappingRuleLabel(source, cards = state.cards) {
  const allowed = allowedTargetTypes(source, cards);
  if (allowed.length >= TYPE_ORDER.length) return '任意卡';
  return allowed.map((type) => TYPE_META[type].label).join(' / ');
}

const DEFAULT_SETTINGS = { roundSeconds: 25 };

function nowISO() {
  return new Date().toISOString();
}

function normalizeCrop(crop) {
  const raw = crop && typeof crop === 'object' ? crop : {};
  const scale = Math.min(2.5, Math.max(1, Number(raw.scale) || 1));
  const limit = (scale - 1) * 50;
  return {
    scale,
    x: Math.min(limit, Math.max(-limit, Number(raw.x) || 0)),
    y: Math.min(limit, Math.max(-limit, Number(raw.y) || 0)),
  };
}

export function normalizeCard(raw = {}) {
  const id = typeof raw.id === 'string' && raw.id ? raw.id : uid('card');
  const links = Array.isArray(raw.links)
    ? [...new Set(raw.links.filter((x) => typeof x === 'string' && x && x !== id))]
    : [];
  const ext = Array.isArray(raw.ext)
    ? raw.ext.filter((x) => x && typeof x === 'object' && x.url).map((x) => ({
      id: x.id || uid('ext'),
      kind: x.kind || 'audio',
      name: x.name || '未命名文件',
      url: x.url,
      mime: x.mime || '',
      size: Number(x.size) || 0,
      durationMs: Number(x.durationMs) || 0,
      startMs: Number(x.startMs) || 0,
      note: x.note || '',
    }))
    : [];
  const appearance = raw.appearance && typeof raw.appearance === 'object' ? raw.appearance : {};
  const coordinate = raw.coordinate && typeof raw.coordinate === 'object'
    && Number.isFinite(Number(raw.coordinate.x)) && Number.isFinite(Number(raw.coordinate.y))
    ? { x: Number(raw.coordinate.x), y: Number(raw.coordinate.y) }
    : null;
  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : '未命名卡牌',
    kana: typeof raw.kana === 'string' ? raw.kana : '',
    note: typeof raw.note === 'string' ? raw.note : '',
    typeOverride: TYPE_META[raw.typeOverride] ? raw.typeOverride : null,
    coordinate,
    appearance: {
      image: typeof appearance.image === 'string' && appearance.image ? appearance.image : null,
      border: ['shu', 'sumi', 'kiri', 'none'].includes(appearance.border) ? appearance.border : 'shu',
      showName: appearance.showName !== false,
      crop: normalizeCrop(appearance.crop),
    },
    links,
    ext,
    createdAt: raw.createdAt || nowISO(),
    updatedAt: raw.updatedAt || nowISO(),
  };
}

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

export const state = {
  cards: [],
  settings: { ...DEFAULT_SETTINGS },
  loaded: false,
  loadError: null,
  saving: false,
  savedAt: null,
  saveError: null,
  pending: false,
  revision: 0,
};

const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(reason = 'change') {
  for (const fn of [...listeners]) {
    try {
      fn(reason);
    } catch (err) {
      console.error('[store] subscriber error', err);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 查询                                                                */
/* ------------------------------------------------------------------ */

export function getCard(id) {
  return state.cards.find((card) => card.id === id) || null;
}

export function incoming(cardId, cards = state.cards) {
  return cards.filter((card) => card.links.includes(cardId));
}

export function outgoing(card, cards = state.cards) {
  const map = new Map(cards.map((item) => [item.id, item]));
  return card.links.map((id) => map.get(id)).filter(Boolean);
}

export function deriveType(card, cards = state.cards) {
  const out = card.links.length;
  const inc = incoming(card.id, cards).length;
  if (out === 0 && inc === 0) return 'blank';
  if (out > 0 && inc === 0) return 'audio';
  if (out > 0 && inc > 0) return 'character';
  return 'terminal';
}

export function typeOf(card, cards = state.cards) {
  if (card.typeOverride && TYPE_META[card.typeOverride]) return card.typeOverride;
  return deriveType(card, cards);
}

export function typeMeta(card, cards = state.cards) {
  return TYPE_META[typeOf(card, cards)];
}

export function audioExts(card) {
  return (card?.ext || []).filter((ext) => ext.kind === 'audio' && ext.url);
}

/** 一张卡作为「答案」时，可以播放的读咏：来自它的一级映入卡牌挂载的音频 */
export function hintAudios(card, cards = state.cards) {
  const list = [];
  for (const source of incoming(card.id, cards)) {
    for (const ext of audioExts(source)) {
      list.push({ card: source, ext });
    }
  }
  return list;
}

export function hasHint(card, cards = state.cards) {
  return hintAudios(card, cards).length > 0;
}

export function terminalCards(cards = state.cards) {
  return cards.filter((card) => typeOf(card, cards) === 'terminal');
}

export function poolFromTerminals(terminalIds, cards = state.cards) {
  const terminals = terminalIds.map((id) => getCard(id)).filter(Boolean);
  const seen = new Set();
  const pool = [];
  let total = 0;
  for (const terminal of terminals) {
    for (const card of incoming(terminal.id, cards)) {
      total += 1;
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      pool.push(card);
    }
  }
  return { terminals, pool, total, duplicates: total - pool.length };
}

export function stats(cards = state.cards) {
  const byType = { blank: 0, audio: 0, character: 0, composite: 0, terminal: 0 };
  let links = 0;
  let audio = 0;
  for (const card of cards) {
    byType[typeOf(card, cards)] += 1;
    links += card.links.length;
    audio += audioExts(card).length;
  }
  return { total: cards.length, byType, links, audio };
}

/* ------------------------------------------------------------------ */
/* 修改                                                                */
/* ------------------------------------------------------------------ */

export function makeCard(partial = {}) {
  const stamp = nowISO();
  return normalizeCard({
    id: uid('card'),
    name: '未命名卡牌',
    kana: '',
    note: '',
    appearance: { image: null, border: 'shu', showName: true, crop: { scale: 1, x: 0, y: 0 } },
    links: [],
    ext: [],
    createdAt: stamp,
    updatedAt: stamp,
    ...partial,
  });
}

export function createCard(partial = {}) {
  const card = makeCard(partial);
  state.cards.unshift(card);
  state.revision += 1;
  emit('cards');
  scheduleSave();
  return card;
}

/** 批量加入卡牌（导入卡包等），返回规范化后的卡牌 */
export function addCards(cards) {
  if (!Array.isArray(cards) || !cards.length) return [];
  const normalized = cards.map(normalizeCard);
  state.cards.unshift(...normalized);
  state.revision += 1;
  emit('cards');
  scheduleSave();
  return normalized;
}

export function duplicateCard(id) {
  const source = getCard(id);
  if (!source) return null;
  const copy = normalizeCard(structuredClone(source));
  copy.id = uid('card');
  copy.name = `${source.name} · 副本`;
  copy.createdAt = nowISO();
  copy.updatedAt = nowISO();
  const index = state.cards.findIndex((card) => card.id === id);
  state.cards.splice(index + 1, 0, copy);
  state.revision += 1;
  emit('cards');
  scheduleSave();
  return copy;
}

export function deleteCard(id) {
  const index = state.cards.findIndex((card) => card.id === id);
  if (index < 0) return;
  state.cards.splice(index, 1);
  for (const card of state.cards) {
    const before = card.links.length;
    card.links = card.links.filter((target) => target !== id);
    if (card.links.length !== before) card.updatedAt = nowISO();
  }
  state.revision += 1;
  emit('cards');
  scheduleSave();
}

/** 编辑器里直接修改卡牌对象后调用，负责时间戳、广播与保存 */
export function touchCard(card, { silent = false } = {}) {
  if (!card) return;
  card.updatedAt = nowISO();
  state.revision += 1;
  if (!silent) emit('cards');
  scheduleSave();
}

export function addLink(fromId, toId) {
  const from = getCard(fromId);
  const to = getCard(toId);
  if (!from || !to || fromId === toId) return false;
  if (from.links.includes(toId)) return false;
  from.links.push(toId);
  touchCard(from);
  return true;
}

export function removeLink(fromId, toId) {
  const from = getCard(fromId);
  if (!from) return;
  from.links = from.links.filter((id) => id !== toId);
  touchCard(from);
}

/* ------------------------------------------------------------------ */
/* 持久化                                                              */
/* ------------------------------------------------------------------ */

let saveTimer = null;
let savePromise = null;

function payload() {
  return {
    version: 1,
    app: 'karuta-controller',
    settings: state.settings,
    cards: state.cards,
  };
}

export async function flushSave() {
  if (!state.loaded) return;
  if (!state.pending && !savePromise) return;
  if (savePromise) {
    state.pending = true;
    return savePromise;
  }
  clearTimeout(saveTimer);
  saveTimer = null;
  state.pending = false;
  state.saving = true;
  state.saveError = null;
  emit('save');
  savePromise = api
    .saveLibrary(payload())
    .then(() => {
      state.savedAt = new Date();
      state.saveError = null;
    })
    .catch((err) => {
      state.saveError = err.message;
      toast(err.message, { kind: 'error', title: '保存失败' });
    })
    .finally(() => {
      state.saving = false;
      savePromise = null;
      emit('save');
      if (state.pending) flushSave();
    });
  return savePromise;
}

export function scheduleSave(delay = 380) {
  if (!state.loaded) return;
  state.pending = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { flushSave(); }, delay);
  emit('save');
}

export async function init() {
  try {
    const db = await api.getLibrary();
    const cards = Array.isArray(db?.cards) ? db.cards.map(normalizeCard) : [];
    const seen = new Set();
    state.cards = cards.filter((card) => {
      if (seen.has(card.id)) return false;
      seen.add(card.id);
      return true;
    });
    state.settings = { ...DEFAULT_SETTINGS, ...(db?.settings || {}) };
    state.settings.roundSeconds = Math.min(120, Math.max(5, Number(state.settings.roundSeconds) || 25));
    state.loaded = true;
    state.loadError = null;
    emit('load');
  } catch (err) {
    state.loaded = true;
    state.loadError = err.message;
    emit('load');
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* 跨页面暂存                                                          */
/* ------------------------------------------------------------------ */

const PENDING_KEY = 'karuta.pendingTerminals';

export function setPendingTerminals(ids) {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(ids));
  } catch { /* ignore */ }
}

export function takePendingTerminals() {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function saveConfigDraft(config) {
  try {
    localStorage.setItem('karuta.configDraft', JSON.stringify(config));
  } catch { /* ignore */ }
}

export function loadConfigDraft() {
  try {
    const raw = localStorage.getItem('karuta.configDraft');
    if (!raw) return null;
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

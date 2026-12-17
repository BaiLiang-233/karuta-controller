import {
  state, terminalCards, incoming, poolFromTerminals, hintAudios, typeOf,
  TYPE_META, takePendingTerminals, saveConfigDraft, loadConfigDraft, getCard,
} from './store.js';
import { cardEl } from './card.js';
import { esc, toast, emptyState, icon, clamp, uid } from './ui.js';
import { beginGame } from './game.js';

const ROLES = { player: '玩家', admin: '管理员' };

function loadDraft() {
  const draft = loadConfigDraft() || {};
  const validTerminalIds = new Set(terminalCards().map((card) => card.id));
  const pending = takePendingTerminals().filter((id) => validTerminalIds.has(id));
  const ids = [...new Set([...(Array.isArray(draft.terminals) ? draft.terminals : []), ...pending])]
    .filter((id) => validTerminalIds.has(id));
  const players = Array.isArray(draft.players) && draft.players.length
    ? draft.players.slice(0, 8).map((p) => ({
      id: p.id || uid('p'),
      name: String(p.name || '玩家').slice(0, 16),
      role: p.role === 'admin' ? 'admin' : 'player',
    }))
    : [
      { id: uid('p'), name: '玩家 1', role: 'player' },
      { id: uid('p'), name: '玩家 2', role: 'player' },
    ];
  return {
    terminals: ids,
    players,
    seconds: clamp(Number(draft.seconds) || state.settings.roundSeconds || 25, 5, 120),
  };
}

export function renderConfig(view) {
  const draft = loadDraft();
  const cfg = {
    terminals: draft.terminals,
    players: draft.players,
    seconds: draft.seconds,
  };
  let poolData = { terminals: [], pool: [], total: 0, duplicates: 0 };

  function persist() {
    saveConfigDraft({
      terminals: cfg.terminals,
      players: cfg.players.map(({ name, role }) => ({ name, role })),
      seconds: cfg.seconds,
    });
  }

  function refreshPool() {
    poolData = poolFromTerminals(cfg.terminals);
    const valid = poolData.pool.filter((card) => hintAudios(card).length > 0);
    const invalid = poolData.pool.filter((card) => hintAudios(card).length === 0);
    cfg.valid = valid;
    cfg.invalid = invalid;
    paintPool();
    paintSummary();
    persist();
  }

  view.innerHTML = `
    <div class="page page--config">
      <header class="page-head">
        <div class="page-kicker"><span class="kicker-square"></span>GAME SETUP / 对局配置</div>
        <div class="page-title-row">
          <div class="page-title-main">
            <h1>开局准备<span class="title-sup">SET</span></h1>
            <p class="page-lede">导入终端卡、确认桌面牌堆、配置玩家与回合时长。<br/>系统会按初始牌堆数量自动铺设桌面点位。</p>
          </div>
          <div class="page-actions">
            <a class="btn btn--ghost" href="#/reader">${icon('scan')}去读卡</a>
          </div>
        </div>
      </header>

      <div class="config-grid">
        <div class="config-steps">
          <section class="config-step" id="stepTerminals">
            <header class="step-head">
              <span class="step-no">01</span>
              <div><h2>从牌库导入终端卡</h2><p>读取终端卡，取出它的一级映入卡牌。</p></div>
              <span class="step-state" id="terminalState"></span>
            </header>
            <div class="step-body" id="terminalBody"></div>
          </section>

          <section class="config-step" id="stepPool">
            <header class="step-head">
              <span class="step-no">02</span>
              <div><h2>桌面牌堆</h2><p>终端卡的一级映入卡牌会去重后实体化。</p></div>
              <span class="step-state" id="poolState"></span>
            </header>
            <div class="step-body" id="poolBody"></div>
          </section>

          <section class="config-step" id="stepPlayers">
            <header class="step-head">
              <span class="step-no">03</span>
              <div><h2>玩家</h2><p>设置姓名与角色；管理员可代替系统操作。</p></div>
              <span class="step-state" id="playerState"></span>
            </header>
            <div class="step-body" id="playerBody"></div>
          </section>

          <section class="config-step" id="stepParams">
            <header class="step-head">
              <span class="step-no">04</span>
              <div><h2>回合参数</h2><p>每回合持续时间决定玩家听读咏与抢牌的时间。</p></div>
              <span class="step-state" id="paramState">${cfg.seconds} 秒</span>
            </header>
            <div class="step-body">
              <div class="param-row">
                <label class="field field--inline">
                  <span>每回合持续时间</span>
                  <span class="seconds-input">
                    <input type="number" id="secondsInput" min="5" max="120" step="1" value="${cfg.seconds}" />
                    <b>秒</b>
                  </span>
                </label>
                <div class="preset-row">
                  ${[15, 25, 45, 60].map((n) => `<button class="preset ${cfg.seconds === n ? 'is-active' : ''}" data-seconds="${n}" type="button">${n}s</button>`).join('')}
                </div>
              </div>
              <div class="param-notes">
                <span>${icon('clock')}回合结束即判定：抢对得 1 分；抢错本轮锁定（下一回合恢复）；无人抢到进入除外区。</span>
                <span>${icon('flag')}终局条件：桌面上的卡牌只剩 1 张。</span>
              </div>
            </div>
          </section>
        </div>

        <aside class="config-summary" id="summary"></aside>
      </div>
    </div>
  `;

  /* ---------------- 终端卡 ---------------- */

  function paintTerminals() {
    const body = view.querySelector('#terminalBody');
    const all = terminalCards();
    if (!all.length) {
      body.innerHTML = emptyState({
        title: '牌库里还没有终端卡',
        text: '终端卡需要至少一条映入关系、且没有映出关系。',
        action: '<a class="btn btn--primary" href="#/library">去牌库建卡</a>',
      });
      return;
    }
    body.innerHTML = `
      <div class="terminal-picker">
        ${all.map((card) => `
          <button type="button" class="terminal-choice ${cfg.terminals.includes(card.id) ? 'is-selected' : ''}" data-choice="${esc(card.id)}">
            <span class="terminal-choice-card"></span>
            <span class="terminal-choice-copy">
              <b>${esc(card.name)}</b>
              <small>${incoming(card.id).length} 张一级映入</small>
              <i class="terminal-check">${icon('check')}</i>
            </span>
          </button>
        `).join('')}
      </div>
      <p class="step-note">${icon('info')}可以同时读取多张终端卡；重复的一级映入卡牌会自动去重，保留一张。</p>
    `;
    for (const btn of body.querySelectorAll('[data-choice]')) {
      const card = getCard(btn.dataset.choice);
      btn.querySelector('.terminal-choice-card').append(cardEl(card, { lazy: false, badge: true, className: 'kcard--choice' }));
      btn.addEventListener('click', () => {
        if (cfg.terminals.includes(card.id)) {
          cfg.terminals = cfg.terminals.filter((id) => id !== card.id);
        } else {
          cfg.terminals.push(card.id);
        }
        paintTerminals();
        refreshPool();
        view.querySelector('#terminalState').textContent = cfg.terminals.length ? `已选 ${cfg.terminals.length} 张` : '待选择';
      });
    }
    view.querySelector('#terminalState').textContent = cfg.terminals.length ? `已选 ${cfg.terminals.length} 张` : '待选择';
  }

  /* ---------------- 牌堆 ---------------- */

  function paintPool() {
    const body = view.querySelector('#poolBody');
    const stateNode = view.querySelector('#poolState');
    const total = poolData.total;
    const count = poolData.pool.length;
    if (!cfg.terminals.length) {
      body.innerHTML = `<div class="step-placeholder"><span>${icon('layers')}</span><p>选择终端卡后，这里会显示它的一级映入卡牌。</p></div>`;
      stateNode.textContent = '待读取';
      return;
    }
    if (!count) {
      body.innerHTML = `<div class="step-placeholder"><span>${icon('alert')}</span><p>这些终端卡没有任何一级映入卡牌，无法开局。先去编辑器建立映射。</p></div>`;
      stateNode.textContent = '空牌堆';
      return;
    }
    const invalid = cfg.invalid || [];
    const valid = cfg.valid || [];
    body.innerHTML = `
      <div class="pool-stats">
        <span><b>${count}</b> 张实体化</span>
        <span><b>${total}</b> 条映入</span>
        <span class="${poolData.duplicates ? 'is-accent' : ''}"><b>${poolData.duplicates}</b> 张已去重</span>
        <span><b>${count}</b> 个桌面点位</span>
      </div>
      <div class="pool-grid" id="poolGrid"></div>
      ${invalid.length ? `<p class="step-warn">${icon('alert')}有 ${invalid.length} 张卡没有可播放的读咏来源，将不会实体化：${invalid.map((c) => esc(c.name)).join('、')}</p>` : ''}
      <p class="step-note">${icon('info')}实体化流程：先把卡牌放入牌堆，再按随机顺序放入桌面上的预设点位。位置 N 由初始牌堆数量自动设置。</p>
    `;
    const grid = body.querySelector('#poolGrid');
    for (const card of poolData.pool) {
      const wrap = document.createElement('div');
      wrap.className = `pool-card ${hintAudios(card).length ? '' : 'is-invalid'}`;
      wrap.append(cardEl(card, { lazy: false, badge: true }));
      const label = document.createElement('span');
      label.className = 'pool-card-label';
      label.innerHTML = hintAudios(card).length
        ? `<b>${esc(card.name)}</b><small>读咏 ${hintAudios(card).length} 段</small>`
        : `<b>${esc(card.name)}</b><small>无读咏 · 跳过</small>`;
      wrap.append(label);
      grid.append(wrap);
    }
    stateNode.textContent = invalid.length ? `跳过 ${invalid.length} 张` : '已就绪';
  }

  /* ---------------- 玩家 ---------------- */

  function paintPlayers() {
    const body = view.querySelector('#playerBody');
    body.innerHTML = `
      <div class="player-list" id="playerList"></div>
      <button class="btn btn--ghost btn--small" id="addPlayer" type="button" ${cfg.players.length >= 8 ? 'disabled' : ''}>${icon('plus')}添加玩家</button>
      <p class="step-note">${icon('eye')}管理员可查看本回合答案与音频名、暂停音频、结束本回合或直接进入下一回合；<b>管理员不参与计分，也不会被判定为得牌玩家</b>。</p>
      <p class="step-note">${icon('info')}无管理员时至少 1 位玩家（1 位玩家即单人模式：选卡后由系统直接判定）；有管理员时至少 1 位管理员 + 2 位玩家。</p>
    `;
    const list = body.querySelector('#playerList');
    cfg.players.forEach((player, index) => {
      const row = document.createElement('div');
      row.className = 'player-row';
      row.innerHTML = `
        <span class="player-index">${String(index + 1).padStart(2, '0')}</span>
        <input class="player-name" type="text" maxlength="16" value="${esc(player.name)}" aria-label="玩家 ${index + 1} 姓名" />
        <select class="player-role" aria-label="玩家 ${index + 1} 角色">
          ${Object.entries(ROLES).map(([key, label]) => `<option value="${key}" ${player.role === key ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <button class="icon-action icon-action--danger" type="button" data-remove="${index}" title="移除玩家">${icon('close')}</button>
      `;
      row.querySelector('.player-name').addEventListener('input', (event) => {
        player.name = event.target.value;
        persist();
        paintSummary();
      });
      row.querySelector('.player-name').addEventListener('blur', () => {
        if (!player.name.trim()) {
          player.name = `玩家 ${index + 1}`;
          renderConfig(view);
        }
      });
      row.querySelector('.player-role').addEventListener('change', (event) => {
        player.role = event.target.value;
        persist();
        paintSummary();
      });
      row.querySelector('[data-remove]').addEventListener('click', () => {
        if (cfg.players.length <= 1) {
          toast('至少保留一位玩家', { kind: 'warn' });
          return;
        }
        cfg.players.splice(index, 1);
        paintPlayers();
        paintSummary();
        persist();
      });
      list.append(row);
    });

    body.querySelector('#addPlayer').addEventListener('click', () => {
      if (cfg.players.length >= 8) return;
      cfg.players.push({ id: uid('p'), name: `玩家 ${cfg.players.length + 1}`, role: 'player' });
      paintPlayers();
      paintSummary();
      persist();
    });

    const admins = cfg.players.filter((p) => p.role === 'admin').length;
    view.querySelector('#playerState').textContent = `${cfg.players.length - admins} 玩家${admins ? ` · ${admins} 管理员` : ''}`;
  }

  /* ---------------- 参数 ---------------- */

  function setSeconds(value) {
    cfg.seconds = clamp(Math.round(Number(value) || 25), 5, 120);
    view.querySelector('#secondsInput').value = String(cfg.seconds);
    const paramState = view.querySelector('#paramState');
    if (paramState) paramState.textContent = `${cfg.seconds} 秒`;
    view.querySelectorAll('[data-seconds]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.seconds) === cfg.seconds);
    });
    paintSummary();
    persist();
  }
  view.querySelector('#secondsInput').addEventListener('change', (event) => setSeconds(event.target.value));
  view.querySelectorAll('[data-seconds]').forEach((btn) => {
    btn.addEventListener('click', () => setSeconds(btn.dataset.seconds));
  });

  /* ---------------- 摘要 ---------------- */

  function paintSummary() {
    const valid = (cfg.valid || []).length;
    const invalid = (cfg.invalid || []).length;
    const players = cfg.players.filter((p) => p.role !== 'admin');
    const adminList = cfg.players.filter((p) => p.role === 'admin');
    const reasons = [];
    if (!cfg.terminals.length) reasons.push('至少读取一张终端卡');
    else if (!valid) reasons.push('牌堆中没有可出题的卡牌');
    else if (valid < 2) reasons.push('有效卡牌不足 2 张');
    if (!cfg.players.length) reasons.push('至少一位参与者');
    if (cfg.players.some((p) => !p.name.trim())) reasons.push('参与者姓名不能为空');
    // 单人模式：没有管理员时允许只有 1 位玩家；有管理员时仍要求 1 管理员 + 2 玩家
    if (adminList.length && players.length < 2) {
      reasons.push('至少需要 3 位参与者：1 位管理员 + 2 位玩家');
    }

    const canStart = reasons.length === 0;
    const adminCount = adminList.length;
    const isSolo = players.length === 1 && adminCount === 0;
    view.querySelector('#summary').innerHTML = `
      <div class="summary-head">
        <span class="summary-kicker">READY CHECK / 开局检查</span>
        <h2>本局配置</h2>
      </div>
      <div class="summary-rows">
        <div class="summary-row"><span>终端卡</span><b>${cfg.terminals.length} 张</b></div>
        <div class="summary-row"><span>桌面牌堆</span><b>${valid} 张${invalid ? ` <i>跳过 ${invalid}</i>` : ''}</b></div>
        <div class="summary-row"><span>去重</span><b>${poolData.duplicates || 0} 张</b></div>
        <div class="summary-row"><span>桌面点位</span><b>P × ${valid}</b></div>
        <div class="summary-row"><span>参与者</span><b>${players.length} 名玩家${adminCount ? ` · ${adminCount} 管理员` : ''}${isSolo ? ' <i>单人模式</i>' : ''}</b></div>
        <div class="summary-row"><span>每回合</span><b>${cfg.seconds} 秒</b></div>
      </div>
      <div class="summary-positions" aria-hidden="true">
        ${Array.from({ length: Math.min(valid, 24) }, (_, i) => `<i style="--i:${i}">${i + 1}</i>`).join('')}
      </div>
      <button class="btn btn--primary btn--wide summary-start" id="startGame" type="button" ${canStart ? '' : 'disabled'}>
        ${icon('play')}开始游戏
      </button>
      ${canStart ? '<p class="summary-ok">检查通过，可以开局。</p>' : `<ul class="summary-reasons">${reasons.map((reason) => `<li>${esc(reason)}</li>`).join('')}</ul>`}
      ${isSolo ? '<p class="summary-note summary-note--solo">单人模式：点击一张卡牌后由系统直接判定是否得分；选错本轮锁定，下一回合恢复。</p>' : ''}
      <p class="summary-note">对局开始后，桌面会按随机顺序实体化卡牌；关闭页面不会丢失牌库。</p>
    `;

    view.querySelector('#startGame').addEventListener('click', () => {
      if (!canStart) return;
      persist();
      const payload = {
        terminals: cfg.terminals.slice(),
        cardIds: (cfg.valid || []).map((card) => card.id),
        seconds: cfg.seconds,
        players: cfg.players.map((p) => ({ name: p.name.trim(), role: p.role })),
      };
      beginGame(payload);
    });
  }

  paintTerminals();
  paintPlayers();
  refreshPool();
}

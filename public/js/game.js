// ============================================================
// public/js/game.js – Client game loop
// ============================================================

const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsHost = (location.hostname === 'localhost' || location.hostname === '127.0.0.1') ? `${location.hostname}:3000` : location.host;
const WS_URL = `${wsProtocol}//${wsHost}`;

// ── Session data ──────────────────────────────────────────────
const roomId      = localStorage.getItem('wc_roomId');
const playerId    = localStorage.getItem('wc_playerId');
const playerIndex = parseInt(localStorage.getItem('wc_playerIndex') || '0', 10);
const playerName  = localStorage.getItem('wc_playerName') || 'Player';

// ── Game state ────────────────────────────────────────────────
let gameState = null;      // latest safe state
let selectedHandIndex = null;   // index in my hand
let selectedUnitId    = null;   // instanceId of my selected board unit
let ws = null;
let timerInterval = null;
const TURN_LIMIT = 45;

// ── Toast ─────────────────────────────────────────────────────
function showToast(message, type = 'info') {
  const tc = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : type === 'warning' ? ' warning' : ''}`;
  el.innerHTML = message;
  tc.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

// ── Keyword display ───────────────────────────────────────────
const KW_ICONS = {
  rapid_deploy:    { icon: '⚡', label: 'Rapid Deploy' },
  stealth:         { icon: '👁️', label: 'Stealth' },
  recon:           { icon: '🔭', label: 'Recon' },
  entrench:        { icon: '🛡️', label: 'Entrench' },
  artillery:       { icon: '🚀', label: 'Artillery' },
  medic:           { icon: '🏥', label: 'Medic' },
  air_superiority: { icon: '✈️', label: 'Air Superiority' },
  heavy_armor:     { icon: '⚙️', label: 'Heavy Armor' },
  suppression:     { icon: '🔻', label: 'Suppression' },
};

// ── Build card DOM element ────────────────────────────────────
function buildCard(card, options = {}) {
  const { isBack = false, isOpponent = false, size = 'sm', isNewDrop = false, isNewDraw = false } = options;

  if (isBack) {
    const el = document.createElement('div');
    el.className = 'card-back';
    el.innerHTML = '🎖️';
    return el;
  }

  if (card.hidden) {
    const el = document.createElement('div');
    el.className = 'card-back';
    el.innerHTML = '❓';
    return el;
  }

  const isSupport = card.type === 'support';
  const kwHtml = (card.keywords || []).map(k => {
    const kw = KW_ICONS[k];
    return kw ? `<div class="kw-icon" title="${kw.label}">${kw.icon}</div>` : '';
  }).join('');

  const currentHp  = card.currentHealth ?? card.health;
  const maxHp      = card.maxHealth ?? card.health;
  const displayAtk = (card.attack || 0) + (card.tempAttackBonus || 0);
  const hpClass    = currentHp < maxHp ? ' damaged' : '';

  const div = document.createElement('div');
  div.className = `card card-${size}`;
  if (isNewDrop) div.classList.add('drop-in');
  if (isNewDraw) div.classList.add('draw-in');
  div.dataset.type = card.type || 'infantry';
  div.dataset.instanceId = card.instanceId || '';

  if (card.isEntrench) div.classList.add('is-entrench');
  if (card.isDisabled) div.classList.add('disabled-unit');

  div.innerHTML = `
    <div class="card-type-strip"></div>
    <div class="card-cost">${card.cost}</div>
    <div class="card-keywords">${kwHtml}</div>
    <div class="card-inner">
      <div class="card-art">${card.emoji || '❓'}</div>
      <div class="card-info">
        <div class="card-name">${card.name}</div>
        <div class="card-stats">
          <span class="card-stat stat-atk">${isSupport ? '—' : '⚔️' + displayAtk}</span>
          <span class="card-stat stat-hp${hpClass}">${isSupport ? '✨' : '❤️' + currentHp + '/' + maxHp}</span>
        </div>
      </div>
    </div>
    <div class="card-tooltip">
      <div class="tt-name">${card.name}</div>
      <div style="margin-bottom:4px;font-size:0.7rem;color:var(--text-muted);">
        ${card.type?.replace('_',' ').toUpperCase()} · Cost ${card.cost}
        ${!isSupport ? ` · ATK ${displayAtk} / HP ${currentHp}` : ''}
      </div>
      <div class="tt-desc">${card.description || ''}</div>
      <div class="tt-flavor" style="margin-top:4px;">${card.flavor || ''}</div>
    </div>
  `;

  return div;
}

// ── Damage float ────────────────────────────────────────────────
function showDamageFloat(anchorEl, value, isHeal = false) {
  const rect = anchorEl.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = `dmg-float${isHeal ? ' heal' : ''}`;
  el.textContent = isHeal ? `+${value}` : `-${value}`;
  el.style.left = `${rect.left + rect.width / 2 - 20}px`;
  el.style.top  = `${rect.top - 10}px`;
  el.style.position = 'fixed';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 900);
}

// ── Combat log ─────────────────────────────────────────────────
let lastLogLength = 0;
function updateCombatLog(log) {
  if (!log || log.length === lastLogLength) return;
  const logEl = document.getElementById('combat-log');
  const newEntries = log.slice(lastLogLength);
  lastLogLength = log.length;
  newEntries.forEach(entry => {
    const div = document.createElement('div');
    div.className = 'log-entry';
    div.innerHTML = entry.message;
    logEl.appendChild(div);
  });
  logEl.scrollTop = logEl.scrollHeight;
}

// ── Action hint ────────────────────────────────────────────────
function setHint(msg) {
  const el = document.getElementById('action-hint');
  if (msg) { el.textContent = msg; el.classList.add('visible'); }
  else      { el.classList.remove('visible'); }
}

// ── Selection management ────────────────────────────────────────
function clearSelection() {
  selectedHandIndex = null;
  selectedUnitId    = null;
  document.querySelectorAll('.card.selected').forEach(c => c.classList.remove('selected'));
  document.querySelectorAll('.card.can-be-targeted').forEach(c => c.classList.remove('can-be-targeted'));
  document.getElementById('player-board').classList.remove('deploy-zone');
  document.getElementById('opponent-board').classList.remove('target-hq');
  setHint(null);
}

// ── Main render ────────────────────────────────────────────────
function render(newState) {
  if (!newState) return;
  const oldState = gameState;

  if (oldState && oldState.phase === 'playing' && newState.phase === 'playing') {
    const oldAllUnits = [...oldState.players[0].board, ...oldState.players[1].board];
    const newAllUnits = [...newState.players[0].board, ...newState.players[1].board];
    const deadUnits = oldAllUnits.filter(u => !newAllUnits.find(n => n.instanceId === u.instanceId));
    
    let needsDelay = false;
    deadUnits.forEach(u => {
      const el = document.querySelector(`[data-instance-id="${u.instanceId}"]`);
      if (el) { el.classList.add('dying'); needsDelay = true; }
    });

    if (needsDelay) {
      setTimeout(() => applyRender(newState, oldState), 450);
      return;
    }
  }

  applyRender(newState, oldState);
}

function applyRender(state, oldState) {
  gameState = state;

  const me       = state.players[state.myIndex];
  const opponent = state.players[1 - state.myIndex];
  const isMyTurn = state.currentTurn === state.myIndex;

  // ── Names ──────────────────────────────────────────────────
  document.getElementById('my-name').textContent = me.name;
  document.getElementById('opp-name').textContent = opponent.name;

  // ── HP bars ────────────────────────────────────────────────
  updateHpBar('my-hp-bar',  'my-hp-val',  me.hp);
  updateHpBar('opp-hp-bar', 'opp-hp-val', opponent.hp);
  document.getElementById('hq-my-hp').textContent  = me.hp;
  document.getElementById('hq-opp-hp').textContent = opponent.hp;

  // ── Deck / hand counts ─────────────────────────────────────
  document.getElementById('my-deck-count').textContent  = me.deck?.count ?? 0;
  document.getElementById('opp-deck-count').textContent = opponent.deck?.count ?? 0;
  document.getElementById('opp-hand-count').textContent = opponent.hand?.length ?? 0;

  // ── Supply ────────────────────────────────────────────────
  document.getElementById('supply-count').textContent = `${me.currentSupply}/${me.maxSupply}`;
  renderSupplyGems(me.currentSupply, me.maxSupply);

  // ── Turn badge & timer ──────────────────────────────────────
  const badge = document.getElementById('turn-badge');
  badge.textContent = isMyTurn ? '⚔️ YOUR TURN' : `⏳ ${opponent.name}'s TURN`;
  badge.className   = isMyTurn ? 'my-turn' : '';
  document.getElementById('turn-number').textContent = `Turn ${state.turnNumber || 1}`;

  // ── End turn button ────────────────────────────────────────
  document.getElementById('btn-end-turn').disabled = !isMyTurn || state.phase !== 'playing';

  // ── Timer ─────────────────────────────────────────────────
  if (state.turnStartedAt) startClientTimer(state.turnStartedAt);

  // ── Opponent hand (card backs) ─────────────────────────────
  const oppHand = document.getElementById('opponent-hand-area');
  oppHand.innerHTML = '';
  const handCount = opponent.hand?.length || 0;
  for (let i = 0; i < handCount; i++) {
    const back = document.createElement('div');
    back.className = 'opp-hand-card';
    oppHand.appendChild(back);
  }

  let oldMyBoard = [];
  let oldOppBoard = [];
  let oldMyHandLen = 0;
  if (oldState && oldState.phase === 'playing' && state.phase === 'playing') {
    oldMyBoard = oldState.players[oldState.myIndex].board;
    oldOppBoard = oldState.players[1 - oldState.myIndex].board;
    oldMyHandLen = oldState.players[oldState.myIndex].hand.length;
  }

  // ── Boards ─────────────────────────────────────────────────
  renderBoard('player-board',   me.board,       false, isMyTurn, me.currentSupply, oldMyBoard);
  renderBoard('opponent-board', opponent.board, true,  isMyTurn, me.currentSupply, oldOppBoard);

  // ── Player hand ────────────────────────────────────────────
  renderHand(me.hand, me.currentSupply, isMyTurn, oldMyHandLen);

  // ── Animations ────────────────────────────────────────────
  if (oldState && oldState.phase === 'playing' && state.phase === 'playing') {
    if (state.currentTurn === state.myIndex && oldState.currentTurn !== state.myIndex) {
      const banner = document.getElementById('turn-banner');
      if (banner) {
        banner.classList.remove('show-banner');
        void banner.offsetWidth; // trigger reflow
        banner.classList.add('show-banner');
      }
    }

    const myOldHp = oldState.players[state.myIndex].hp;
    if (me.hp < myOldHp) {
      showDamageFloat(document.getElementById('hq-my-hp'), myOldHp - me.hp);
      const root = document.getElementById('game-root');
      root.classList.remove('hq-shake');
      void root.offsetWidth;
      root.classList.add('hq-shake');
    } else if (me.hp > myOldHp) {
      showDamageFloat(document.getElementById('hq-my-hp'), me.hp - myOldHp, true);
    }

    const oppOldHp = oldState.players[1 - oldState.myIndex].hp;
    if (opponent.hp < oppOldHp) {
      showDamageFloat(document.getElementById('opp-hp-val'), oppOldHp - opponent.hp);
    }

    const newAllUnits = [...me.board, ...opponent.board];
    const oldAllUnits = [...oldMyBoard, ...oldOppBoard];
    
    // Tiny delay to let DOM nodes render before attaching fixed position logic
    setTimeout(() => {
      newAllUnits.forEach(newU => {
        const oldU = oldAllUnits.find(u => u.instanceId === newU.instanceId);
        if (oldU) {
          const oldH = oldU.currentHealth ?? oldU.health;
          const newH = newU.currentHealth ?? newU.health;
          if (newH < oldH) {
            const el = document.querySelector(`[data-instance-id="${newU.instanceId}"]`);
            if (el) showDamageFloat(el, oldH - newH);
          } else if (newH > oldH) {
            const el = document.querySelector(`[data-instance-id="${newU.instanceId}"]`);
            if (el) showDamageFloat(el, newH - oldH, true);
          }
        }
      });
    }, 50);
  }
}

function updateHpBar(barId, valId, hp) {
  const bar = document.getElementById(barId);
  const val = document.getElementById(valId);
  const pct = Math.max(0, (hp / 30) * 100);
  bar.style.width = `${pct}%`;
  bar.className = 'hp-bar-fill' + (hp <= 10 ? ' low' : hp <= 18 ? ' mid' : '');
  if (val) val.textContent = hp;
}

function renderSupplyGems(current, max) {
  const gems = document.getElementById('supply-gems');
  gems.innerHTML = '';
  for (let i = 1; i <= Math.max(max, 1); i++) {
    const gem = document.createElement('div');
    gem.className = 'supply-gem' + (i <= current ? ' filled' : '');
    gems.appendChild(gem);
  }
}

function renderBoard(boardId, units, isOpponent, isMyTurn, mySupply, oldUnits) {
  const zone = document.getElementById(boardId);
  zone.innerHTML = '';

  // Units — always centered via flexbox (no empty filler slots)
  units.forEach(unit => {
    const isNew = oldUnits && !oldUnits.find(u => u.instanceId === unit.instanceId);
    const cardEl = buildCard(unit, { size: 'sm', isOpponent, isNewDrop: isNew });

    if (!isOpponent) {
      // My unit: can select to attack with
      const isExhausted = !unit.canAttack || unit.isDisabled;
      if (isExhausted) cardEl.classList.add('exhausted');
      else              cardEl.classList.add('can-attack');

      if (unit.instanceId === selectedUnitId) cardEl.classList.add('selected');

      cardEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (selectedHandIndex !== null) {
          // A card is selected — deploy it
          sendPlayCard(selectedHandIndex);
          return;
        }
        if (!isMyTurn) { showToast("It's not your turn!", 'error'); return; }
        if (unit.isDisabled) { showToast("Unit is disabled by EMP!", 'error'); return; }
        if (!unit.canAttack) { showToast(`${unit.name} has already attacked or has summoning sickness.`, 'error'); return; }
        if (unit.attack === 0) { showToast(`${unit.name} has 0 attack!`, 'error'); return; }

        if (selectedUnitId === unit.instanceId) {
          clearSelection();
        } else {
          clearSelection();
          selectedUnitId = unit.instanceId;
          cardEl.classList.add('selected');
          highlightTargets();
          setHint(`${unit.name} selected — click an enemy unit or the enemy board to attack HQ`);
        }
      });
    } else {
      // Opponent unit: click to attack (if we have attacker selected)
      cardEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (selectedUnitId) {
          sendAttack(selectedUnitId, 'unit', unit.instanceId);
        } else if (selectedHandIndex !== null) {
          showToast('Deploy your unit first — click your board area.', 'warning');
        }
      });
    }

    zone.appendChild(cardEl);
  });

  // Show deploy-zone highlight when a unit card is selected from hand
  if (!isOpponent) {
    if (selectedHandIndex !== null) {
      zone.classList.add('deploy-zone');
    } else {
      zone.classList.remove('deploy-zone');
    }
  }
}

function highlightTargets() {
  if (!selectedUnitId || !gameState) return;
  const opponent = gameState.players[1 - gameState.myIndex];

  // Highlight opponent's units that can be attacked
  const oppBoardEl = document.getElementById('opponent-board');
  oppBoardEl.querySelectorAll('.card').forEach(cardEl => {
    const instanceId = cardEl.dataset.instanceId;
    const unit = opponent.board.find(u => u.instanceId === instanceId);
    if (unit && !unit.hidden) cardEl.classList.add('can-be-targeted');
  });

  // Highlight HQ zone
  oppBoardEl.classList.add('target-hq');
}

function renderHand(hand, mySupply, isMyTurn, oldHandLen) {
  const handEl = document.getElementById('player-hand-area');
  handEl.innerHTML = '';

  hand.forEach((card, idx) => {
    if (card.hidden) return;
    const isNew = oldHandLen !== undefined && idx >= oldHandLen;
    const cardEl = buildCard(card, { size: 'sm', isNewDraw: isNew });
    const canPlay = card.cost <= mySupply && isMyTurn;
    if (!canPlay) cardEl.classList.add('unplayable');
    if (selectedHandIndex === idx) cardEl.classList.add('selected');

    cardEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!isMyTurn) { showToast("It's not your turn!", 'error'); return; }
      if (card.cost > mySupply) { showToast(`Not enough supply! Need ${card.cost}, have ${mySupply}.`, 'error'); return; }

      if (selectedHandIndex === idx) {
        clearSelection();
      } else {
        clearSelection();
        selectedHandIndex = idx;
        cardEl.classList.add('selected');

        if (card.type === 'support') {
          // Support/spell: deploy immediately
          setHint(`${card.name} — click anywhere to cast`);
          setTimeout(() => sendPlayCard(idx), 200);
        } else {
          // Unit: highlight the board zone as a deploy target
          setHint(`${card.name} — click your board to deploy`);
          document.getElementById('player-board').classList.add('deploy-zone');
        }
      }
    });

    handEl.appendChild(cardEl);
  });
}

// ── Client-side turn timer display ────────────────────────────
function startClientTimer(startedAt) {
  clearInterval(timerInterval);
  const bar = document.getElementById('timer-bar');
  timerInterval = setInterval(() => {
    const elapsed = (Date.now() - startedAt) / 1000;
    const remaining = Math.max(0, TURN_LIMIT - elapsed);
    const pct = (remaining / TURN_LIMIT) * 100;
    bar.style.width = `${pct}%`;
    bar.className = 'danger';
    if (remaining > 10) bar.className = remaining > 20 ? '' : 'warning';
    if (remaining <= 0) clearInterval(timerInterval);
  }, 500);
}

// ── Send actions ───────────────────────────────────────────────
function sendPlayCard(handIndex) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'play_card', handIndex }));
  clearSelection();
}

function sendAttack(attackerInstanceId, targetType, targetInstanceId) {
  if (ws.readyState !== WebSocket.OPEN) return;

  // Animate attacker
  const attackerEl = document.querySelector(`[data-instance-id="${attackerInstanceId}"]`);
  if (attackerEl) {
    attackerEl.classList.add('attacking');
    setTimeout(() => attackerEl.classList.remove('attacking'), 500);
  }

  ws.send(JSON.stringify({ type: 'attack', attackerInstanceId, targetType, targetInstanceId }));
  clearSelection();
}

// ── Player board zone click — deploy card ──────────────────────
document.getElementById('player-board').addEventListener('click', (e) => {
  e.stopPropagation();
  if (selectedHandIndex !== null) {
    sendPlayCard(selectedHandIndex);
  }
});

// ── Attack opponent HQ click on opponent board ────────────────
document.getElementById('opponent-board').addEventListener('click', (e) => {
  e.stopPropagation();
  if (selectedUnitId) {
    sendAttack(selectedUnitId, 'hq', null);
  } else {
    clearSelection();
  }
});

// ── Deselect on empty area click ──────────────────────────────
document.addEventListener('click', clearSelection);

// ── End Turn ──────────────────────────────────────────────────
document.getElementById('btn-end-turn').addEventListener('click', () => {
  if (ws.readyState !== WebSocket.OPEN) return;
  clearSelection();
  ws.send(JSON.stringify({ type: 'end_turn' }));
});

// ── Game-over overlay ─────────────────────────────────────────
function showGameOver(isWinner, winnerName, reason) {
  clearInterval(timerInterval);
  const overlay = document.getElementById('game-over-overlay');
  const icon    = document.getElementById('go-icon');
  const title   = document.getElementById('go-title');
  const sub     = document.getElementById('go-sub');

  overlay.classList.add('visible');
  if (isWinner) {
    icon.textContent  = '🏆';
    title.textContent = 'VICTORY';
    title.className   = 'game-over-title win';
    sub.textContent   = `You destroyed the enemy Command Post! Well played, Commander.`;
  } else {
    icon.textContent  = '💀';
    title.textContent = 'DEFEAT';
    title.className   = 'game-over-title loss';
    sub.textContent   = `${winnerName} has won the battle. Regroup and try again.`;
  }
}

// ── WebSocket init ────────────────────────────────────────────
function initWS() {
  if (!roomId || !playerId) {
    document.getElementById('waiting-msg').textContent = 'Session expired. Redirecting…';
    setTimeout(() => { window.location.href = 'index.html'; }, 1500);
    return;
  }

  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    document.getElementById('waiting-msg').textContent = 'Connected! Rejoining game…';
    ws.send(JSON.stringify({
      type: 'reconnect',
      roomId,
      playerId,
    }));
  };

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    handleMessage(msg);
  };

  ws.onclose = () => {
    if (gameState?.phase === 'ended') return;
    showToast('Connection lost!', 'error');
  };

  ws.onerror = () => {
    document.getElementById('waiting-msg').textContent = 'Cannot connect to server!';
    showToast('Cannot connect to server. Is it running on :3000?', 'error');
  };
}

function handleMessage(msg) {
  switch (msg.type) {

    case 'reconnected':
      document.getElementById('waiting-msg').textContent = `Reconnected as ${msg.playerName || playerName}. Loading game…`;
      break;

    case 'waiting_for_opponent':
      document.getElementById('waiting-msg').textContent = 'Waiting for opponent to join…';
      {
        const codeEl = document.getElementById('room-code-display');
        codeEl.textContent = msg.roomId;
        codeEl.style.display = 'block';
      }
      break;

    case 'game_start':
      showToast('⚔️ Battle begins!');
      break;

    case 'room_joined':
      document.getElementById('waiting-msg').textContent = 'Joined room! Waiting for opponent…';
      break;

    case 'room_created': {
      document.getElementById('waiting-msg').textContent = 'Room created! Share the code:';
      const codeEl = document.getElementById('room-code-display');
      codeEl.textContent = msg.roomId;
      codeEl.style.display = 'block';
      document.getElementById('waiting-sub').textContent = 'Share this code with your opponent.';
      break;
    }

    case 'game_state':
      document.getElementById('waiting-overlay').classList.add('hidden');
      document.getElementById('game-root').style.display = 'flex';
      clearSelection();
      render(msg.state);
      updateCombatLog(msg.state.log);
      if (msg.state.phase === 'ended') {
        clearInterval(timerInterval);
      }
      break;

    case 'game_end':
      showGameOver(msg.isWinner, msg.winner, msg.reason);
      break;

    case 'opponent_disconnected':
      showToast('Opponent disconnected. You win!');
      showGameOver(true, playerName, 'disconnect');
      break;

    case 'notice':
      showToast(msg.message, 'warning');
      break;

    case 'error':
      showToast(msg.message, 'error');
      break;
  }
}

// ── Start ─────────────────────────────────────────────────────
initWS();

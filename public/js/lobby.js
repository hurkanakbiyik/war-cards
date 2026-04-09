// ============================================================
// public/js/lobby.js – Lobby / room creation & joining
// ============================================================

const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsHost = (location.hostname === 'localhost' || location.hostname === '127.0.0.1') ? `${location.hostname}:3000` : location.host;
const WS_URL = `${wsProtocol}//${wsHost}`;
let ws = null;
let playerName = '';

// ── Toast helper ─────────────────────────────────────────────
function showToast(message, type = 'info') {
  const tc = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : type === 'warning' ? ' warning' : ''}`;
  el.textContent = message;
  tc.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

// ── Restore saved name ────────────────────────────────────────
const nameInput = document.getElementById('player-name');
const savedName = localStorage.getItem('wc_playerName');
if (savedName) nameInput.value = savedName;

// ── Deck status ───────────────────────────────────────────────
(function updateDeckStatus() {
  const deck = JSON.parse(localStorage.getItem('wc_deck') || 'null');
  const bar = document.getElementById('deck-status-bar');
  const countDisplay = document.getElementById('deck-count-display');
  if (deck && deck.length === 20) {
    countDisplay.textContent = `Custom (${deck.length} cards)`;
    bar.classList.remove('no-deck');
  } else {
    countDisplay.textContent = 'Default Starter (20 cards)';
    bar.classList.add('no-deck');
  }
})();

// ── Validate name ─────────────────────────────────────────────
function getName() {
  const n = nameInput.value.trim();
  const errEl = document.getElementById('name-error');
  if (!n) {
    errEl.classList.add('visible');
    nameInput.focus();
    return null;
  }
  errEl.classList.remove('visible');
  localStorage.setItem('wc_playerName', n);
  return n;
}

// ── Get deck ──────────────────────────────────────────────────
function getDeck() {
  const deck = JSON.parse(localStorage.getItem('wc_deck') || 'null');
  if (deck && deck.length === 20) return deck;
  return null; // Server will use default
}

// ── WebSocket connect ─────────────────────────────────────────
function connectWS(onOpen) {
  if (ws && ws.readyState === WebSocket.OPEN) { onOpen(); return; }
  ws = new WebSocket(WS_URL);
  ws.onopen = onOpen;
  ws.onerror = () => showToast('Cannot connect to server. Is it running?', 'error');
}

// ── Create Room ───────────────────────────────────────────────
document.getElementById('btn-create').addEventListener('click', () => {
  playerName = getName();
  if (!playerName) return;

  const btn = document.getElementById('btn-create');
  btn.disabled = true;
  btn.textContent = '⏳ Connecting…';

  connectWS(() => {
    ws.send(JSON.stringify({
      type: 'create_room',
      playerName,
      deck: getDeck(),
    }));

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      handleLobbyMessage(msg);
    };
  });
});

// ── Join Room ─────────────────────────────────────────────────
document.getElementById('btn-join').addEventListener('click', () => {
  playerName = getName();
  if (!playerName) return;

  const code = document.getElementById('join-code').value.trim().toUpperCase();
  const errEl = document.getElementById('join-error');

  if (code.length !== 4) {
    errEl.textContent = 'Room code must be 4 characters.';
    errEl.classList.add('visible');
    return;
  }
  errEl.classList.remove('visible');

  const btn = document.getElementById('btn-join');
  btn.disabled = true;
  btn.textContent = '⏳ Joining…';

  connectWS(() => {
    ws.send(JSON.stringify({
      type: 'join_room',
      roomId: code,
      playerName,
      deck: getDeck(),
    }));

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      handleLobbyMessage(msg);
    };
  });
});

// ── Message handler for lobby phase ──────────────────────────
function handleLobbyMessage(msg) {
  switch (msg.type) {
    case 'room_created':
      localStorage.setItem('wc_roomId', msg.roomId);
      localStorage.setItem('wc_playerId', msg.playerId);
      localStorage.setItem('wc_playerIndex', msg.playerIndex);
      // Show room code UI
      document.getElementById('created-room-code').textContent = msg.roomId;
      document.getElementById('create-code-box').classList.add('visible');
      showToast(`Room ${msg.roomId} created! Waiting for opponent…`);
      break;

    case 'opponent_joined':
      showToast(`${msg.name} joined! Starting game…`, 'info');
      break;

    case 'room_joined':
      localStorage.setItem('wc_roomId', msg.roomId);
      localStorage.setItem('wc_playerId', msg.playerId);
      localStorage.setItem('wc_playerIndex', msg.playerIndex);
      showToast('Joined successfully! Starting game…');
      break;

    case 'game_start':
      // Brief delay then redirect
      setTimeout(() => {
        window.location.href = 'game.html';
      }, 800);
      break;

    case 'error':
      showToast(msg.message, 'error');
      document.getElementById('btn-create').disabled = false;
      document.getElementById('btn-create').textContent = '⚔️ Create Game';
      document.getElementById('btn-join').disabled = false;
      document.getElementById('btn-join').textContent = '🚀 Join Game';
      document.getElementById('join-error').textContent = msg.message;
      document.getElementById('join-error').classList.add('visible');
      break;
  }
}

// ── Join code: auto-uppercase ─────────────────────────────────
document.getElementById('join-code').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase();
});

// ── Enter key shortcuts ───────────────────────────────────────
document.getElementById('join-code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-join').click();
});
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-create').click();
});

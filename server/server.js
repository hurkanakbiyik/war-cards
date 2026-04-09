// ============================================================
// server/server.js – Express HTTP + WebSocket server
// ============================================================

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { GameEngine } = require('./gameEngine');
const { CARDS, CARD_LIST, DEFAULT_DECK } = require('./cards');

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, '../public')));
app.get('/api/cards', (_req, res) => res.json(CARD_LIST));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// ── Room management ─────────────────────────────────────────
// rooms: Map<roomId, { players: [{ws, id, name, deck, index}], engine: GameEngine|null, timer: NodeJS.Timer|null }>
const rooms = new Map();

function genRoomId() {
  return Math.random().toString(36).slice(2, 6).toUpperCase();
}

function genPlayerId() {
  return Math.random().toString(36).slice(2, 10);
}

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(room, msg) {
  room.players.forEach(p => send(p.ws, msg));
}

function broadcastState(room) {
  room.players.forEach(p => {
    const safeState = room.engine.getSafeState(p.index);
    send(p.ws, { type: 'game_state', state: safeState });
    if (safeState.phase === 'ended') {
      send(p.ws, {
        type: 'game_end',
        winner: safeState.winnerName,
        isWinner: safeState.winner === p.id,
        reason: safeState.endReason,
      });
    }
  });
}

function startTurnTimer(room) {
  clearTurnTimer(room);
  room.timer = setTimeout(() => {
    if (!room.engine) return;
    const state = room.engine.state;
    if (state.phase !== 'playing') return;
    const currentPlayer = room.players[state.currentTurn];
    if (!currentPlayer) return;
    const result = room.engine.endTurn(state.currentTurn);
    if (result.success) {
      broadcast(room, { type: 'notice', message: `⏱️ Time expired! Turn passed automatically.` });
      broadcastState(room);
      startTurnTimer(room);
    }
  }, 45_000);
}

function clearTurnTimer(room) {
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
}

function validateDeck(deckIds) {
  if (!Array.isArray(deckIds)) return 'Deck must be an array';
  if (deckIds.length !== 20) return `Deck must have exactly 20 cards (got ${deckIds.length})`;
  const counts = {};
  for (const id of deckIds) {
    if (!CARDS[id]) return `Unknown card: ${id}`;
    counts[id] = (counts[id] || 0) + 1;
    if (counts[id] > 2) return `Too many copies of "${id}" (max 2)`;
  }
  return null; // valid
}

// ── WebSocket handler ────────────────────────────────────────
wss.on('connection', (ws) => {
  let playerId = genPlayerId();
  let currentRoom = null;
  let playerRoomIndex = -1;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {

      // ── Create room ──────────────────────────────────────
      case 'create_room': {
        const name = (msg.playerName || 'Player').slice(0, 20);
        const deckIds = msg.deck && validateDeck(msg.deck) === null ? msg.deck : DEFAULT_DECK;
        let roomId;
        do { roomId = genRoomId(); } while (rooms.has(roomId));

        const room = { players: [], engine: null, timer: null, disconnectTimers: new Map() };
        rooms.set(roomId, room);

        const playerInfo = { ws, id: playerId, name, deck: deckIds, index: 0, roomId };
        room.players.push(playerInfo);
        currentRoom = room;
        playerRoomIndex = 0;

        send(ws, { type: 'room_created', roomId, playerId, playerIndex: 0 });
        console.log(`[Room] ${roomId} created by ${name}`);
        break;
      }

      // ── Join room ─────────────────────────────────────────
      case 'join_room': {
        const roomId = (msg.roomId || '').toUpperCase();
        const room = rooms.get(roomId);
        if (!room) { send(ws, { type: 'error', message: 'Room not found.' }); break; }
        if (room.players.length >= 2) { send(ws, { type: 'error', message: 'Room is full.' }); break; }

        const name = (msg.playerName || 'Player').slice(0, 20);
        const deckIds = msg.deck && validateDeck(msg.deck) === null ? msg.deck : DEFAULT_DECK;

        const playerInfo = { ws, id: playerId, name, deck: deckIds, index: 1, roomId };
        room.players.push(playerInfo);
        currentRoom = room;
        playerRoomIndex = 1;

        send(ws, { type: 'room_joined', roomId, playerId, playerIndex: 1 });

        // Notify host that opponent joined
        send(room.players[0].ws, { type: 'opponent_joined', name });
        console.log(`[Room] ${name} joined ${roomId}`);

        // Both players ready — start game
        const p0 = room.players[0];
        const p1 = room.players[1];
        room.engine = new GameEngine();
        room.engine.initGame(
          { id: p0.id, name: p0.name, deck: p0.deck },
          { id: p1.id, name: p1.name, deck: p1.deck },
        );

        broadcast(room, { type: 'game_start', message: 'Game started! Good luck!' });
        broadcastState(room);
        startTurnTimer(room);
        console.log(`[Game] Started in room ${roomId}: ${p0.name} vs ${p1.name}`);
        break;
      }

      // ── Reconnect (used by game.html after page navigation) ──
      case 'reconnect': {
        const reconnRoomId = (msg.roomId || '').toUpperCase();
        const reconnPlayerId = msg.playerId;
        const room = rooms.get(reconnRoomId);

        if (!room) { send(ws, { type: 'error', message: 'Room not found. Please return to the lobby.' }); break; }

        const playerSlot = room.players.find(p => p.id === reconnPlayerId);
        if (!playerSlot) { send(ws, { type: 'error', message: 'Player session not found in room.' }); break; }

        // Cancel any pending disconnect / cleanup timer for this player
        if (room.disconnectTimers.has(reconnPlayerId)) {
          clearTimeout(room.disconnectTimers.get(reconnPlayerId));
          room.disconnectTimers.delete(reconnPlayerId);
          console.log(`[Room] ${reconnRoomId}: Player ${reconnPlayerId} reconnected — grace timer cancelled`);
        }

        // Swap the websocket to the new connection
        playerSlot.ws = ws;
        playerId = reconnPlayerId;
        currentRoom = room;
        playerRoomIndex = playerSlot.index;

        send(ws, { type: 'reconnected', playerIndex: playerSlot.index, playerName: playerSlot.name });

        // Re-send the current game state
        if (room.engine) {
          const safeState = room.engine.getSafeState(playerSlot.index);
          send(ws, { type: 'game_state', state: safeState });
          if (safeState.phase === 'ended') {
            send(ws, {
              type: 'game_end',
              winner: safeState.winnerName,
              isWinner: safeState.winner === reconnPlayerId,
              reason: safeState.endReason,
            });
          }
        } else {
          // Game not started yet (opponent hasn't joined) — tell client to wait
          send(ws, { type: 'waiting_for_opponent', roomId: reconnRoomId });
        }
        console.log(`[Room] ${reconnRoomId}: ${playerSlot.name} reconnected as player ${playerSlot.index}`);
        break;
      }

      // ── Play card ─────────────────────────────────────────
      case 'play_card': {
        if (!currentRoom?.engine) { send(ws, { type: 'error', message: 'Game not started' }); break; }
        const result = currentRoom.engine.playCard(playerRoomIndex, msg.handIndex);
        if (result.error) { send(ws, { type: 'error', message: result.error }); break; }
        broadcastState(currentRoom);
        if (result.state?.phase === 'playing') startTurnTimer(currentRoom);
        break;
      }

      // ── Attack ────────────────────────────────────────────
      case 'attack': {
        if (!currentRoom?.engine) { send(ws, { type: 'error', message: 'Game not started' }); break; }
        const result = currentRoom.engine.attack(
          playerRoomIndex,
          msg.attackerInstanceId,
          msg.targetType,
          msg.targetInstanceId,
        );
        if (result.error) { send(ws, { type: 'error', message: result.error }); break; }
        broadcastState(currentRoom);
        break;
      }

      // ── End turn ──────────────────────────────────────────
      case 'end_turn': {
        if (!currentRoom?.engine) { send(ws, { type: 'error', message: 'Game not started' }); break; }
        const result = currentRoom.engine.endTurn(playerRoomIndex);
        if (result.error) { send(ws, { type: 'error', message: result.error }); break; }
        broadcastState(currentRoom);
        startTurnTimer(currentRoom);
        break;
      }

      // ── Ping/pong ─────────────────────────────────────────
      case 'ping':
        send(ws, { type: 'pong' });
        break;

      default:
        send(ws, { type: 'error', message: `Unknown message type: ${msg.type}` });
    }
  });

  ws.on('close', () => {
    if (!currentRoom) return;

    // Find which player slot this WS belongs to — may already have been replaced
    // by a reconnect (in which case playerSlot.ws !== ws and we do nothing)
    const playerSlot = currentRoom.players.find(p => p.id === playerId);
    if (playerSlot && playerSlot.ws !== ws) {
      // This WS was already superseded by a reconnect; ignore the stale close
      return;
    }

    console.log(`[Room] Player ${playerId} disconnected — starting 15s grace period`);

    // Grace period: hold the room alive for 15 s to allow page-navigation reconnects
    const cleanupTimer = setTimeout(() => {
      // Re-check: did they reconnect in time?
      const slot = currentRoom.players.find(p => p.id === playerId);
      if (slot && slot.ws !== ws) {
        // Already reconnected with a new ws — do nothing
        return;
      }

      // They really disconnected — notify opponent and clean up
      const remaining = currentRoom.players.filter(p => p.id !== playerId);
      if (remaining.length > 0 && currentRoom.engine?.state.phase === 'playing') {
        send(remaining[0].ws, { type: 'opponent_disconnected', message: 'Opponent disconnected. You win!' });
      }
      clearTurnTimer(currentRoom);
      const rId = currentRoom.players[0]?.roomId;
      if (rId) {
        rooms.delete(rId);
        console.log(`[Room] ${rId} closed after grace period`);
      }
    }, 15_000);

    currentRoom.disconnectTimers.set(playerId, cleanupTimer);
  });

  ws.on('error', console.error);
});

server.listen(PORT, () => {
  console.log(`\n🎖️  War Cards server running at http://localhost:${PORT}\n`);
});

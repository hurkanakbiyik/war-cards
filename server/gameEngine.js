// ============================================================
// server/gameEngine.js – Core game logic
// ============================================================

const { CARDS, DEFAULT_DECK } = require('./cards');

const MAX_HP = 30;
const MAX_SUPPLY = 10;
const MAX_HAND = 10;
const MAX_BOARD = 7;
const INITIAL_HAND_P0 = 3;
const INITIAL_HAND_P1 = 4; // P1 gets 4 cards to compensate going second
const TURN_TIME_LIMIT = 45; // seconds

class GameEngine {
  constructor() {
    this.state = null;
  }

  // ── Init ────────────────────────────────────────────────
  initGame(p0, p1) {
    const buildPlayer = (info, index) => ({
      index,
      id: info.id,
      name: info.name,
      hp: MAX_HP,
      maxSupply: 0,
      currentSupply: 0,
      fatigueDamage: 0,
      deck: this._shuffleDeck(this._buildDeck(info.deck)),
      hand: [],
      board: [],
    });

    this.state = {
      players: [buildPlayer(p0, 0), buildPlayer(p1, 1)],
      currentTurn: 0,
      turnNumber: 1,
      phase: 'playing',
      winner: null,
      winnerName: null,
      endReason: null,
      log: [],
      turnStartedAt: null,
    };

    // Deal initial hands
    this._drawCards(0, INITIAL_HAND_P0);
    this._drawCards(1, INITIAL_HAND_P1);

    // Start first turn
    this._startTurn(0);

    return this._clone(this.state);
  }

  // ── Actions ─────────────────────────────────────────────
  playCard(playerIndex, handIndex) {
    const err = this._guardTurn(playerIndex);
    if (err) return err;

    const player = this.state.players[playerIndex];
    const card = player.hand[handIndex];
    if (!card) return { error: 'Invalid card index' };
    if (card.cost > player.currentSupply) return { error: `Not enough supply (need ${card.cost}, have ${player.currentSupply})` };

    // Remove from hand & deduct cost
    player.hand.splice(handIndex, 1);
    player.currentSupply -= card.cost;

    if (card.type === 'support') {
      this._resolveSpell(playerIndex, card);
    } else {
      if (player.board.length >= MAX_BOARD) {
        // Put card back
        player.hand.splice(handIndex, 0, card);
        player.currentSupply += card.cost;
        return { error: 'Battlefield is full (max 7 units)' };
      }
      const hasRapidDeploy = card.keywords.includes('rapid_deploy');
      const unit = {
        ...card,
        instanceId: `${card.id}_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        currentHealth: card.health,
        maxHealth: card.health,
        canAttack: hasRapidDeploy,
        justPlayed: !hasRapidDeploy,
        hasStealth: card.keywords.includes('stealth'),
        isEntrench: card.keywords.includes('entrench'),
        isDisabled: false,
        hasAttackedBefore: false,
        tempAttackBonus: 0,
        stealthTurns: 0,
      };
      player.board.push(unit);
      this._addLog(`${player.name} deploys <b>${card.name}</b>.`);

      // Battlecry effects
      if (card.keywords.includes('recon')) {
        this._drawCards(playerIndex, 1);
        this._addLog(`<b>Recon:</b> ${player.name} draws a card.`);
      }
      if (card.keywords.includes('medic')) {
        const healed = Math.min(MAX_HP - player.hp, 2);
        player.hp += healed;
        this._addLog(`<b>Medic:</b> ${player.name} restores ${healed} HP.`);
      }
    }

    this._checkWin();
    return { success: true, state: this._clone(this.state) };
  }

  attack(playerIndex, attackerInstanceId, targetType, targetInstanceId) {
    const err = this._guardTurn(playerIndex);
    if (err) return err;

    const player = this.state.players[playerIndex];
    const opponent = this.state.players[1 - playerIndex];

    const attacker = player.board.find(u => u.instanceId === attackerInstanceId);
    if (!attacker) return { error: 'Attacker not found on board' };
    if (!attacker.canAttack) return { error: 'This unit has already attacked or has summoning sickness' };
    if (attacker.isDisabled) return { error: 'This unit is disabled (EMP)' };
    if (attacker.attack === 0) return { error: 'This unit has 0 attack and cannot attack' };

    // Entrench check: if opponent has entrenched units, must attack one of them
    const entrenched = opponent.board.filter(u => u.isEntrench && !u.hasStealth);
    if (entrenched.length > 0) {
      if (targetType === 'hq') return { error: 'Must attack Entrenched units first!' };
      const target = opponent.board.find(u => u.instanceId === targetInstanceId);
      if (!target || !target.isEntrench) return { error: 'Must attack Entrenched units first!' };
    }

    if (targetType === 'unit') {
      const target = opponent.board.find(u => u.instanceId === targetInstanceId);
      if (!target) return { error: 'Target unit not found' };
      if (target.hasStealth) return { error: 'Cannot target a unit with Stealth' };

      // Air Superiority: ground units cannot attack air units until air has attacked
      if (target.keywords.includes('air_superiority') &&
          !attacker.keywords.includes('air_superiority')) {
        if (!target.hasAttackedBefore) {
          return { error: 'Ground forces cannot target Air units — wait until they attack first!' };
        }
      }

      // Deal damage
      const attackDmg = attacker.attack + (attacker.tempAttackBonus || 0);
      const receiveDmg = this._calcDamage(target.attack, attacker);

      target.currentHealth -= attackDmg;
      this._addLog(`<b>${attacker.name}</b> attacks <b>${target.name}</b> for ${attackDmg} dmg.`);

      // Counterattack (unless attacker has Artillery keyword)
      if (!attacker.keywords.includes('artillery')) {
        attacker.currentHealth -= receiveDmg;
        if (receiveDmg > 0) this._addLog(`<b>${target.name}</b> counter-attacks for ${receiveDmg} dmg.`);
      }

      // Suppression effect: reduce target's attack
      if (attacker.keywords.includes('suppression') && target.attack > 0) {
        target.attack = Math.max(0, target.attack - 1);
        this._addLog(`<b>Suppression:</b> ${target.name}'s attack reduced to ${target.attack}.`);
      }

      // Reveal air attacking unit
      if (attacker.keywords.includes('air_superiority')) attacker.hasAttackedBefore = true;
      if (target.keywords.includes('air_superiority')) target.hasAttackedBefore = true;

    } else if (targetType === 'hq') {
      const dmg = attacker.attack + (attacker.tempAttackBonus || 0);
      opponent.hp -= dmg;
      this._addLog(`<b>${attacker.name}</b> attacks <b>${opponent.name}'s Command Post</b> for ${dmg} dmg!`);
      if (attacker.keywords.includes('air_superiority')) attacker.hasAttackedBefore = true;
    } else {
      return { error: 'Unknown target type' };
    }

    // Reveal stealth after attacking
    if (attacker.hasStealth) {
      attacker.hasStealth = false;
      this._addLog(`<b>${attacker.name}</b> reveals itself from Stealth!`);
    }

    // Mark as attacked
    attacker.canAttack = false;

    // Remove dead units
    this._cleanBoard();
    this._checkWin();
    return { success: true, state: this._clone(this.state) };
  }

  endTurn(playerIndex) {
    const err = this._guardTurn(playerIndex);
    if (err) return err;

    const player = this.state.players[playerIndex];

    // Reset smoke-screen stealth
    player.board.forEach(unit => {
      if (unit.stealthTurns > 0) {
        unit.stealthTurns--;
        if (unit.stealthTurns === 0) {
          unit.hasStealth = unit.keywords.includes('stealth');
        }
      }
      // Clear EMP on opponent's next turn (set during their end turn)
    });

    // Reset temp attack bonuses
    player.board.forEach(u => { u.tempAttackBonus = 0; });

    this._addLog(`${player.name} ends their turn.`);
    this._startTurn(1 - playerIndex);
    return { success: true, state: this._clone(this.state) };
  }

  // ── Helpers ─────────────────────────────────────────────
  _startTurn(playerIndex) {
    const player = this.state.players[playerIndex];
    const opponent = this.state.players[1 - playerIndex];

    this.state.currentTurn = playerIndex;
    this.state.turnStartedAt = Date.now();
    if (playerIndex === 0) this.state.turnNumber++;

    // Ramp supply (1 per turn, max 10)
    player.maxSupply = Math.min(player.maxSupply + 1, MAX_SUPPLY);
    player.currentSupply = player.maxSupply;

    // Lift EMP disable from opponent's units (EMP lasted 1 of their turns)
    opponent.board.forEach(u => { u.isDisabled = false; });

    // Refresh units (remove summoning sickness for units that waited)
    player.board.forEach(unit => {
      if (!unit.justPlayed) {
        unit.canAttack = unit.attack > 0 && !unit.isDisabled;
      } else {
        unit.justPlayed = false;
        unit.canAttack = false;
      }
    });

    // Draw a card
    this._drawCards(playerIndex, 1);

    this._addLog(`— <b>${player.name}'s turn</b> (Supply ${player.currentSupply}/${player.maxSupply}) —`);
  }

  _resolveSpell(playerIndex, card) {
    const player = this.state.players[playerIndex];
    const opponent = this.state.players[1 - playerIndex];

    this._addLog(`${player.name} plays <b>${card.name}</b>!`);

    switch (card.id) {
      case 'airstrike':
        opponent.board.forEach(u => { u.currentHealth -= 3; });
        this._cleanBoard();
        this._addLog('<b>Airstrike:</b> 3 damage to all enemy units!');
        break;
      case 'supply_drop':
        this._drawCards(playerIndex, 2);
        this._addLog('<b>Supply Drop:</b> Drew 2 cards.');
        break;
      case 'field_medic': {
        const healed = Math.min(MAX_HP - player.hp, 4);
        player.hp += healed;
        this._addLog(`<b>Field Medic:</b> Restored ${healed} HP.`);
        break;
      }
      case 'smoke_screen':
        player.board.forEach(u => {
          u.hasStealth = true;
          u.stealthTurns = 2; // their turn + opponent's turn pass before it drops
        });
        this._addLog('<b>Smoke Screen:</b> All your units gained Stealth!');
        break;
      case 'emp_strike':
        opponent.board.forEach(u => {
          u.isDisabled = true;
          u.canAttack = false;
        });
        this._addLog('<b>EMP Strike:</b> All enemy units are disabled for 1 turn!');
        break;
      case 'artillery_barrage':
        opponent.board.forEach(u => { u.currentHealth -= 2; });
        opponent.hp -= 2;
        this._cleanBoard();
        this._addLog('<b>Artillery Barrage:</b> 2 damage to all enemies and their Command Post!');
        break;
      case 'tank_rush':
        player.board.filter(u => u.type === 'armor').forEach(u => {
          u.tempAttackBonus = (u.tempAttackBonus || 0) + 2;
        });
        this._addLog('<b>Tank Rush:</b> All Armor units gain +2 Attack this turn!');
        break;
      case 'forward_command':
        player.board.forEach(u => {
          if (!u.canAttack && u.attack > 0) {
            u.canAttack = true;
            u.justPlayed = false;
          }
        });
        this._addLog('<b>Forward Command:</b> All your units can attack this turn!');
        break;
      default:
        this._addLog(`<b>${card.name}</b> resolved (no specific effect).`);
    }
  }

  _drawCards(playerIndex, count) {
    const player = this.state.players[playerIndex];
    for (let i = 0; i < count; i++) {
      if (player.deck.length === 0) {
        player.fatigueDamage++;
        player.hp -= player.fatigueDamage;
        this._addLog(`<b>Fatigue!</b> ${player.name} takes ${player.fatigueDamage} damage from an empty deck.`);
        this._checkWin();
        continue;
      }
      if (player.hand.length >= MAX_HAND) {
        const burnt = player.deck.shift();
        this._addLog(`${player.name}'s hand is full. <b>${burnt.name}</b> burned.`);
        continue;
      }
      const card = player.deck.shift();
      player.hand.push(card);
    }
  }

  _cleanBoard() {
    this.state.players.forEach(p => {
      p.board = p.board.filter(u => u.currentHealth > 0);
    });
  }

  _checkWin() {
    const [p0, p1] = this.state.players;
    if (p0.hp <= 0 && p1.hp <= 0) {
      this._endGame(-1, 'mutual_destruction');
    } else if (p0.hp <= 0) {
      this._endGame(1, 'hq_destroyed');
    } else if (p1.hp <= 0) {
      this._endGame(0, 'hq_destroyed');
    }
  }

  _endGame(winnerIndex, reason) {
    this.state.phase = 'ended';
    this.state.endReason = reason;
    if (winnerIndex === -1) {
      this.state.winner = null;
      this.state.winnerName = 'Nobody (Draw)';
    } else {
      this.state.winner = this.state.players[winnerIndex].id;
      this.state.winnerName = this.state.players[winnerIndex].name;
    }
    this._addLog(`🏆 Game Over! <b>${this.state.winnerName}</b> wins (${reason}).`);
  }

  _calcDamage(incomingAttack, defender) {
    if (defender.keywords.includes('heavy_armor')) {
      return Math.max(1, incomingAttack - 1);
    }
    return incomingAttack;
  }

  _guardTurn(playerIndex) {
    if (this.state.phase !== 'playing') return { error: 'Game is not in progress' };
    if (this.state.currentTurn !== playerIndex) return { error: 'Not your turn' };
    return null;
  }

  _buildDeck(deckIds) {
    return deckIds.map(id => {
      const card = CARDS[id];
      if (!card) throw new Error(`Unknown card id: ${id}`);
      return { ...card };
    });
  }

  _shuffleDeck(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  _clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  _addLog(message) {
    this.state.log.push({ message, time: Date.now() });
    if (this.state.log.length > 30) this.state.log.shift();
  }

  // Returns state safe for a given player (hides opponent hand cards, deck contents)
  getSafeState(forPlayerIndex) {
    const state = this._clone(this.state);
    const opIdx = 1 - forPlayerIndex;
    const opponent = state.players[opIdx];

    // Hide opponent hand cards (show count with hidden:true placeholders)
    const handCount = opponent.hand.length;
    opponent.hand = Array(handCount).fill({ hidden: true });

    // Redact deck contents (just show count)
    opponent.deck = { count: opponent.deck.length };
    state.players[forPlayerIndex].deck = { count: state.players[forPlayerIndex].deck.length };

    // Hide opponent's stealthed units
    opponent.board = opponent.board.map(unit => {
      if (unit.hasStealth) {
        return {
          hidden: true,
          instanceId: unit.instanceId,
          isEntrench: false,
          type: 'unknown',
        };
      }
      return unit;
    });

    state.myIndex = forPlayerIndex;
    return state;
  }
}

module.exports = { GameEngine };

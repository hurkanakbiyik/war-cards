// ============================================================
// public/js/deckBuilder.js – Deck building UI logic
// ============================================================

const DECK_SIZE = 20;
const MAX_COPIES = 2;

let allCards = [];
let deck = []; // Array of card IDs (may have duplicates)
let activeFilter = 'all';

// ── Toast ──────────────────────────────────────────────────────
function showToast(message, type = 'info') {
  const tc = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : type === 'warning' ? ' warning' : ''}`;
  el.textContent = message;
  tc.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

// ── Keyword display map ────────────────────────────────────────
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

const TYPE_COLORS = {
  infantry:   '#3d7a4e',
  armor:      '#8b6914',
  air:        '#1d5fa6',
  support:    '#6b21a8',
  special_ops:'#b34712',
};

// ── Render a card element ──────────────────────────────────────
function renderCard(card, size = '') {
  const div = document.createElement('div');
  div.className = `card${size ? ' card-' + size : ''}`;
  div.dataset.id = card.id;
  div.dataset.type = card.type;

  const kwHtml = (card.keywords || []).map(k => {
    const kw = KW_ICONS[k];
    return kw ? `<div class="kw-icon" title="${kw.label}">${kw.icon}</div>` : '';
  }).join('');

  const isSupport = card.type === 'support';

  div.innerHTML = `
    <div class="card-type-strip"></div>
    <div class="card-cost">${card.cost}</div>
    <div class="card-keywords">${kwHtml}</div>
    <div class="card-inner">
      <div class="card-art">${card.emoji}</div>
      <div class="card-info">
        <div class="card-name">${card.name}</div>
        <div class="card-stats">
          <span class="card-stat stat-atk">${isSupport ? '—' : '⚔️' + card.attack}</span>
          <span class="card-stat stat-hp">${isSupport ? '✨' : '❤️' + card.health}</span>
        </div>
      </div>
    </div>
    <div class="card-tooltip">
      <div class="tt-name">${card.name}</div>
      <div style="margin-bottom:4px;">
        <span class="badge badge-${card.type}">${card.type.replace('_', ' ').toUpperCase()}</span>
        ${!isSupport ? `<span style="font-size:0.7rem;color:var(--text-muted);margin-left:4px;">ATK ${card.attack} / HP ${card.health}</span>` : ''}
      </div>
      <div class="tt-desc">${card.description}</div>
      <div class="tt-flavor">${card.flavor}</div>
    </div>
  `;

  return div;
}

// ── Gallery render ─────────────────────────────────────────────
function renderGallery() {
  const grid = document.getElementById('gallery-grid');
  grid.innerHTML = '';

  const filtered = activeFilter === 'all'
    ? allCards
    : allCards.filter(c => c.type === activeFilter);

  // Sort by cost, then name
  const sorted = [...filtered].sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));

  const copyCounts = getCopyCounts();

  sorted.forEach(card => {
    const count = copyCounts[card.id] || 0;
    const isMaxed = count >= MAX_COPIES;

    const wrap = document.createElement('div');
    wrap.className = `gallery-card-wrap${isMaxed ? ' maxed' : ''}`;

    const cardEl = renderCard(card, 'gallery');
    if (isMaxed) cardEl.classList.add('unplayable');
    wrap.appendChild(cardEl);

    if (count > 0) {
      const countEl = document.createElement('div');
      countEl.className = 'copy-count';
      countEl.textContent = count;
      wrap.appendChild(countEl);
    }

    wrap.addEventListener('click', () => addCardToDeck(card.id));
    grid.appendChild(wrap);
  });
}

// ── Deck management ────────────────────────────────────────────
function getCopyCounts() {
  const counts = {};
  deck.forEach(id => { counts[id] = (counts[id] || 0) + 1; });
  return counts;
}

function addCardToDeck(cardId) {
  if (deck.length >= DECK_SIZE) {
    showToast(`Deck is full! (${DECK_SIZE} cards max)`, 'warning');
    return;
  }
  const count = deck.filter(id => id === cardId).length;
  if (count >= MAX_COPIES) {
    showToast('You can only have 2 copies of each card.', 'warning');
    return;
  }
  deck.push(cardId);
  renderDeck();
  renderGallery();
  updateDeckHeader();
}

function removeCardFromDeck(cardId) {
  const idx = deck.lastIndexOf(cardId);
  if (idx !== -1) deck.splice(idx, 1);
  renderDeck();
  renderGallery();
  updateDeckHeader();
}

function updateDeckHeader() {
  const countEl = document.getElementById('deck-count');
  const fill = document.getElementById('deck-progress-fill');
  const pct = (deck.length / DECK_SIZE) * 100;

  countEl.textContent = `${deck.length} / ${DECK_SIZE}`;
  fill.style.width = `${pct}%`;

  if (deck.length === DECK_SIZE) {
    countEl.className = 'deck-count-text valid';
    fill.classList.remove('invalid');
  } else {
    countEl.className = 'deck-count-text invalid';
    fill.classList.add('invalid');
  }
}

// ── Deck list render ───────────────────────────────────────────
function renderDeck() {
  const listEl = document.getElementById('deck-list');
  listEl.innerHTML = '';

  // Aggregate unique cards with counts
  const copyCounts = getCopyCounts();
  const uniqueIds = [...new Set(deck)];
  // Sort by cost
  uniqueIds.sort((a, b) => {
    const ca = allCards.find(c => c.id === a);
    const cb = allCards.find(c => c.id === b);
    return (ca?.cost || 0) - (cb?.cost || 0) || a.localeCompare(b);
  });

  uniqueIds.forEach(id => {
    const card = allCards.find(c => c.id === id);
    if (!card) return;
    const count = copyCounts[id];
    const color = TYPE_COLORS[card.type] || '#555';

    const entry = document.createElement('div');
    entry.className = 'deck-entry';
    entry.innerHTML = `
      <div class="de-cost">${card.cost}</div>
      <div class="de-dot" style="background:${color}"></div>
      <div class="de-name">${card.name}</div>
      <div class="de-copies">×${count}</div>
      <div class="de-remove">✕</div>
    `;
    entry.querySelector('.de-remove').addEventListener('click', (e) => {
      e.stopPropagation();
      removeCardFromDeck(id);
    });
    entry.addEventListener('click', () => removeCardFromDeck(id));
    listEl.appendChild(entry);
  });

  if (uniqueIds.length === 0) {
    listEl.innerHTML = `<p style="color:var(--text-dim);font-size:0.8rem;text-align:center;padding:2rem;">Click cards to add them.</p>`;
  }
}

// ── Save / Load ────────────────────────────────────────────────
function saveDeck() {
  if (deck.length !== DECK_SIZE) {
    showToast(`Deck needs exactly ${DECK_SIZE} cards (currently ${deck.length}).`, 'error');
    return;
  }
  localStorage.setItem('wc_deck', JSON.stringify(deck));
  const statusEl = document.getElementById('save-status');
  statusEl.textContent = '✅ Deck saved!';
  statusEl.className = 'saved';
  showToast('Deck saved successfully!');
  setTimeout(() => { statusEl.textContent = ''; statusEl.className = ''; }, 3000);
}

function loadDeck() {
  const saved = localStorage.getItem('wc_deck');
  if (saved) {
    try {
      deck = JSON.parse(saved);
    } catch { deck = []; }
  }
}

// ── Filter tabs ────────────────────────────────────────────────
document.getElementById('filter-tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('.filter-tab');
  if (!tab) return;
  document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
  tab.classList.add('active');
  activeFilter = tab.dataset.type;
  renderGallery();
});

// ── Buttons ────────────────────────────────────────────────────
document.getElementById('btn-save-deck').addEventListener('click', saveDeck);
document.getElementById('btn-clear-deck').addEventListener('click', () => {
  if (confirm('Clear your entire deck?')) {
    deck = [];
    renderDeck();
    renderGallery();
    updateDeckHeader();
  }
});

// ── Init ───────────────────────────────────────────────────────
async function init() {
  try {
    const res = await fetch('/api/cards');
    allCards = await res.json();
  } catch {
    showToast('Could not load cards from server.', 'error');
    allCards = [];
  }
  loadDeck();
  renderGallery();
  renderDeck();
  updateDeckHeader();
}

init();

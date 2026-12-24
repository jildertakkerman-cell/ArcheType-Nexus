/* ==========================================================================
   ReplayBrowser — plays a duel move by move on one field with both players.
   In the Match report (pages/Replay-Analyzer.html) it's a compact panel; full
   screen lays the same player out as the Board studio, with both hands, life
   points, a timeline and tabs. Styles: assets/css/replay-board.css.

   It takes a move log in the board's terms: rbBoardLog(analysis.moveLog) for an
   analysis, ReplayV2.toMoveLog(combo) for a v2 replay combo. Each entry is one
   discrete game action.

   moveLog entry shape:
   {
     type: string,     // maps to ComboSounds event (see SOUND_MAP below)
     turn: number,
     player: 0|1,      // on turn-change steps this is the turn player
     phase: string,    // draw | standby | main1 | battle | main2 | end
     label: string,    // human-readable description shown in the log
     actions: [
       {
         id: string,   // stable unique instance ID assigned by backend
         code: number, // YGOPro passcode (used for card image lookup)
         name: string, // card name (used for CardLoader image + popup)
         player: 0|1,  // which player's board the card belongs to
         from: string, // source zone (canonical name, see ZONE_MAP)
         to: string    // destination zone (canonical name, see ZONE_MAP)
         // Optional, sent by ReplayV2.toMoveLog for v2 replay combos:
         fromPlayer: 0|1,     // board the card was on before (control changes)
         owner: 0|1,          // whose Deck counts the card leaves
         origin: string,      // pile the card starts the duel in (Deck counts)
         overlayHost: string, // id of the Xyz Monster an 'overlay' move attaches to
       }
     ]
   }

   Canonical zone names:
     hand, deck, extra, graveyard, field-spell, banished, overlay
     monster-zone-1 … monster-zone-5
     spell-zone-1 … spell-zone-5
     extra-monster-zone-left, extra-monster-zone-right
   ========================================================================== */

const REPLAY_SOUND_MAP = {
    'draw':                   'draw',
    'normal-summon':          'normal-summon',
    'special-summon':         'special-summon',
    'synchro-summon':         'synchro',
    'xyz-summon':             'xyz',
    'fusion-summon':          'fusion',
    'contact-fusion':         'contact-fusion',
    'link-summon':            'link',
    'ritual-summon':          'ritual',
    'pendulum-summon':        'pendulum',
    'tribute':                'tribute',
    'effect-activate':        'effect',
    'effect-negate':          'negate',
    'effect-disabled':        'negate',
    'attack':                 'attack',
    'lp-damage':              'lp-damage',
    'lp-cost':                'lp-damage',
    'lp-recover':             'lp-recover',
    'tribute-summon':         'tribute',
    'flip-summon':            'normal-summon',
    'send-to-gy':             'to-gy',
    'banish':                 'to-banish',
    'cease-to-exist':         'to-banish',
    'add-to-hand':            'to-hand',
    'equip':                  'equip',
    'set':                    'place',
    'set-monster':            'place',
    'move':                   'place',
    'attach-material':        'attach',
    'return-to-extra':        'to-hand',
    'return-to-deck':         'to-hand',
    'return-to-hand':         'to-hand',
    'position-change':        'step',
    'stat-change':            'effect',
    'phase-change':           'step',
    'turn-change':            'step',
    'game-over':              'combo-complete',
};

// Phase ids as emitted by the backend's move_log_builder (all battle steps collapse to 'battle').
const REPLAY_PHASES = [
    { id: 'draw',    short: 'DP', name: 'Draw Phase' },
    { id: 'standby', short: 'SP', name: 'Standby Phase' },
    { id: 'main1',   short: 'M1', name: 'Main Phase 1' },
    { id: 'battle',  short: 'BP', name: 'Battle Phase' },
    { id: 'main2',   short: 'M2', name: 'Main Phase 2' },
    { id: 'end',     short: 'EP', name: 'End Phase' },
];

const RB_NEGATIONS = new Set(['effect-negate', 'effect-disabled']);

const RB_CARD_BACK = 'https://images.ygoprodeck.com/images/cards/back_high.jpg';

const RB_ICONS = {
    left: '<path d="M20 12H5M11 5l-7 7 7 7"/>',
    right: '<path d="M4 12h15M13 5l7 7-7 7"/>',
    play: '<path d="M7 4l13 8-13 8z" fill="currentColor"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    prev: '<path d="M18 5l-9 7 9 7z" fill="currentColor"/><path d="M6 5v14"/>',
    next: '<path d="M6 5l9 7-9 7z" fill="currentColor"/><path d="M18 5v14"/>',
    first: '<path d="M20 5l-7 7 7 7M11 5l-7 7 7 7"/>',
    last: '<path d="M4 5l7 7-7 7M13 5l7 7-7 7"/>',
    full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    small: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
    down: '<path d="M12 4v11M7 11l5 5 5-5M4 20h16"/>',
    up: '<path d="M12 16V5M7 9l5-5 5 5M4 20h16"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="M6 6l12 12"/>',
    sword: '<path d="M20 4L8.5 15.5M5 12l7 7M7.5 16.5L4 20"/>',
    heart: '<path d="M12 20s-7.500-4.600-7.500-10A4.300 4.300 0 0112 7.200 4.300 4.300 0 0119.500 10c0 5.400-7.500 10-7.500 10z"/>',
    sound: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9a4 4 0 010 6"/>',
    muted: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9.500l5 5M22 9.500l-5 5"/>',
    music: '<path d="M9 18V6l11-2v12"/><circle cx="6.500" cy="18" r="2.500"/><circle cx="17.500" cy="16" r="2.500"/>',
};
const rbIcon = (name, size = 18) => `<svg class="rb-icon" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24">${RB_ICONS[name]}</svg>`;

const rbEscape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rbUnescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');

// The transition a token sits at while it's just moving between zones. Any code
// that swaps this out for a transient effect has to put it back afterwards,
// otherwise the card stops animating its zone-to-zone travel for good.
const TOKEN_TRANSITION = 'left 0.5s cubic-bezier(0.34,1.56,0.64,1), '
                       + 'top 0.5s cubic-bezier(0.34,1.56,0.64,1), '
                       + 'width 0.3s, height 0.3s, opacity 0.3s';

// passcode → ctype class suffix ('monster' | 'spell' | 'trap' | 'extra').
// Module-level so it survives rebuilds and re-scrubs of the same replay.
const RB_TYPE_CACHE = new Map();

// passcode → resolved art URL, for the fallback path only (the metadata cache
// covers the common case). Keeps repeat copies of a card off the network.
const RB_IMAGE_CACHE = new Map();

// CardLoader hands back YGOProDeck-style type strings ("Effect Monster",
// "Quick-Play Spell", "Link Monster", …); collapse them to the four buckets
// the .ctype-* styles are written against.
function rbCardTypeClass(typeString) {
    const t = String(typeString || '');
    if (/Spell/i.test(t)) return 'spell';
    if (/Trap/i.test(t)) return 'trap';
    if (/Fusion|Synchro|Xyz|Link/i.test(t)) return 'extra';
    return 'monster';
}

// Every zone short-name that exists on a board, in no particular order.
// Used to measure the whole board's geometry in one pass.
const RB_ZONE_SHORTS = [
    'em-left', 'em-right', 'field', 'banish', 'gy', 'extra', 'deck', 'hand',
    'm1', 'm2', 'm3', 'm4', 'm5',
    's1', 's2', 's3', 's4', 's5',
];

// Real Yu-Gi-Oh! card proportions (width ÷ height).
const CARD_ASPECT = 59 / 86;

const ZONE_MAP = {
    'hand':                      'hand',
    'deck':                      'deck',
    'extra':                     'extra',
    'graveyard':                 'gy',
    'banished':                  'banish',
    'field-spell':               'field',
    'monster-zone-1':            'm1',
    'monster-zone-2':            'm2',
    'monster-zone-3':            'm3',
    'monster-zone-4':            'm4',
    'monster-zone-5':            'm5',
    'spell-zone-1':              's1',
    'spell-zone-2':              's2',
    'spell-zone-3':              's3',
    'spell-zone-4':              's4',
    'spell-zone-5':              's5',
    'extra-monster-zone-left':   'em-left',
    'extra-monster-zone-right':  'em-right',
    // 'overlay' is deliberately absent — materials are handled separately by
    // _attachMaterial. Mapping it to a zone is what used to dump them in the GY.
};

// An analysis log (the back end's buildMoveLog) in the terms the board works in.
// ReplayV2.toMoveLog already hands its logs over this way.
//   - `player` on a move is the half the card was on before it, and `controller` the
//     half it's on after, left out when that is the owner's (the id's p1-/p2- prefix).
//     Logs from before `controller` existed never have it: those keep `player`.
//   - Xyz Materials are in 'xyz-overlay', under `attachedTo` when it isn't this
//     entry's own Xyz Monster.
//   - Tokens come from 'unknown'. They appear where they land.
//   - A negation isn't a move (`still`). Its card is the one that was activated, but when
//     that card has left its zone by then, the entry has a made-up id for it.
function rbBoardLog(moveLog) {
    const saysWho = moveLog.some(s => (s.actions || []).some(a => a.controller !== undefined));
    const zone = z => (z === 'xyz-overlay' ? 'overlay' : z);
    const sides = new Map();   // id → the half the card is on
    let chain = [];            // the activations of the chain so far
    return moveLog.map(step => {
        const negation = RB_NEGATIONS.has(step.type);
        const actions = (step.actions || []).map(a => {
            const out = Object.assign({}, a, { from: zone(a.from), to: zone(a.to), isToken: a.isToken ?? a.name === 'Token' });
            if (a.attachedTo) out.overlayHost = a.attachedTo;
            if (saysWho) {
                out.owner = String(a.id).startsWith('p2-') ? 1 : 0;
                out.player = a.controller ?? out.owner;
                out.fromPlayer = sides.get(a.id) ?? out.owner;
                sides.set(a.id, out.player);
            }
            if (a.from === 'unknown') {
                out.from = out.to;
                out.fromPlayer = out.player;
            }
            if (negation) {
                const activated = chain.find(c => c.link === step.chainLink && c.code === a.code);
                if (activated) out.id = activated.id;
                out.still = true;
            }
            return out;
        });
        if (step.type === 'effect-activate' && step.chainLink && actions[0]) {
            chain = chain.filter(c => c.link < step.chainLink);
            chain.push({ link: step.chainLink, id: actions[0].id, code: actions[0].code });
        }
        return Object.assign({}, step, { actions });
    });
}

class ReplayBrowser {
    /**
     * @param {object} [options]
     * @param {Array}  [options.decks]     analysis.decks — [{main:[code], extra:[code]}, …].
     *                                     Only used for the deck/extra remaining counts;
     *                                     those counts are hidden when it's absent.
     * @param {object} [options.cardMeta]  live passcode → {type, atk, def, linkval} map.
     * @param {Function} [options.fetchMeta] batch loader that fills cardMeta.
     * @param {boolean} [options.stableIds] every id is one physical copy for the
     *                                     whole duel (v2 replay combos), so never
     *                                     re-pair a "new" id with a lookalike token.
     * @param {number[]} [options.startLP]  what each player starts on; 8000 when absent.
     * @param {object} [options.report]    ReplayReport.build() of this log, for the timeline.
     * @param {string} [options.result]    how the duel ended, for the full-screen header.
     * @param {Array}  [options.panels]    more full-screen tabs: { id, label, render(element) }.
     * @param {Array}  [options.actions]   more full-screen buttons: { icon, label, primary, run() }.
     * @param {function(number)} [options.onStep]  the board is at another move.
     *
     * cardMeta/fetchMeta are injected rather than reached for as globals so this
     * stays a standalone component — it degrades to per-card CardLoader lookups
     * when they aren't supplied.
     */
    constructor(containerId, moveLog, playerNames, options = {}) {
        this.containerId = containerId;
        this.moveLog = moveLog;
        this.playerNames = playerNames || ['Player 1', 'Player 2'];
        this.decks = options.decks || null;
        this.cardMeta = options.cardMeta || null;
        this.fetchMeta = options.fetchMeta || null;
        this.stableIds = !!options.stableIds;
        this.startLP = options.startLP || [8000, 8000];
        this.report = options.report || null;
        this.result = options.result || '';
        this.art = options.art || [];   // per player, a card picture to colour the backdrop with
        this.panels = options.panels || [];
        this.actions = options.actions || [];
        this.onStep = options.onStep || null;
        this.currentIndex = -1;
        this.tokens = new Map();    // id → { el, player, zone }
        this.isPlaying = false;
        this.playInterval = null;
        this.speed = 1200;
        this.isFullscreen = false;
        this.el = null;              // the whole player; it moves to the overlay for full screen
        this.mat = null;             // the field and both hands: what tokens are placed on
        this.tokenLayer = null;
        this.chart = null;
        this.resizeObserver = null;
        this._listeners = new AbortController();   // for what's on document or window
        this._turnPlayer = null;    // 0|1, taken from the latest turn-change step
        this._lastSummonedId = null; // fallback host for late-attaching Xyz materials
        this._openZoneView = null;   // { player, short } of the pile that's open, if any
        this._geom = null;           // cached board geometry, see _measureGeometry
        // How much of a zone a card fills. Tunable in one place now that every
        // layout derives its card size from the measured zone.
        this.zoneFill = 0.92;
    }

    /* ------------------------------------------------------------------
       Board geometry — measured once per layout, not once per token
       ------------------------------------------------------------------ */

    // Positioning used to call getBoundingClientRect twice per token on every
    // step, interleaved with style writes — a forced reflow per card. The board
    // only actually changes shape on resize and going full screen, so measure it
    // there and let positioning read from this cache.
    _measureGeometry() {
        const mat = this.mat.getBoundingClientRect();
        // Not laid out (the page is still hidden): leave it unmeasured so we retry
        // rather than caching garbage.
        if (!mat.width || !mat.height) return null;

        const zones = {};
        ['p1', 'p2'].forEach(prefix => {
            for (const short of RB_ZONE_SHORTS) {
                const id = `rb-${prefix}-${short}`;
                const el = document.getElementById(id);
                if (!el) continue;
                const r = el.getBoundingClientRect();
                zones[id] = { left: r.left - mat.left, top: r.top - mat.top, width: r.width, height: r.height };
            }
        });
        // Every zone is the same size, so there's one size for an upright card and one
        // for a card on its side: a banished one, or a monster in Defense Position.
        const cell = zones['rb-p1-m1'];
        const card = { up: this._fitCard(cell), side: this._fitCard({ width: cell.height, height: cell.width }) };
        this._geom = { zones, card, width: mat.width, height: mat.height };
        this.mat.style.setProperty('--cw', `${card.up.w}px`);
        this.mat.style.setProperty('--ch', `${card.up.h}px`);
        this.mat.classList.toggle('is-small', card.up.w < 52);
        return this._geom;
    }

    _zoneGeom(zoneElId) {
        const geom = this._geom || this._measureGeometry();
        return geom && geom.zones[zoneElId] || null;
    }

    // Cards keep true 59:86 proportions in every layout
    _fitCard({ width, height }) {
        const maxW = Math.floor(width * this.zoneFill);
        const maxH = Math.floor(height * this.zoneFill);
        return maxW / CARD_ASPECT <= maxH
            ? { w: maxW, h: Math.round(maxW / CARD_ASPECT) }
            : { w: Math.round(maxH * CARD_ASPECT), h: maxH };
    }

    /* ------------------------------------------------------------------
       Card metadata — ATK/DEF/type, resolved once up front
       ------------------------------------------------------------------ */

    // Every passcode the replay will ever show is known before the first step,
    // so pull them all in one batched pass instead of firing a lookup per token
    // as it appears. Fire-and-forget: tokens render immediately and pick up
    // their stats via _refreshAllStats when this lands.
    _prefetchCardData() {
        if (!this.fetchMeta) return;
        const codes = new Set();
        this.moveLog.forEach(step => {
            (step.actions || []).forEach(a => { if (a.code > 0) codes.add(a.code); });
        });
        if (!codes.size) return;

        Promise.resolve(this.fetchMeta([...codes]))
            .then(() => this._refreshAllStats())
            .catch(() => {});
    }

    _meta(code) {
        if (!code || !this.cardMeta) return null;
        return this.cardMeta[code] || null;
    }

    buildUI() {
        const container = document.getElementById(this.containerId);
        if (!container) return;
        const [p1, p2] = this.playerNames.map(rbEscape);
        const tool = (id, icon, label, extra = '') =>
            `<button type="button" class="rb-tool${extra}" id="${id}" aria-label="${label}" title="${label}">${rbIcon(icon)}</button>`;
        const player = (p, name) => `
            <div class="rb-player" id="rb-p${p}-player">
                <span class="rb-dot is-p${p}" aria-hidden="true"></span>
                <b class="rb-name">${name}</b>
                <span class="rb-has"><button type="button" class="rb-inhand" id="rb-p${p}-inhand"></button><span class="rb-onfield rb-studio" id="rb-p${p}-onfield"></span></span>
                <span class="rb-lp" id="rb-p${p}-lpline"><b id="rb-p${p}-lp"></b> <span class="rb-lp-unit">LP</span></span>
                <span class="rb-badge rb-studio" id="rb-p${p}-badge" hidden></span>
            </div>`;

        container.innerHTML = `
            <section class="rb" data-view="panel" aria-label="The duel, move by move">
                <header class="rb-head">
                    ${tool('rb-exit', 'left', 'Back to the report', ' rb-studio')}
                    <div class="rb-heading">
                        <h2 id="rb-turn-label"></h2>
                        <p class="rb-versus rb-studio"><b>${p1} against ${p2}</b> <span>${rbEscape(this.result)}</span></p>
                        <span class="rb-counter" id="rb-step-counter"></span>
                    </div>
                    <div class="rb-tools">
                        ${tool('rb-music', 'music', 'Music')}
                        ${tool('rb-sound', 'sound', 'Sound')}
                        ${this.actions.map((a, i) => `<button type="button" class="rb-tool rb-studio${a.primary ? ' is-primary' : ''}" data-action="${i}" title="${rbEscape(a.label)}" aria-label="${rbEscape(a.label)}">${rbIcon(a.icon)}${a.primary ? `<span>${rbEscape(a.label)}</span>` : ''}</button>`).join('')}
                        ${tool('rb-fullscreen-toggle', 'full', 'Full screen')}
                    </div>
                </header>

                <div class="rb-backdrop" aria-hidden="true">
                    ${[0, 1].map(p => (this.art[p] ? `<img class="is-p${p + 1}" src="${rbEscape(this.art[p])}" alt="" onerror="this.remove()">` : '')).join('')}
                </div>

                <div class="rb-main">
                    ${player(2, p2)}
                    ${this._matHTML()}
                    <div class="rb-chain-side rb-studio" id="rb-chain-side"></div>
                    ${player(1, p1)}
                </div>

                <div class="rb-now" id="rb-now">
                    <span class="rb-now-art rb-studio" id="rb-now-art" aria-hidden="true"></span>
                    <p id="rb-log" aria-live="polite"></p>
                    <div class="rb-chain-now" id="rb-chain-now"></div>
                </div>

                <aside class="rb-side rb-studio" id="rb-side">
                    <div class="rb-tabs" role="group" aria-label="About this duel">
                        ${[{ id: 'moves', label: 'Moves' }, ...this.panels].map(t => `<button type="button" data-tab="${t.id}" aria-pressed="false" aria-controls="rb-panel-${t.id}">${t.label}</button>`).join('')}
                    </div>
                    <div class="rb-panels" id="rb-panels">
                        <div class="rb-panel" id="rb-panel-moves" hidden><ol class="rb-moves" id="rb-log-list"></ol></div>
                        ${this.panels.map(t => `<div class="rb-panel" id="rb-panel-${t.id}" hidden></div>`).join('')}
                    </div>
                </aside>

                <footer class="rb-foot">
                    <div class="rb-transport">
                        ${tool('rb-prev-turn', 'first', 'Previous turn')}
                        ${tool('rb-prev-step', 'prev', 'Previous move')}
                        ${tool('rb-play', 'play', 'Play', ' rb-play')}
                        ${tool('rb-next-step', 'next', 'Next move')}
                        ${tool('rb-next-turn', 'last', 'Next turn')}
                    </div>
                    <div class="rb-settings rb-studio">
                        <label for="rb-speed">Speed</label>
                        <input type="range" id="rb-speed" min="400" max="2400" step="200" value="${2800 - this.speed}">
                        <span id="rb-count"></span>
                    </div>
                    <div class="rb-scrub rb-studio">
                        <p class="rb-legend">
                            <span>Cards in hand and on the field</span>
                            <span class="rb-key"><i class="rb-dot is-p1"></i>${p1} <b id="rb-p1-total"></b></span>
                            <span class="rb-key"><i class="rb-dot is-p2"></i>${p2} <b id="rb-p2-total"></b></span>
                            <span class="rb-key is-stop">${rbIcon('ban', 14)}effect stopped</span>
                        </p>
                        <div id="rb-timeline"></div>
                    </div>
                </footer>
            </section>
        `;

        this.el = container.querySelector('.rb');
        this.mat = container.querySelector('.rb-mat');
        this.tokenLayer = container.querySelector('.rb-tokens');

        this._setupChain();
        this._markChains();
        this._populateLogList();
        this._wireControls();
        this._wireTabs();
        this._wireZoneClicks();
        this._setupResizeObserver();
        this._syncMusic();
        this._prefetchCardData();
        this._hideUntrackedLifePoints();
        if (this.report && typeof DuelChart !== 'undefined') {
            this.chart = new DuelChart(document.getElementById('rb-timeline'), this.report, { stopMarks: true, seek: i => this.goTo(i) });
        }

        // Like a video, it opens on a still from the middle, and plays from the start
        this._rebuildTo(this._stillIndex());
        this._isStill = true;
        this._log('Press Play to watch from the start, or pick a turn.');
    }

    // The opening hands are dealt before the first turn
    _firstIndex() {
        return Math.max(-1, this.moveLog.findIndex(s => s.type === 'turn-change') - 1);
    }

    // The main moment of the turn with the fullest field
    _stillIndex() {
        const { turns = [], cards } = this.report || {};
        const onField = t => cards[t.key].field[0] + cards[t.key].field[1];
        const fullest = turns.reduce((best, t) => (best && onField(best) >= onField(t) ? best : t), null);
        return fullest ? fullest.key : this._firstIndex();
    }

    // A log that doesn't track life points (v2 replay combos) would show the
    // starting LP all duel, which reads as a fact; show nothing instead.
    _hideUntrackedLifePoints() {
        if (!this.stableIds || this.moveLog.some(s => String(s.type || '').startsWith('lp-'))) return;
        ['rb-p1-lpline', 'rb-p2-lpline'].forEach(id => { document.getElementById(id).hidden = true; });
    }

    // One field for both players, seen from player 1's side: player 2's zones run
    // the other way, and the Extra Monster Zones are the same two for both.
    _matHTML() {
        const zone = (id, kind = '', inner = '') => `<div class="rb-zone${kind && ` is-${kind}`}" id="rb-${id}">${inner}</div>`;
        const pile = (id, kind, label) => zone(id, kind, `<i class="rb-back"></i><span class="rb-pile"><span>${label}</span> <b></b></span>`);
        const row = (p, kind) => [1, 2, 3, 4, 5].map(n => zone(`p${p}-${kind}${n}`));
        const extra = (own, theirs) => zone(`p1-em-${own}`, 'extra-zone', `<i class="rb-same" id="rb-p2-em-${theirs}"></i>`);
        const none = '<div></div>';
        return `
            <div class="rb-mat" id="rb-mat">
                <div class="rb-hand is-p2" id="rb-p2-hand"></div>
                <div class="rb-field">
                    ${pile('p2-deck', 'pile', 'Deck')}${row(2, 's').reverse().join('')}${pile('p2-extra', 'pile', 'Extra')}
                    ${pile('p2-gy', 'pile', 'GY')}${row(2, 'm').reverse().join('')}${zone('p2-field', 'field-zone')}
                    ${pile('p2-banish', 'pile', 'Banished')}${none}${extra('left', 'right')}${none}${extra('right', 'left')}${none}${pile('p1-banish', 'pile', 'Banished')}
                    ${zone('p1-field', 'field-zone')}${row(1, 'm').join('')}${pile('p1-gy', 'pile', 'GY')}
                    ${pile('p1-extra', 'pile', 'Extra')}${row(1, 's').join('')}${pile('p1-deck', 'pile', 'Deck')}
                </div>
                <div class="rb-hand is-p1" id="rb-p1-hand"></div>
                <div class="rb-tokens"></div>
                <svg class="rb-arrow" id="rb-arrow" aria-hidden="true"></svg>
                <!-- What's in a clicked pile or hand -->
                <div class="rb-zoneview" id="rb-zoneview" role="dialog" aria-labelledby="rb-zoneview-title" hidden>
                    <div class="rb-zoneview-header">
                        <span id="rb-zoneview-title"></span>
                        <button type="button" class="rb-zoneview-close" id="rb-zoneview-close" aria-label="Close" title="Close">&times;</button>
                    </div>
                    <ul class="rb-zoneview-list" id="rb-zoneview-list"></ul>
                </div>
            </div>`;
    }

    /* ------------------------------------------------------------------
       Chains: the stack and the seals are chain-display.js, the frames
       come from ReplayV2.chainFrames()
       ------------------------------------------------------------------ */

    _setupChain() {
        this.chain = null;
        this.chainFrames = [];
        if (typeof ReplayV2 === 'undefined' || typeof ChainDisplay === 'undefined') return;

        // An analysis log has the negations as entries of their own, a v2 replay on the activation
        this.chainFrames = ReplayV2.chainFrames(this.moveLog.map(step => {
            const card = step.actions?.[0];
            if (step.type === 'effect-activate' && step.chainLink && card) {
                return {
                    link: step.chainLink, card: card.id, player: step.player ?? card.player,
                    negated: !!step.negated, disabled: !!step._isNegated && !step.negated,
                };
            }
            if (step.type === 'effect-negate' || step.type === 'effect-disabled') return { voids: step.chainLink };
            return { by: step.causedBy };
        }));
        if (!this.chainFrames.some(Boolean)) return;

        const cards = new Map();
        this.moveLog.forEach(step => (step.actions || []).forEach(a => {
            if (step.type === 'effect-activate' && !cards.has(a.id)) cards.set(a.id, a);
        }));
        this.chain = new ChainDisplay(document.getElementById('rb-chain-now'), {
            token: id => this.tokens.get(id)?.el || null,
            card: id => {
                const { name, isToken, code } = cards.get(id) || {};
                return { name: name || 'Card', art: name ? this._resolveImageUrl(name, isToken, code) : null };
            },
            open: (e, name, id) => this._onTokenClick(e, id, name),
            log: text => this._log(text),
            sound: (event, detail) => {
                if (typeof ComboSounds !== 'undefined') ComboSounds.play(event, detail);
            },
            negated: id => this._applyEffectAnimation({ id }, 'effect-negate'),
        });
        this.el.classList.add('has-chains');   // keeps room for the stack
        this._placeChain();
    }

    // Beside the move's own line under the board, or on a wide full screen between
    // the two players' life points.
    _placeChain() {
        if (!this.chain) return;
        const wide = this.isFullscreen && window.matchMedia('(min-width: 1181px)').matches;
        this.chain.place(document.getElementById(wide ? 'rb-chain-side' : 'rb-chain-now'));
    }

    _isPhone() {
        return window.matchMedia('(max-width: 760px)').matches;
    }

    _showChain(options) {
        if (this.chain) this.chain.show(this.chainFrames[this.currentIndex], options);
    }

    // What an entry is to its chain, in the move list. A chain of one link says nothing.
    _chainChip(i) {
        const frame = this.chainFrames[i];
        if (frame && frame.link && frame.as) {
            const what = { activate: '', cost: ' cost', effect: ' resolves' }[frame.as];
            return `<span class="rb-chip">Link ${frame.link}${what}</span>`;
        }
        const step = this.moveLog[i];
        return step.type === 'effect-activate' && step._inChain ? `<span class="rb-chip">Link ${step.chainLink}</span>` : '';
    }

    // Which activations were negated, and which are in a chain of two links or more
    _markChains() {
        let chain = [];
        this.moveLog.forEach(step => {
            if (!step.chainLink) return;
            if (step.type === 'effect-activate') {
                chain = chain.filter(s => s.chainLink < step.chainLink);
                chain.push(step);
                if (chain.length > 1) chain.forEach(s => { s._inChain = true; });
            } else if (RB_NEGATIONS.has(step.type)) {
                const hit = chain.find(s => s.chainLink === step.chainLink);
                if (hit) hit._isNegated = true;
            }
        });
    }

    _populateLogList() {
        const list = document.getElementById('rb-log-list');
        const isMarker = s => s.type === 'turn-change' || s.type === 'phase-change';
        let html = '';
        this.moveLog.forEach((step, i) => {
            if (step.type === 'turn-change') {
                html += `<li class="rb-moves-turn"><b>Turn ${step.turn}</b> ${rbEscape(this.playerNames[step.player] ?? '')}</li>`;
                return;
            }
            if (step.type === 'phase-change') {
                // Most phases go by without a move
                const next = this.moveLog[i + 1];
                if (next && !isMarker(next)) html += `<li class="rb-moves-phase">${rbEscape(this._phaseName(step.phase))}</li>`;
                return;
            }
            const card = (step.actions || [])[0];
            const link = step.chainLink > 1 ? ' is-answer' : '';
            const stopped = step._isNegated || step.negated ? ' is-stopped' : '';
            const icon = { 'effect-negate': 'ban', 'effect-disabled': 'ban', attack: 'sword' }[step.type];
            const art = card && card.code
                ? `<img src="${this._smallArt(card.code)}" alt="" loading="lazy" class="is-p${card.player === 1 ? 2 : 1}">`
                : `<span class="rb-move-icon">${rbIcon(String(step.type).startsWith('lp-') ? 'heart' : 'right', 16)}</span>`;
            html += `<li><button type="button" class="rb-move${link}${stopped}" data-step="${i}">
                ${art}
                <span class="rb-move-text">${icon ? rbIcon(icon, 14) : ''}${this._chainChip(i)}${rbEscape(this._moveText(step))}${step.effectText ? `<span class="rb-move-effect">${rbEscape(step.effectText)}</span>` : ''}</span>
                <span class="rb-move-number">${i + 1}</span>
            </button></li>`;
        });
        list.innerHTML = html;
        list.addEventListener('click', e => {
            const row = e.target.closest('.rb-move');
            if (row) this.goTo(Number(row.dataset.step));
        });
        list.querySelectorAll('img').forEach(img => img.addEventListener('error', () => { img.src = RB_CARD_BACK; }, { once: true }));
    }

    // A card's picture at list size
    _smallArt(code) {
        const url = this._meta(code)?.ygoImageUrl || `https://images.ygoprodeck.com/images/cards/${code}.jpg`;
        return url.replace('/images/cards/', '/images/cards_small/');
    }

    _phaseName(phase) {
        return REPLAY_PHASES.find(p => p.id === phase)?.name || '';
    }

    // What a step says. v2 logs come with their labels escaped for HTML.
    _moveText(step) {
        if (step.type === 'turn-change') {
            const name = this.playerNames[step.player];
            return name ? `Turn ${step.turn} begins: ${name}` : `Turn ${step.turn} begins`;
        }
        if (step.type === 'phase-change') return this._phaseName(step.phase);
        const label = String(step.label || 'Move')
            .replace(/^\(CL \d+\)\s*/, '')
            .replace(/ changes to DEF position$/, ' changes to Defense Position')
            .replace(/ changes to ATK position$/, ' changes to Attack Position');
        return this.stableIds ? rbUnescape(label) : label;
    }

    _wireControls() {
        const on = (id, run) => { document.getElementById(id).onclick = run; };
        on('rb-prev-turn', () => this._prevTurn());
        on('rb-prev-step', () => this.prevStep());
        on('rb-play', () => this.togglePlay());
        on('rb-next-step', () => this.nextStep());
        on('rb-next-turn', () => this._nextTurn());
        document.getElementById('rb-speed').oninput = (e) => {
            this.speed = 2800 - parseInt(e.target.value); // fuller bar = faster (shorter delay)
            if (this.isPlaying) {
                clearInterval(this.playInterval);
                this.playInterval = setInterval(() => this._autoStep(), this.speed);
            }
        };
        this.el.querySelectorAll('[data-action]').forEach(button => {
            button.onclick = () => this.actions[Number(button.dataset.action)].run();
        });

        const showOn = (id, enabled, icon, name) => {
            const button = document.getElementById(id);
            if (!button) return;
            button.innerHTML = rbIcon(icon);
            button.classList.toggle('is-off', !enabled);
            button.setAttribute('aria-pressed', String(enabled));
            button.title = `${name} ${enabled ? 'on' : 'off'}`;
        };
        const showMuted = muted => showOn('rb-sound', !muted, muted ? 'muted' : 'sound', 'Sound');
        on('rb-sound', () => { if (typeof ComboSounds !== 'undefined') ComboSounds.toggleMute(); });
        document.addEventListener('combo-sounds:mute', e => showMuted(e.detail.muted), { signal: this._listeners.signal });
        showMuted(typeof ComboSounds !== 'undefined' && !!ComboSounds.isMuted);

        showOn('rb-music', this._musicEnabled(), 'music', 'Music');
        on('rb-music', () => {
            const enabled = !this._musicEnabled();
            try { localStorage.setItem('rb-music', enabled ? 'on' : 'off'); } catch (e) {}
            showOn('rb-music', enabled, 'music', 'Music');
            this._syncMusic();
        });
    }

    /* ------------------------------------------------------------------
       The tabs beside the full-screen board. On a phone they're along the
       bottom, and an open one covers the board until it's pressed again.
       ------------------------------------------------------------------ */

    _wireTabs() {
        this.el.querySelector('.rb-tabs').addEventListener('click', e => {
            const id = e.target.closest('button')?.dataset.tab;
            if (id) this._openTab(this._isPhone() && id === this._tab ? null : id);
        });
        this._openTab('moves');
    }

    _openTab(id) {
        this._tab = id;
        document.getElementById('rb-side').classList.toggle('is-open', !!id);
        this.el.querySelectorAll('.rb-tabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === id)));
        this.el.querySelectorAll('.rb-panel').forEach(p => { p.hidden = p.id !== `rb-panel-${id}`; });
        const panel = this.panels.find(p => p.id === id);
        if (panel && !panel.drawn) {
            panel.drawn = true;
            panel.render(document.getElementById(`rb-panel-${id}`));
        }
        // The tabs share one scroll box
        if (id === 'moves') this._followMove(true);
        else document.getElementById('rb-panels').scrollTop = 0;
    }

    // Keep the current move in view, without scrolling the page. A move that's far off
    // comes to the middle at once, one that's near scrolls into view.
    _followMove(centre = false) {
        const box = document.getElementById('rb-panels');
        const row = box && box.querySelector('.rb-move.is-now');
        if (!row || !box.clientHeight || this._tab !== 'moves') return;
        const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
        const below = top + row.offsetHeight - box.clientHeight;
        const isFar = Math.max(-top, below) > box.clientHeight / 2;
        if (centre || isFar) box.scrollTop += top - box.clientHeight / 2 + row.offsetHeight / 2;
        else if (top < 60) box.scrollBy({ top: top - 60, behavior: 'smooth' });
        else if (below > -60) box.scrollBy({ top: below + 60, behavior: 'smooth' });
    }

    // Background music preference — on by default, remembered per browser
    _musicEnabled() {
        try { return localStorage.getItem('rb-music') !== 'off'; } catch (e) { return true; }
    }

    // Music plays for as long as this browser is alive, unless the viewer switched it off.
    // ComboMusic draws the track itself, so which one plays is its business, not ours.
    _syncMusic() {
        if (typeof ComboMusic === 'undefined') return;
        if (!this._destroyed && this._musicEnabled()) ComboMusic.start();
        else ComboMusic.stop();
    }

    _setupResizeObserver() {
        if (!window.ResizeObserver) return;
        this.resizeObserver = new ResizeObserver(() => requestAnimationFrame(() => { if (!this._destroyed) this._relayout(); }));
        this.resizeObserver.observe(this.mat);
    }

    // The board has another size or place: put every card where it belongs now, without
    // it travelling there
    _relayout() {
        this._placeChain();
        this.mat.classList.add('is-resizing');
        this._repositionAll();
        this._drawArrow();
        void this.mat.offsetWidth;
        this.mat.classList.remove('is-resizing');
    }

    _zoneElId(player, zoneName) {
        const p = player === 0 ? 'p1' : 'p2';
        const short = ZONE_MAP[zoneName];
        if (!short) return null;
        return `rb-${p}-${short}`;
    }

    // Tokens are never in the public card database (their name is always the generic
    // "Token" string), so fetch their art directly by passcode instead of by name.
    _resolveImageUrl(name, isToken, code) {
        if (isToken && code) {
            return Promise.resolve(`https://images.ygoprodeck.com/images/cards/${code}.jpg`);
        }

        // The batched metadata already carries an art URL per passcode, including
        // one per alt art. Using it skips CardLoader.getCardImageUrl, which costs
        // a name lookup plus a throwaway <img> probe of the GCS mirror for every
        // single token — dozens of extra round trips over a full replay. It also
        // resolves the *right* art for an alt-art passcode, which a name-based
        // lookup cannot do.
        const meta = this._meta(code);
        if (meta && meta.ygoImageUrl) return Promise.resolve(meta.ygoImageUrl);

        if (RB_IMAGE_CACHE.has(code)) return Promise.resolve(RB_IMAGE_CACHE.get(code));

        if (name && typeof window.CardLoader !== 'undefined') {
            return window.CardLoader.getCardImageUrl(name).then(url => {
                if (url && code) RB_IMAGE_CACHE.set(code, url);
                return url;
            });
        }
        return Promise.resolve(null);
    }

    // Tag the token with its real card type. Every token used to be hardcoded as
    // ctype-monster, which made spells, traps and extra-deck cards impossible to
    // tell apart on the board. The lookup is async, so the token renders as a
    // monster first and corrects itself a moment later; results are cached by
    // passcode so a card only ever costs one lookup per session.
    _applyCardType(el, code) {
        if (!code) return;

        const apply = (ctype) => {
            el.classList.remove('ctype-monster', 'ctype-spell', 'ctype-trap', 'ctype-extra');
            el.classList.add(`ctype-${ctype}`);
        };

        if (RB_TYPE_CACHE.has(code)) {
            apply(RB_TYPE_CACHE.get(code));
            return;
        }
        // The batched prefetch usually has this already.
        const meta = this._meta(code);
        if (meta && meta.type) {
            const ctype = rbCardTypeClass(meta.type);
            RB_TYPE_CACHE.set(code, ctype);
            apply(ctype);
            return;
        }
        if (typeof window.CardLoader === 'undefined' || !window.CardLoader.fetchCardDataById) return;

        window.CardLoader.fetchCardDataById(code).then(data => {
            if (!data) return;
            const ctype = rbCardTypeClass(data.type);
            RB_TYPE_CACHE.set(code, ctype);
            // The token may have been torn down by a scrub while this was in flight.
            if (el.isConnected) apply(ctype);
        }).catch(() => {});
    }

    /* ------------------------------------------------------------------
       ATK/DEF readout — the current values, not the printed ones
       ------------------------------------------------------------------ */

    // Only face-up monsters actually on the field have meaningful stats.
    _showsStats(t) {
        if (!t.zone || t.faceDown) return false;
        // Xyz materials sit in the host's zone but are not monsters on the field —
        // showing their ATK/DEF next to the host's is just noise.
        if (t.overlayOf) return false;
        if (!/-(m[1-5]|em-(left|right))$/.test(t.zone)) return false;
        const meta = this._meta(t.code);
        return !!(meta && /Monster/i.test(meta.type || ''));
    }

    // stat-change labels carry the resulting value ("ATK 1800 → 2300 (+500)"),
    // so read the new number straight off rather than accumulating deltas —
    // accumulating drifts as soon as one step is missed or replayed twice.
    _trackStatChange(action, label) {
        const t = this.tokens.get(action.id);
        if (!t || !label) return;
        const re = /(ATK|DEF)\s+\d+\s*→\s*(\d+)/g;
        let m;
        while ((m = re.exec(label)) !== null) {
            if (m[1] === 'ATK') t.atk = parseInt(m[2], 10);
            else t.def = parseInt(m[2], 10);
        }
        this._updateStats(t);
    }

    // Every overlay a token can carry. Call sites only ever need this one.
    _updateStats(t) {
        this._renderStatBar(t);
        this._renderLinkArrows(t);
        this._renderPendulumScale(t);
    }

    // Link arrows belong to the card, so they live inside the token and rotate
    // with it — on P2's side of the field they correctly point the other way.
    _renderLinkArrows(t) {
        const meta = this._meta(t.code);
        const markers = meta && meta.linkmarkers;
        const onField = t.zone && /-(m[1-5]|em-(left|right))$/.test(t.zone);

        if (!markers || !markers.length || !onField || t.faceDown) {
            if (t.linkEl) { t.linkEl.remove(); t.linkEl = null; }
            return;
        }
        if (t.linkEl) return;   // arrows never change once the card is on the field

        t.linkEl = document.createElement('span');
        t.linkEl.className = 'rb-links';
        t.linkEl.innerHTML = markers
            .map(d => `<i data-d="${String(d).replace(/"/g, '')}"></i>`)
            .join('');
        t.el.appendChild(t.linkEl);
    }

    // A pendulum card in a P zone is covering the zone's scale diamond, so the
    // scale has to be shown on the card itself to be visible at all.
    _renderPendulumScale(t) {
        const meta = this._meta(t.code);
        const inPendulumZone = t.zone && /-(s1|s5)$/.test(t.zone);
        const scale = meta && meta.scale;

        if (scale == null || !inPendulumZone || t.faceDown) {
            if (t.scaleEl) { t.scaleEl.remove(); t.scaleEl = null; }
            return;
        }
        if (!t.scaleEl) {
            t.scaleEl = document.createElement('span');
            t.scaleEl.className = 'rb-scale';
            t.el.appendChild(t.scaleEl);
        }
        t.scaleEl.textContent = scale;
    }

    _renderStatBar(t) {
        if (!this._showsStats(t)) {
            if (t.statEl) { t.statEl.remove(); t.statEl = null; }
            return;
        }

        const meta = this._meta(t.code) || {};
        const atk = t.atk != null ? t.atk : meta.atk;
        // Link monsters have no DEF at all; everything else falls back to printed.
        const isLink = /Link/i.test(meta.type || '');
        const def = isLink ? null : (t.def != null ? t.def : meta.def);

        if (atk == null && def == null) return;

        if (!t.statEl) {
            t.statEl = document.createElement('span');
            t.statEl.className = 'rb-stats';
            t.el.appendChild(t.statEl);
        }

        const buffed = (v, base) => base != null && v != null && v !== base;
        const cls = (v, base) => !buffed(v, base) ? '' : (v > base ? ' up' : ' down');

        t.statEl.innerHTML = isLink
            ? `<b class="${cls(atk, meta.atk).trim()}">${atk ?? '?'}</b><i>LINK-${meta.linkval ?? '?'}</i>`
            : `<b class="${cls(atk, meta.atk).trim()}">${atk ?? '?'}</b>`
              + `<b class="${cls(def, meta.def).trim()}">${def ?? '?'}</b>`;
    }

    // Called when the batched metadata lands — tokens created before it arrived
    // have no stats rendered yet.
    _refreshAllStats() {
        this.tokens.forEach(t => {
            this._applyCardType(t.el, t.code);
            this._turnInPile(t);   // which cards are Pendulum Monsters is only known now
            this._updateStats(t);
        });
        // Card names in an open pile viewer resolve from the same metadata.
        this._updateZoneCounts();
    }

    /* ------------------------------------------------------------------
       Stack zone counts + contents viewer
       ------------------------------------------------------------------ */

    _deckList(player, which) {
        const d = this.decks && this.decks[player];
        return (d && d[which]) || null;
    }

    // Cards that started in the deck (or extra) and are currently somewhere else.
    // Tokens are only created once a card moves, so this is what we can actually
    // account for; the remainder is still in the pile.
    _departed(player, origin, zoneElId) {
        const out = [];
        this.tokens.forEach(t => {
            // A card under the opponent's control still left its owner's Deck.
            if ((t.owner ?? t.player) === player && t.origin === origin && t.zone !== zoneElId) out.push(t.code);
        });
        return out;
    }

    _zoneContents(player, short) {
        const zoneElId = `rb-${player === 0 ? 'p1' : 'p2'}-${short}`;

        if (short === 'gy' || short === 'banish' || short === 'hand') {
            const out = [];
            this.tokens.forEach(t => {
                // Materials sit on top of their host, not in the pile.
                if (t.player === player && t.zone === zoneElId && !t.overlayOf) {
                    // A token drawn from the deck is created before its name is
                    // known, so fall back to the metadata rather than showing a
                    // bare passcode.
                    out.push({ code: t.code, name: t.name || this._nameForCode(t.code),
                               faceDown: t.faceDown });
                }
            });
            return out;
        }

        // Deck / extra deck: whatever the decklist had, minus what has left.
        const which = short === 'deck' ? 'main' : 'extra';
        const list = this._deckList(player, which);
        if (!list) return null;

        const remaining = [...list];
        for (const code of this._departed(player, which === 'main' ? 'deck' : 'extra', zoneElId)) {
            const at = remaining.indexOf(code);
            if (at !== -1) remaining.splice(at, 1);
        }
        return remaining.map(code => ({ code, name: this._nameForCode(code), faceDown: false }));
    }

    _nameForCode(code) {
        const meta = this._meta(code);
        if (meta && meta.name) return meta.name;
        for (const t of this.tokens.values()) {
            if (t.code === code && t.name) return t.name;
        }
        return '';
    }

    _updateZoneCounts() {
        [0, 1].forEach(player => {
            const p = player === 0 ? 'p1' : 'p2';
            ['gy', 'banish', 'deck', 'extra'].forEach(short => {
                const zone = document.getElementById(`rb-${p}-${short}`);
                if (!zone) return;

                // Without a decklist it's better to show no number than a wrong one
                const n = this._zoneContents(player, short)?.length ?? null;
                zone.querySelector('b').textContent = n || '';
                zone.classList.toggle('has-cards', n !== 0);
            });

            let hand = [], onField = 0;
            this.tokens.forEach(t => {
                if (t.player !== player || !t.zone || t.overlayOf) return;
                if (t.zone.endsWith('-hand')) hand.push(t.name || this._nameForCode(t.code));
                else if (/-(m[1-5]|s[1-5]|field|em-left|em-right)$/.test(t.zone)) onField++;
            });
            // The compact panel doesn't draw the hands, so it names a last card
            const inHand = document.getElementById(`rb-${p}-inhand`);
            inHand.textContent = hand.length === 1 && hand[0] && !this.isFullscreen ? `${hand[0]} in hand` : `${hand.length} in hand`;
            inHand.disabled = !hand.length;
            document.getElementById(`rb-${p}-onfield`).textContent = `, ${onField} on the field`;
            document.getElementById(`rb-${p}-total`).textContent = hand.length + onField;
        });

        if (this._openZoneView) this._renderZoneView(this._openZoneView.player, this._openZoneView.short);
    }

    _wireZoneClicks() {
        [0, 1].forEach(player => {
            const p = player === 0 ? 'p1' : 'p2';
            ['gy', 'banish', 'deck', 'extra'].forEach(short => {
                const zone = document.getElementById(`rb-${p}-${short}`);
                if (!zone) return;
                zone.addEventListener('click', () => this._toggleZoneView(player, short));
            });
            document.getElementById(`rb-${p}-inhand`).onclick = () => this._toggleZoneView(player, 'hand');
        });

        const closeBtn = document.getElementById('rb-zoneview-close');
        if (closeBtn) closeBtn.onclick = () => this._closeZoneView();
    }

    _toggleZoneView(player, short) {
        const open = this._openZoneView;
        if (open && open.player === player && open.short === short) {
            this._closeZoneView();
            return;
        }
        this._openZoneView = { player, short };
        this._renderZoneView(player, short);
    }

    _closeZoneView() {
        this._openZoneView = null;
        const panel = document.getElementById('rb-zoneview');
        if (panel) panel.hidden = true;
    }

    _renderZoneView(player, short) {
        const panel = document.getElementById('rb-zoneview');
        const titleEl = document.getElementById('rb-zoneview-title');
        const listEl = document.getElementById('rb-zoneview-list');
        if (!panel || !titleEl || !listEl) return;

        const contents = this._zoneContents(player, short);
        if (contents === null) { this._closeZoneView(); return; }

        const LABELS = { gy: 'Graveyard', banish: 'Banished', deck: 'Deck', extra: 'Extra Deck', hand: 'Hand' };
        titleEl.textContent = `${this.playerNames[player]}: ${LABELS[short]}, ${contents.length} ${contents.length === 1 ? 'card' : 'cards'}`;

        if (!contents.length) {
            listEl.innerHTML = '<li class="rb-zoneview-empty">Empty</li>';
        } else {
            // Deck order is hidden information — showing it sorted avoids implying
            // the viewer knows what the next draw is.
            const rows = short === 'deck' || short === 'extra'
                ? [...contents].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
                : [...contents].reverse();   // GY/banish: most recent on top

            listEl.innerHTML = rows.map(c => `
                <li><button type="button" class="rb-zoneview-item" data-name="${rbEscape(c.name || '')}">
                    <img src="${this._smallArt(c.code)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${RB_CARD_BACK}'">
                    <span>${rbEscape(c.name || `#${c.code}`)}</span>
                </button></li>`).join('');

            listEl.querySelectorAll('.rb-zoneview-item').forEach(li => {
                li.addEventListener('click', (e) => {
                    const n = li.getAttribute('data-name');
                    if (n && typeof window.CardLoader !== 'undefined') window.CardLoader.showPopup(e, n);
                });
            });
        }

        panel.hidden = false;
    }

    // Face-down <-> face-up used to be a hard background-image swap. Turning the
    // card edge-on and changing the art at the halfway point reads as an actual
    // flip. Runs through --tk-fx so the card's orientation is preserved.
    // Art loads are async. A card can be turned face-DOWN between the request and
    // its resolution — most easily by scrubbing, where a draw and a later Set run
    // microseconds apart — and the late write would then reveal a face-down card.
    // Every async art application goes through here so that cannot happen.
    // Clicking a card that is sitting in a pile opens the pile rather than that
    // one card: the top card covers its zone almost all the time, so routing the
    // click to the card left the graveyard and banish piles impossible to browse.
    // The pile list is itself clickable, so the single card is still one click away.
    _onTokenClick(e, id, name) {
        e.stopPropagation();
        const t = this.tokens.get(id);
        const m = t && t.zone && t.zone.match(/^rb-p([12])-(gy|banish|deck|extra)$/);
        if (m) {
            this._toggleZoneView(Number(m[1]) - 1, m[2]);
            return;
        }
        if (name && typeof window.CardLoader !== 'undefined') {
            window.CardLoader.showPopup(e, name);
        }
    }

    _applyArt(id, url) {
        const t = this.tokens.get(id);
        if (!t || !url || t.faceDown) return false;
        t.el.style.backgroundImage = `url('${url}')`;
        return true;
    }

    _flip(t, applyArt, silent = this._silent) {
        if (silent || t._flipping) { applyArt(); return; }
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { applyArt(); return; }

        const el = t.el;
        t._flipping = true;
        el.style.transition = '--tk-fx 0.13s ease-in';
        el.style.setProperty('--tk-fx', 'perspective(600px) rotateY(90deg)');

        setTimeout(() => {
            applyArt();                                   // swapped while edge-on
            el.style.transition = '--tk-fx 0.13s ease-out';
            el.style.removeProperty('--tk-fx');
            setTimeout(() => {
                el.style.transition = TOKEN_TRANSITION;   // hand back zone travel
                t._flipping = false;
            }, 140);
        }, 130);
    }

    _turnFaceDown(t) {
        if (t.faceDown) return;
        t.faceDown = t.el._faceDown = true;
        this._flip(t, () => {
            // It can be face-up again by the time the flip is halfway
            if (t.faceDown) t.el.style.backgroundImage = `url('${RB_CARD_BACK}')`;
        });
        this._updateStats(t);   // face-down cards show no stats
    }

    _turnFaceUp(t, name = t.name) {
        if (!t.faceDown) return;
        t.faceDown = t.el._faceDown = false;
        t.el.classList.remove('card-facedown-defense');
        const wasSilent = this._silent;
        this._resolveImageUrl(name, t.isToken, t.code).then(url => {
            if (url) this._flip(t, () => this._applyArt(t.el.getAttribute('data-rb-id'), url), wasSilent);
        });
        this._updateStats(t);
    }

    // A card put back in the Deck or the Extra Deck shows its back, like the rest of the
    // pile. Only Pendulum Monsters lie face-up in the Extra Deck.
    _turnInPile(t) {
        if (!/-(deck|extra)$/.test(t.zone || '')) return;
        const type = (this._meta(t.code) || {}).type || '';
        if (t.zone.endsWith('-extra') && /Pendulum/i.test(type)) this._turnFaceUp(t);
        else this._turnFaceDown(t);
    }

    _ensureToken(action) {
        const { id, code, name, from, isToken } = action;
        // A new token starts where the card was, which is on another board than
        // `player` when this very move changes its controller.
        const player = action.fromPlayer ?? action.player;

        // If token already exists, check if the card identity changed
        if (this.tokens.has(id)) {
            const t = this.tokens.get(id);
            const isSetAction = action._stepType === 'set' || action._stepType === 'set-monster';
            if (isSetAction) this._turnFaceDown(t);
            else this._turnFaceUp(t, name);
            // Also when it was face-down already, as a card coming from the Deck is
            if (action._stepType === 'set-monster') t.el.classList.add('card-facedown-defense');
            if (code && t.code !== code) {
                // Backend reused this ID for a different card.
                // Remove any hand ghost that was separately tracking the new card code —
                // it was drawn/created when the card first appeared but never moved out
                // because the backend used a different slot for the activation/summon.
                for (const [otherId, otherT] of this.tokens) {
                    if (otherId !== id && otherT.code === code && otherT.player === player
                            && otherT.zone && otherT.zone.endsWith('-hand')) {
                        otherT.el.remove();
                        this.tokens.delete(otherId);
                        break;
                    }
                }
                t.code = code;
                t.isToken = !!isToken;
                t.name = name;
                // Different card in this slot — any tracked buffs belonged to the old one.
                t.atk = null;
                t.def = null;
                this._applyCardType(t.el, code);
                this._updateStats(t);
                // Update the card image
                this._resolveImageUrl(name, t.isToken, t.code).then(url => this._applyArt(id, url));
                // Update click handler
                t.el.onclick = (e) => this._onTokenClick(e, id, name);
            }
            return;
        }

        // Fallback: the backend sometimes assigns a new ID to the same physical card
        // when it transitions zones (e.g. hand → spell zone on activation). Look for
        // an existing token with the same card code at the same from-zone and re-register
        // it under the new ID instead of creating a duplicate. With stable ids a new id
        // is a different copy, and re-pairing would swap two copies of a card.
        if (code > 0 && !this.stableIds) {
            const fromElId = this._zoneElId(player, from);
            if (fromElId) {
                for (const [existingId, t] of this.tokens) {
                    if (t.code === code && t.zone === fromElId && t.player === player) {
                        this.tokens.delete(existingId);
                        this.tokens.set(id, t);
                        t.el.setAttribute('data-rb-id', id);
                        t.isToken = !!isToken;
                        this._applyCardType(t.el, t.code);
                        this._resolveImageUrl(name, t.isToken, t.code).then(url => this._applyArt(id, url));
                        this._ensureToken(action);   // known by this id now: turns it over if need be
                        return;
                    }
                }
            }
        }

        const zoneElId = this._zoneElId(player, from);
        if (!zoneElId) return;

        const el = document.createElement('div');
        el.className = 'card-token ctype-monster';   // corrected by _applyCardType below
        this._applyCardType(el, code);
        el.setAttribute('data-zone', zoneElId);
        el.setAttribute('data-rb-id', id);
        el.style.transition = 'none';
        el.style.backgroundImage = "url('https://images.ygoprodeck.com/images/cards/back_high.jpg')";
        el.style.pointerEvents = 'auto';
        el.style.cursor = 'pointer';

        const isFaceDown = action._stepType === 'set' || action._stepType === 'set-monster';
        el._faceDown = isFaceDown;
        if (action._stepType === 'set-monster') el.classList.add('card-facedown-defense');

        this.tokenLayer.appendChild(el);
        this.tokens.set(id, {
            el, player, zone: zoneElId,
            owner: action.owner ?? player,
            code: code || 0,
            name: name || '',
            isToken: !!isToken,
            faceDown: isFaceDown,
            // The zone this card first appeared from. Used to work out how much
            // of the deck/extra deck is still unaccounted for — tokens only get
            // created once a card moves, so the deck itself is never populated.
            // v2 logs name the starting pile outright.
            origin: action.origin || from || null,
            atk: null,
            def: null,
        });

        this._positionToken(el, zoneElId);

        requestAnimationFrame(() => requestAnimationFrame(() => {
            el.style.transition = TOKEN_TRANSITION;
        }));

        if (!isFaceDown) {
            this._resolveImageUrl(name, isToken, code).then(url => {
                if (this._applyArt(id, url) && el._hovered && typeof window.CardLoader !== 'undefined') {
                    window.CardLoader.showCardPreview(url);
                }
            });
        }

        el.addEventListener('click', (e) => this._onTokenClick(e, id, name));

        el.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            if (name && typeof window.CardLoader !== 'undefined') {
                window.CardLoader.showLargeImageByName(name, e);
            }
        });

        el.addEventListener('mouseenter', () => {
            el._hovered = true;
            if (el._faceDown || typeof window.CardLoader === 'undefined') return;
            const bgUrl = el.style.backgroundImage;
            const m = bgUrl.match(/url\(['"]?([^'"]+)['"]?\)/);
            const url = m ? m[1] : null;
            if (url && !url.includes('back_high')) {
                window.CardLoader.showCardPreview(url);
            }
        });

        el.addEventListener('mouseleave', () => {
            el._hovered = false;
            if (typeof window.CardLoader !== 'undefined') {
                window.CardLoader.hideCardPreview();
            }
        });
    }

    _applyAction(action) {
        if (action.still) return;
        const { id, player, to } = action;
        this._ensureToken(action);

        const t = this.tokens.get(id);
        if (!t) return;

        if ((player === 0 || player === 1) && t.player !== player) this._changeSide(t, player);

        // Xyz materials attach to their host monster — they are NOT in the
        // graveyard, which is where the old 'overlay' → 'gy' zone mapping put
        // them, making an Xyz summon look like it milled its own materials.
        if (to === 'overlay') {
            this._attachMaterial(t, action._overlayHost);
            return;
        }
        if (t.overlayOf) this._detachMaterial(t);

        const toElId = this._zoneElId(player, to);
        if (!toElId) {
            // Genuinely unknown zone — hide the token rather than leaving a ghost. It's no
            // longer in its old zone either, or a new Token there would be taken for it.
            t.el.style.opacity = '0';
            t.el.style.pointerEvents = 'none';
            t.zone = null;
            t.el.removeAttribute('data-zone');
            return;
        }

        t.el.style.opacity = '';
        t.el.style.pointerEvents = 'auto';
        t.zone = toElId;
        t.el.setAttribute('data-zone', toElId);
        // Orientation is entirely CSS's job (--tk-rot), so all this has to do is
        // drop any leftover transient motion from an interrupted attack lunge.
        t.el.style.removeProperty('--tk-fx');

        // Cards leaving the field return to vertical — strip any defense rotation classes.
        const isOffField = toElId.includes('-gy') || toElId.includes('-banish') ||
                           toElId.includes('-deck') || toElId.includes('-extra') ||
                           toElId.includes('-hand');
        if (isOffField) {
            t.el.classList.remove('card-defense-pos');
            t.el.classList.remove('card-facedown-defense');
        }
        this._turnInPile(t);

        // Apply defense position class if action carries position info.
        // 'def' = face-up defense, 'set' = face-down defense (already handled by card-facedown-defense).
        // Removing the class for 'atk' covers position-change DEF→ATK.
        if (isOffField) {
            // Only cards on the field have a battle position
        } else if (action.position === 'def') {
            t.el.classList.add('card-defense-pos');
            t.el.classList.remove('card-facedown-defense');
        } else if (action.position === 'atk') {
            t.el.classList.remove('card-defense-pos');
            t.el.classList.remove('card-facedown-defense');
        }
        // 'set' and undefined leave rotation to the facedown/CSS rules already in place

        this._positionToken(t.el, toElId);
        this._updateStats(t);

        // Materials ride along with their host. If the host just left the field,
        // they go to the graveyard with it.
        if (this._materialsOf(id).length) {
            if (isOffField) this._sendMaterialsToGY(id);
            else this._reflowMaterials(id);
        }

        // Remembered so a later step that attaches materials without naming the
        // host in the same step still has something to attach them to.
        if (/-(m[1-5]|em-(left|right))$/.test(toElId)) this._lastSummonedId = id;
    }

    // A control change: the card's Xyz Materials go over with it.
    _changeSide(t, player) {
        const id = t.el.getAttribute('data-rb-id');
        [t, ...(id ? this._materialsOf(id) : [])].forEach(card => { card.player = player; });
    }

    /* ------------------------------------------------------------------
       Xyz materials — tokens parked behind their host with a ×N badge
       ------------------------------------------------------------------ */

    _materialsOf(hostId) {
        const out = [];
        this.tokens.forEach(t => { if (t.overlayOf === hostId) out.push(t); });
        return out;
    }

    _attachMaterial(t, hostId) {
        const resolved = hostId ?? this._lastSummonedId;
        const host = resolved ? this.tokens.get(resolved) : null;
        if (!host) {
            // Nothing to attach to — hide it rather than dropping it in the GY.
            t.el.style.opacity = '0';
            t.el.style.pointerEvents = 'none';
            return;
        }
        const before = t.overlayOf;
        t.overlayOf = resolved;
        t.el.classList.add('rb-material');
        this._reflowMaterials(resolved);
        // Ranked up: the old host gave this material away, so its count drops
        if (before && before !== resolved) this._reflowMaterials(before);
    }

    _detachMaterial(t) {
        const hostId = t.overlayOf;
        t.overlayOf = null;
        t.el.classList.remove('rb-material');
        delete t.el._overlayIndex;
        t.el._keepZIndex = false;
        if (hostId) this._reflowMaterials(hostId);
    }

    _reflowMaterials(hostId) {
        const host = this.tokens.get(hostId);
        if (!host) return;
        const mats = this._materialsOf(hostId);

        mats.forEach((t, i) => {
            t.el._overlayIndex = i;
            t.zone = host.zone;
            t.el.setAttribute('data-zone', host.zone);
            this._positionToken(t.el, host.zone);
            this._updateStats(t);   // drops the stat bar now that it's a material
        });

        if (mats.length) host.el.setAttribute('data-materials', mats.length);
        else host.el.removeAttribute('data-materials');
    }

    _sendMaterialsToGY(hostId) {
        this._materialsOf(hostId).forEach(t => {
            this._detachMaterial(t);
            const gy = `rb-${t.player === 0 ? 'p1' : 'p2'}-gy`;
            t.zone = gy;
            t.el.setAttribute('data-zone', gy);
            this._positionToken(t.el, gy);
            this._updateStats(t);
        });
    }

    _positionToken(el, zoneElId) {
        const g = this._zoneGeom(zoneElId);
        if (!g) return;

        const onSide = zoneElId.endsWith('-banish') || el.classList.contains('card-defense-pos') || el.classList.contains('card-facedown-defense');
        const { w, h } = this._geom.card[onSide ? 'side' : 'up'];
        el.style.width  = `${w}px`;
        el.style.height = `${h}px`;

        if (zoneElId.endsWith('-hand')) {
            const handTokens = Array.from(this.tokenLayer.children).filter(c => c.getAttribute('data-zone') === zoneElId);
            const idx = handTokens.indexOf(el);
            const total = handTokens.length;
            const gap = 5;

            // Lay the hand out side by side while it fits, then start overlapping
            // the cards instead of letting them run off the edge of the board —
            // a 10-card hand at mobile widths is far wider than the viewport.
            const available = Math.max(0, g.width - 16);
            let step = w + gap;
            if (total > 1 && (total - 1) * step + w > available) {
                // Leave room for the last card's full width, but never squeeze
                // the sliver of each card below the point where it's identifiable.
                step = Math.max((available - w) / (total - 1), Math.max(14, w * 0.22));
            }

            const spread = total > 0 ? (total - 1) * step + w : 0;
            const startX = (g.width - spread) / 2;
            // A hand can be lower than a card: it then shows the part nearest the field
            const spare = g.height - h;
            const top = spare >= 0 ? spare / 2 : zoneElId.startsWith('rb-p2-') ? spare : 0;
            el.style.left = (g.left + startX + idx * step) + 'px';
            el.style.top  = (g.top + top) + 'px';
            // Overlapping cards need a defined stacking order or they interleave
            // unpredictably; later cards sit on top of earlier ones.
            el.style.zIndex = String(10 + idx);
        } else {
            const isStack = zoneElId.includes('-gy') || zoneElId.includes('-deck') || zoneElId.includes('-banish');
            // Roll the pile's scatter ONCE per zone and remember it. Rolling it on
            // every call made every card in the graveyard visibly twitch on each
            // step, since repositioning runs after every step and every resize.
            if (isStack && el._jitterZone !== zoneElId) {
                el._jitterZone = zoneElId;
                el._jitterX = Math.random() * 4 - 2;
                el._jitterY = Math.random() * 4 - 2;
            }
            let jX = isStack ? el._jitterX : 0;
            let jY = isStack ? el._jitterY : 0;

            // Xyz materials fan out from under their host so the count is visible
            // without hiding the monster that's actually on the field.
            const ov = el._overlayIndex;
            if (ov != null) {
                const peek = Math.min(ov + 1, 4) * 5;
                jX += peek;
                jY += peek;
                el.style.zIndex = String(Math.max(1, 9 - ov));
                el._keepZIndex = true;
            }

            el.style.left = (g.left + (g.width  - w) / 2 + jX) + 'px';
            el.style.top  = (g.top  + (g.height - h) / 2 + jY) + 'px';
            if (!el._keepZIndex) el.style.zIndex = '';
        }
    }

    _repositionAll() {
        this._geom = null;
        this.tokens.forEach(({ el, zone }) => { if (zone) this._positionToken(el, zone); });
    }

    // After a step only the zones it touched need re-laying out — the hand has to
    // re-fan when a card leaves it, and piles restack. Everything else is already
    // where it belongs, so don't walk the whole board.
    _repositionZones(zoneIds) {
        if (!zoneIds || !zoneIds.size) return;
        this.tokens.forEach(({ el, zone }) => {
            if (zoneIds.has(zone)) this._positionToken(el, zone);
        });
    }

    // The zones a step disturbed, as element ids.
    _zonesTouchedBy(step) {
        const out = new Set();
        (step?.actions || []).forEach(a => {
            if (a.still) return;
            const from = this._zoneElId(a.fromPlayer ?? a.player, a.from);
            const to = this._zoneElId(a.player, a.to);
            if (from) out.add(from);
            if (to) out.add(to);
        });
        return out;
    }

    _applySummonAnimation(action) {
        const t = this.tokens.get(action.id);
        if (!t) return;
        const animClass = {
            'synchro-summon':   'synchro-summoning',
            'xyz-summon':       'xyz-summoning',
            'fusion-summon':    'fusion-summoning',
            'link-summon':      'link-summoning',
            'contact-fusion':   'contact-fusion-summoning',
        }[action._stepType];
        if (animClass) {
            t.el.classList.add(animClass);
            setTimeout(() => t.el.classList.remove(animClass), 1350);
        }
    }

    _applyEffectAnimation(action, type, chainLink) {
        const t = this.tokens.get(action.id);
        if (!t) return;
        const animClass = type === 'effect-activate' ? 'effect-activating' : 'effect-negating';

        // Bring card to top when activating from a stack zone (GY/banish/deck)
        const isStack = t.zone && (t.zone.includes('-gy') || t.zone.includes('-banish') || t.zone.includes('-deck'));
        if (isStack) {
            t.el.style.zIndex = '60';
            t.el._keepZIndex = true;   // survive a _repositionAll mid-animation
        }

        t.el.classList.add(animClass);
        if (chainLink) t.el.setAttribute('data-cl', chainLink);

        setTimeout(() => {
            t.el.classList.remove(animClass);
            t.el.removeAttribute('data-cl');
            if (isStack) {
                t.el._keepZIndex = false;
                t.el.style.zIndex = '';
            }
        }, 1350);
    }

    _applyStatChangeAnimation(action, label) {
        const t = this.tokens.get(action.id);
        if (!t) return;

        t.el.classList.add('stat-change-glow');
        setTimeout(() => t.el.classList.remove('stat-change-glow'), 1300);

        const parts = [];
        const re = /(ATK|DEF) \d+ → \d+ \(([+-]\d+)\)/g;
        let m;
        while ((m = re.exec(label)) !== null) {
            const delta = parseInt(m[2]);
            const sign = delta >= 0 ? '+' : '';
            const color = delta >= 0 ? '#22c55e' : '#ef4444';
            parts.push(`<span style="color:${color}">${m[1]} ${sign}${delta}</span>`);
        }
        if (parts.length === 0) return;

        const rect = t.el.getBoundingClientRect();
        const floatEl = document.createElement('div');
        floatEl.className = 'floating-stat';
        floatEl.innerHTML = parts.join(' ');
        floatEl.style.left = `${rect.left + rect.width / 2}px`;
        floatEl.style.top = `${rect.top - 10}px`;
        document.body.appendChild(floatEl);
        setTimeout(() => floatEl.remove(), 1500);
    }

    // The amount in an lp-* entry's label: "pays 800 LP", "takes 800 damage",
    // "'s LP becomes 7700". It's always the last number; a player's name can hold others.
    _lpAmount(step) {
        const m = /(\d+)\D*$/.exec(step.label || '');
        return m ? parseInt(m[1], 10) : null;
    }

    _updateLifePoints() {
        let [p1LP, p2LP] = this.startLP;

        for (let i = 0; i <= this.currentIndex; i++) {
            const step = this.moveLog[i];
            if (!step) continue;
            if (step.type && step.type.startsWith('lp-')) {
                const amount = this._lpAmount(step);
                if (amount === null) continue; // Skip malformed labels
                if (step.type === 'lp-damage' || step.type === 'lp-cost') {
                    if (step.player === 0) p1LP = Math.max(0, p1LP - amount);
                    else p2LP = Math.max(0, p2LP - amount);
                } else if (step.type === 'lp-recover') {
                    if (step.player === 0) p1LP += amount;
                    else p2LP += amount;
                } else if (step.type === 'lp-update') {
                    if (step.player === 0) p1LP = amount;
                    else p2LP = amount;
                }
            }
        }
        
        document.getElementById('rb-p1-lp').textContent = p1LP.toLocaleString('en-US');
        document.getElementById('rb-p2-lp').textContent = p2LP.toLocaleString('en-US');
    }

    _showFloatingText(player, text, type) {
        const strip = document.getElementById(`rb-p${player + 1}-lpline`);
        if (!strip) return;

        const floatEl = document.createElement('div');
        floatEl.className = `floating-lp ${type}`;
        floatEl.textContent = text;
        
        strip.appendChild(floatEl);
        setTimeout(() => floatEl.remove(), 1500);
    }

    // Lunge the attacker toward its target. The motion goes through --tk-fx so it
    // composes with the card's rotation instead of replacing it — writing
    // el.style.transform here would snap a P2 monster (or a defense-position one)
    // upright for the duration of the attack. dx/dy are screen pixels: --tk-fx applies
    // inside the card's rotation, so they are turned back by it first. Without that a
    // P2 card, drawn upside-down, lunges away from its target.
    _lunge(token, dx, dy, holdMs) {
        // A summon or activation animation still playing drives --tk-fx too, and would win
        token.el.classList.remove(...[...token.el.classList].filter(c => /-(summoning|activating|negating)$/.test(c)));

        const rot = (parseFloat(getComputedStyle(token.el).getPropertyValue('--tk-rot')) || 0) * Math.PI / 180;
        const x = dx * Math.cos(rot) + dy * Math.sin(rot);
        const y = dy * Math.cos(rot) - dx * Math.sin(rot);
        const fx = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(1.15)`;

        token.el.style.transition = '--tk-fx 0.15s ease-in';
        token.el.style.setProperty('--tk-fx', fx);
        token.el.style.zIndex = '50';
        token.el._keepZIndex = true;   // survive a _repositionAll mid-lunge

        setTimeout(() => {
            token.el.style.transition = '--tk-fx 0.3s ease-out';
            token.el.style.removeProperty('--tk-fx');
            token.el._keepZIndex = false;
            token.el.style.zIndex = '';
            // Hand the token back its normal zone-travel transition once the
            // lunge has finished playing out, or it never animates a move again.
            setTimeout(() => { token.el.style.transition = TOKEN_TRANSITION; }, 300);
        }, holdMs);
    }

    _applyAttackAnimation(actions) {
        if (!actions || actions.length === 0) return;
        const attacker = this.tokens.get(actions[0].id);
        if (!attacker) return;

        const defender = actions[1] && this.tokens.get(actions[1].id);
        if (!defender) {   // a direct attack
            // Bump forward towards opponent side
            const bumpDir = actions[0].player === 0 ? -30 : 30; // p1 attacks up (-), p2 attacks down (+)
            this._lunge(attacker, 0, bumpDir, 300);
        } else {
            // Attack on monster
            // Calculate vector between attacker and defender
            const aRect = attacker.el.getBoundingClientRect();
            const dRect = defender.el.getBoundingClientRect();

            // Centre to centre: a defense-position card's box is wider than it is tall
            const dX = (dRect.left + dRect.width / 2 - aRect.left - aRect.width / 2) * 0.4;
            const dY = (dRect.top + dRect.height / 2 - aRect.top - aRect.height / 2) * 0.4;

            this._lunge(attacker, dX, dY, 150);

            setTimeout(() => {
                defender.el.classList.add('impact-shake');
                setTimeout(() => defender.el.classList.remove('impact-shake'), 400);
            }, 150);
        }
    }

    // Who attacks what, for as long as the board is at the attack. A direct attack
    // points at the other player's edge of the field.
    _drawArrow() {
        const svg = document.getElementById('rb-arrow');
        svg.innerHTML = '';
        const step = this.moveLog[this.currentIndex];
        if (!step || step.type !== 'attack') return;
        const [by, target] = step.actions || [];
        const attacker = by && this.tokens.get(by.id);
        const from = attacker && attacker.zone && this._zoneGeom(attacker.zone);
        if (!from) return;
        const defender = target && this.tokens.get(target.id);
        const to = defender && defender.zone && this._zoneGeom(defender.zone);

        const centre = g => ({ x: g.left + g.width / 2, y: g.top + g.height / 2 });
        const a = centre(from);
        const edge = this._zoneGeom(`rb-p${attacker.player === 0 ? 2 : 1}-s3`);
        const b = to ? centre(to) : { x: a.x, y: attacker.player === 0 ? edge.top + 4 : edge.top + edge.height - 4 };
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
        const half = this._geom.card.up.h / 2;
        const at = (p, d) => ({ x: p.x + ux * d, y: p.y + uy * d });
        const start = at(a, half * 0.7);
        const tip = at(b, to ? -half * 0.55 : 0);
        const neck = at(tip, -14);
        const side = d => `${(neck.x - uy * d).toFixed(1)} ${(neck.y + ux * d).toFixed(1)}`;
        svg.innerHTML = `<path class="rb-arrow-line" d="M${start.x.toFixed(1)} ${start.y.toFixed(1)}L${neck.x.toFixed(1)} ${neck.y.toFixed(1)}"/>`
            + `<path class="rb-arrow-head" d="M${side(11)}L${tip.x.toFixed(1)} ${tip.y.toFixed(1)}L${side(-11)}Z"/>`;
    }

    _applyStep(step, silent = false) {
        const { type, turn, phase, actions } = step;
        const chained = !silent && !!this.chain && !!this.chainFrames[this.currentIndex];
        // _ensureToken sits several frames deep and needs to know not to play a
        // flip animation per card while the user is scrubbing the timeline.
        this._silent = silent;

        // Only turn-change steps say whose turn it is; other steps' player is
        // the card's controller, which can be the non-turn player.
        if (type === 'turn-change' && (step.player === 0 || step.player === 1)) {
            this._turnPlayer = step.player;
        }

        if (turn !== undefined) this._updateTurnIndicator(turn, phase);

        if (!silent) this._log(this._moveText(step));

        // Update Life Points based on the timeline position
        this._updateLifePoints();
        
        if (!silent && type.startsWith('lp-')) {
            const amount = this._lpAmount(step);
            let floatText = '';
            if (amount === null) floatText = '';
            else if (type === 'lp-damage' || type === 'lp-cost') floatText = `-${amount}`;
            else if (type === 'lp-recover') floatText = `+${amount}`;
            else if (type === 'lp-update') floatText = `${amount}`;
            
            if (floatText) {
                this._showFloatingText(step.player, floatText, type);
            }
        }

        if (!silent && type === 'attack') {
            this._applyAttackAnimation(actions);
        }

        if (actions && actions.length) {
            if (type !== 'attack') {
                // Work out which card in this step the materials are attaching to
                // before applying anything, since the host may be listed after them.
                let ordered = actions;
                if (actions.some(a => a.to === 'overlay')) {
                    const host = actions.find(a => /^(monster-zone-|extra-monster-zone-)/.test(a.to || ''));
                    actions.forEach(a => {
                        // v2 names the host, which matters when it isn't in this step
                        // (attach-material onto a monster already on the field).
                        if (a.to === 'overlay') a._overlayHost = a.overlayHost ?? (host ? host.id : null);
                    });
                    // The host has to land on the board before anything attaches to it.
                    ordered = [...actions].sort((a, b) =>
                        (a.to === 'overlay' ? 1 : 0) - (b.to === 'overlay' ? 1 : 0));
                }

                ordered.forEach(a => {
                    a._stepType = type;
                    this._applyAction(a);
                    // Stat tracking has to happen on silent replays too, or a
                    // card's ATK reverts to printed whenever the user scrubs.
                    if (type === 'stat-change') this._trackStatChange(a, step.label);
                    if (!silent) {
                        if (['synchro-summon', 'xyz-summon', 'fusion-summon', 'link-summon', 'contact-fusion'].includes(type)) {
                            this._applySummonAnimation(a);
                        } else if (['effect-activate', 'effect-negate', 'effect-disabled'].includes(type)) {
                            // If this activation was negated, show the negation animation instead
                            // (in a chain on show, that comes when the link resolves)
                            const effectType = (type === 'effect-activate' && step._isNegated && !chained) ? 'effect-negate' : type;
                            this._applyEffectAnimation(a, effectType, chained ? null : step.chainLink);
                        } else if (type === 'stat-change') {
                            this._applyStatChangeAnimation(a, step.label);
                        }
                    }
                });
            }
        }

        if (!silent && typeof ComboSounds !== 'undefined') {
            // If this is an effect-activate that was negated, override the sound to the negate sound
            const soundType = (type === 'effect-activate' && step._isNegated) ? 'effect-negate' : type;
            const soundEvent = chained && type === 'effect-activate' ? 'chain-link' : REPLAY_SOUND_MAP[soundType];
            if (soundEvent) ComboSounds.play(soundEvent, { link: step.chainLink });
        }
    }

    _updateTurnIndicator(turn, phase) {
        const started = turn > 0;
        const player = started ? this._turnPlayer : null;
        const phaseName = this._phaseName(phase);

        document.getElementById('rb-turn-label').textContent = !started ? 'Opening hands'
            : phaseName ? `Turn ${turn}, ${phaseName}` : `Turn ${turn}`;
        [0, 1].forEach(p => {
            const badge = document.getElementById(`rb-p${p + 1}-badge`);
            badge.hidden = p !== player;
            badge.textContent = phaseName || 'Their turn';
        });
    }

    _log(text) {
        document.getElementById('rb-log').textContent = text;
    }

    // Everything that says where in the duel the board is
    _updateCounter() {
        const at = this.currentIndex, total = this.moveLog.length;
        document.getElementById('rb-step-counter').textContent = `Move ${at + 1} of ${total}`;
        document.getElementById('rb-count').textContent = `${at + 1} / ${total}`;
        this._updateZoneCounts();
        this._drawArrow();

        const card = (this.moveLog[at]?.actions || [])[0];
        document.getElementById('rb-now-art').innerHTML = card && card.code
            ? `<img src="${this._smallArt(card.code)}" alt="" class="is-p${card.player === 1 ? 2 : 1}" onerror="this.remove()">` : '';

        this.el.querySelectorAll('.rb-move.is-now').forEach(row => {
            row.classList.remove('is-now');
            row.removeAttribute('aria-current');
        });
        // A phase or a turn has no row of its own: the last move before it stays marked
        let row = null;
        for (let i = at; i >= 0 && !row; i--) row = this.el.querySelector(`.rb-move[data-step="${i}"]`);
        if (row) {
            row.classList.add('is-now');
            row.setAttribute('aria-current', 'step');
            this._followMove();
        }

        if (this.chart) this.chart.setStep(at);
        if (this.onStep) this.onStep(at);
    }

    nextStep() {
        if (this.currentIndex >= this.moveLog.length - 1) {
            this._stopPlay();
            return;
        }
        this.currentIndex++;
        this._isStill = false;
        const step = this.moveLog[this.currentIndex];
        this._applyStep(step);
        this._showChain({ speed: this.isPlaying ? this.speed : undefined });
        this._updateCounter();
        setTimeout(() => this._repositionZones(this._zonesTouchedBy(step)), 30);
    }

    // A tick of autoplay. A chain whose last links are still resolving gets to finish first.
    _autoStep() {
        if (this.chain && performance.now() < this.chain.busyUntil) return;
        this.nextStep();
    }

    prevStep() {
        if (this.currentIndex < 0) return;
        this._rebuildTo(this.currentIndex - 1);
    }

    /** Go to a move, and stop playing: someone picked it. */
    goTo(index) {
        this._stopPlay();
        this._rebuildTo(Math.min(this.moveLog.length - 1, Math.max(-1, index)));
    }

    _rebuildTo(targetIndex) {
        this.currentIndex = targetIndex;   // the life points and the counter are read off it
        this._isStill = false;
        this.tokens.forEach(({ el }) => el.remove());
        this.tokens.clear();
        this._turnPlayer = null;
        this._lastSummonedId = null;
        this._updateTurnIndicator(0);
        this._updateLifePoints();

        for (let i = 0; i <= targetIndex; i++) {
            this._applyStep(this.moveLog[i], true);
        }
        if (this.chain) this.chain.show(this.chainFrames[targetIndex], { instant: true });
        this._repositionAll();
        this._updateCounter();
        this._log(targetIndex >= 0 ? this._moveText(this.moveLog[targetIndex]) : 'The duel is about to begin.');
    }

    _nextTurn() {
        let i = this.currentIndex + 1;
        while (i < this.moveLog.length && this.moveLog[i].type !== 'turn-change') i++;
        this._rebuildTo(Math.min(i, this.moveLog.length - 1));
    }

    _prevTurn() {
        let i = this.currentIndex - 1;
        while (i >= 0 && this.moveLog[i].type !== 'turn-change') i--;
        this._rebuildTo(Math.max(i, -1));
    }

    togglePlay() {
        if (this.isPlaying) this._stopPlay();
        else this.play();
    }

    play() {
        if (this.isPlaying) return;
        if (this._isStill || this.currentIndex >= this.moveLog.length - 1) this._rebuildTo(this._firstIndex());
        this.isPlaying = true;
        this._showPlaying();
        this.playInterval = setInterval(() => this._autoStep(), this.speed);
    }

    _stopPlay() {
        clearInterval(this.playInterval);
        this.playInterval = null;
        this.isPlaying = false;
        this._showPlaying();
    }

    _showPlaying() {
        const btn = document.getElementById('rb-play');
        if (!btn) return;
        btn.innerHTML = rbIcon(this.isPlaying ? 'pause' : 'play');
        btn.title = this.isPlaying ? 'Pause' : 'Play';
        btn.setAttribute('aria-label', btn.title);
    }

    destroy() {
        this._destroyed = true;
        this._syncMusic();
        this._stopPlay();
        this.exitFullscreen();
        this._listeners.abort();
        if (this.resizeObserver) this.resizeObserver.disconnect();
        if (this.chain) this.chain.clear();
        this.tokens.clear();
        const container = document.getElementById(this.containerId);
        if (container) container.innerHTML = '';
    }

    /* ------------------------------------------------------------------
       Full screen — the same player in the overlay, laid out as the Board
       studio: `data-view` picks the layout in replay-board.css. Moving it
       keeps the board, the move and whatever is playing as they are.
       ------------------------------------------------------------------ */
    enterFullscreen() {
        const overlay = document.getElementById('replayFullscreenOverlay');
        if (!overlay || this.isFullscreen) return;

        this._home = this.el.parentNode;
        this._home.style.minHeight = `${this._home.offsetHeight}px`;   // or the page behind it jumps
        overlay.hidden = false;
        overlay.appendChild(this.el);
        document.documentElement.classList.add('rb-locked');
        this._setView(true);
        document.getElementById('rb-play').focus();   // so Space plays and pauses
        // The phone's Back button closes the board instead of leaving the page,
        // which would lose the uploaded replay
        history.pushState({ replayStudio: true }, '');
    }

    exitFullscreen(byHistory = false) {
        const overlay = document.getElementById('replayFullscreenOverlay');
        if (!overlay || !this.isFullscreen) return;

        this._home.appendChild(this.el);
        this._home.style.minHeight = '';
        overlay.hidden = true;
        document.documentElement.classList.remove('rb-locked');
        this._setView(false);
        document.getElementById('rb-fullscreen-toggle').focus({ preventScroll: true });
        if (!byHistory && history.state && history.state.replayStudio) history.back();
    }

    _setView(full) {
        this.isFullscreen = full;
        this.el.dataset.view = full ? 'studio' : 'panel';
        const toggle = document.getElementById('rb-fullscreen-toggle');
        toggle.innerHTML = rbIcon(full ? 'small' : 'full');
        toggle.title = full ? 'Exit full screen' : 'Full screen';
        toggle.setAttribute('aria-label', toggle.title);
        this._closeZoneView();
        this._openTab(full && this._isPhone() ? null : this._tab || 'moves');
        this._relayout();
        this._updateZoneCounts();
    }

    toggleFullscreen() {
        if (this.isFullscreen) this.exitFullscreen();
        else this.enterFullscreen();
    }

    wireFullscreenButtons() {
        const { signal } = this._listeners;
        document.getElementById('rb-fullscreen-toggle').onclick = () => this.toggleFullscreen();
        document.getElementById('rb-exit').onclick = () => this.exitFullscreen();
        window.addEventListener('popstate', () => {
            if (this.isFullscreen && !(history.state && history.state.replayStudio)) this.exitFullscreen(true);
        }, { signal });

        document.addEventListener('keydown', (e) => {
            if (!this.isFullscreen || e.ctrlKey || e.metaKey || e.altKey) return;
            // A card's own pop-up is on top: the keys are for that
            const popup = document.getElementById('shared-card-popup');
            if (popup && popup.style.display !== 'none' && popup.style.opacity === '1') return;
            if (e.target.closest('input, textarea, select')) return;
            const onButton = e.target.closest('button, a');
            if (e.key === 'Escape') {
                if (this._openZoneView) this._closeZoneView();
                else this.exitFullscreen();
            } else if (e.key === 'ArrowRight') this.nextStep();
            else if (e.key === 'ArrowLeft') this.prevStep();
            else if (e.key === ' ' && !onButton) this.togglePlay();
            else return;
            e.preventDefault();
        }, { signal, capture: true });   // before the pop-up closes itself on Escape
    }
}

/* ==========================================================================
   ChainDisplay — the chain on a duel board: which links are on it, who
   activated them, and how it resolves from the last link back to the first.

   Two boards use it: DuelSimulator (combo-system.js, which loads this file on
   demand together with replay-v2.js) and ReplayBrowser (Replay Analyzer). Both
   pass it the frame of the step they just played, from ReplayV2.chainFrames(),
   where the shape of a frame is described.

   It draws a stack of small cards in a corner of the board (a row under the
   board on phones) and a numbered seal on every card on the board that has a
   link waiting. Links that resolve without a step of their own, because they
   were negated or moved no card, are played after the step before them
   (`settle`). `busyUntil` says when that is over, so autoplay can wait for it.

   Styles: "Chain stack" in assets/css/Visualizer_Styles.css.
   ========================================================================== */

(function (root) {
    'use strict';

    // At normal speed: how long a moved card gets to land before the chain moves on,
    // and how long a link without a step of its own is on show
    const LAND_MS = 520;
    const LINK_MS = 480;

    class ChainDisplay {
        /**
         * @param {HTMLElement} host - What the stack goes in
         * @param {object} hooks
         * @param {function(string): ?HTMLElement} hooks.token - A card's element on the board, if it has one
         * @param {function(string): {name: string, art: ?Promise<string>}} hooks.card - A card's name and picture
         * @param {function(Event, string, string)} [hooks.open] - A card in the stack was clicked: (event, name, id)
         * @param {function(string)} [hooks.log] - Something happened that no step says
         * @param {function(string, object)} [hooks.sound] - ComboSounds event and detail
         * @param {function(string)} [hooks.negated] - A card's link was just negated
         */
        constructor(host, hooks) {
            this.hooks = hooks;
            this.chain = null;
            this.state = [];        // by link number: waiting | active | resolving | done | negated
            this.items = [];
            this.seals = new Map(); // card id → { el, on }
            this.timers = [];
            this.pending = null;    // the frame whose links are still settling
            this.busyUntil = 0;
            this.instant = false;   // jumping to a step: nothing pops in

            this.el = document.createElement('div');
            this.el.className = 'chain-stack';
            this.el.setAttribute('role', 'group');
            this.el.setAttribute('aria-label', 'Current chain');
            this.el.innerHTML = '<ol class="chain-links"></ol><p class="chain-caption"><span class="chain-what"></span><span class="chain-who"></span></p>';
            this.list = this.el.querySelector('.chain-links');
            this.what = this.el.querySelector('.chain-what');
            this.who = this.el.querySelector('.chain-who');
            this.place(host);
        }

        /** Move the stack to another part of the board. */
        place(host) {
            if (host && this.el.parentNode !== host) host.appendChild(this.el);
        }

        /** Keep room for the stack where it takes up a row of its own (phones). */
        reserve(on) {
            this.el.classList.toggle('has-chains', !!on);
        }

        /** What a step is to the chain, to put in front of its log line. */
        static prefix(frame) {
            if (!frame || !frame.link) return '';
            return { activate: `CL${frame.link} · `, cost: `CL${frame.link} cost · `, effect: `CL${frame.link} resolves · ` }[frame.as] || '';
        }

        /**
         * Show the chain as it stands after a step.
         * @param {?object} frame - From ReplayV2.chainFrames(); null outside a chain
         * @param {object} [options]
         * @param {boolean} [options.instant] - No animation or sound (jumping to a step)
         * @param {number} [options.speed] - Milliseconds between autoplay's steps
         */
        show(frame, { instant = false, speed = 1200 } = {}) {
            this._stop();
            if (!frame) {
                this.clear();
                return;
            }
            if (frame.chain !== this.chain) this._open(frame.chain);
            this.instant = instant;

            frame.chain.forEach(({ link }) => {
                let state = 'waiting';
                if (link > frame.shown) state = null;
                else if (frame.voided.includes(link)) state = 'negated';
                else if (link >= frame.finished) state = this._ended(link);
                else if (link === frame.link) state = frame.resolving ? 'resolving' : 'active';
                this._set(link, state);
            });
            if (frame.finished <= 1) this._say('Chain resolved');
            else if (frame.link) {
                const what = { activate: 'activates', effect: 'resolves' }[frame.as];
                this._say(frame.as === 'cost' ? `Cost of Chain Link ${frame.link}` : `Chain Link ${frame.link}${what ? ` ${what}` : ''}`, frame.link);
            }
            this._drawSeals();

            if (instant) {
                this._settleNow(frame);
                return;
            }
            if (frame.starts) this._sound('chain-resolve', { link: frame.link });
            this._settle(frame, Math.max(0.5, Math.min(1.25, speed / 1200)));
        }

        /** Stop animating: go straight to where the chain ends up after this step. */
        finish() {
            const frame = this.pending;
            this._stop();
            if (frame) this._settleNow(frame);
        }

        /** No chain. */
        clear() {
            this._stop();
            this.chain = null;
            this.el.classList.remove('is-open');
            this.seals.forEach(seal => this._dropSeal(seal));
            this.seals.clear();
        }

        // ── Links that resolve without a step of their own ─────────────────────

        _settle(frame, pace) {
            if (!frame.settle.length) return;
            this.pending = frame;
            let t = LAND_MS * pace;
            frame.settle.forEach(link => {
                // The link this step belongs to is done once its last card has landed
                if (frame.resolving && link === frame.link) {
                    this._at(t, () => this._set(link, this._ended(link)));
                    t += LINK_MS * pace * 0.35;
                    return;
                }
                // A log that says itself that the link was negated has already shown it
                if (frame.voided.includes(link)) return;
                const { card } = this.chain[link - 1];
                const negated = this._negation(link);
                this._at(t, () => {
                    this._set(link, negated ? 'negated' : 'resolving');
                    this._say(`Chain Link ${link}${negated ? `: ${negated}` : ' resolves'}`, link);
                    if (this.hooks.log) this.hooks.log(`CL${link} · ${this._name(card)}${negated ? `: ${negated}` : ' resolves'}`);
                    this._sound(negated ? 'negate' : 'chain-resolve', { link });
                    if (negated && this.hooks.negated) this.hooks.negated(card);
                });
                t += LINK_MS * pace;
                if (!negated) this._at(t - 40, () => this._set(link, 'done'));
            });
            const last = frame.settle[frame.settle.length - 1] === 1;
            this._at(t, () => {
                this.pending = null;
                if (last) this._say('Chain resolved');
            });
            this.busyUntil = performance.now() + t;
        }

        _settleNow(frame) {
            frame.settle.forEach(link => this._set(link, this._ended(link)));
            if (frame.settle[frame.settle.length - 1] === 1) this._say('Chain resolved');
            this._drawSeals();
        }

        _at(ms, run) {
            this.timers.push(setTimeout(() => { run(); this._drawSeals(); }, ms));
        }

        _stop() {
            this.timers.forEach(clearTimeout);
            this.timers = [];
            this.pending = null;
            this.busyUntil = 0;
        }

        // ── Drawing ────────────────────────────────────────────────────────────

        _open(chain) {
            this.chain = chain;
            this.state = [];
            this.list.innerHTML = '';
            this.list.style.setProperty('--links', chain.length); // the CSS spaces them from it
            this.items = chain.map(({ link, card, player }) => {
                const { name, art } = this.hooks.card(card);
                const item = document.createElement('li');
                item.className = `chain-item${player === 1 ? ' is-opponent' : ''}`;
                item.hidden = true;
                const face = document.createElement('button');
                face.type = 'button';
                face.className = 'chain-card';
                face.title = name;
                face.addEventListener('click', e => {
                    e.stopPropagation();
                    if (this.hooks.open) this.hooks.open(e, name, card);
                });
                Promise.resolve(art).then(url => {
                    if (url) face.style.backgroundImage = `url('${url}')`;
                }).catch(() => { /* the card back stays */ });
                const number = document.createElement('span');
                number.className = 'chain-number';
                number.textContent = link;
                item.append(face, number);
                this.list.appendChild(item);
                return { item, face };
            });
            this.el.classList.add('is-open');
        }

        _set(link, state) {
            if (this.state[link] === state) return;
            const { item, face } = this.items[link - 1];
            item.classList.toggle('is-new', !this.state[link] && !this.instant);
            this.state[link] = state;
            item.hidden = !state;
            if (!state) return;
            item.dataset.state = state;
            const { card, player } = this.chain[link - 1];
            const says = { waiting: 'waiting', active: 'just activated', resolving: 'resolving', done: 'resolved', negated: 'negated' }[state];
            face.setAttribute('aria-label', `Chain Link ${link}: ${this._name(card)}${player === 1 ? ' (opponent)' : ''}, ${says}`);
        }

        _say(what, link) {
            this.what.textContent = what;
            const on = link ? this.chain[link - 1] : null;
            this.who.textContent = on ? this._name(on.card) : '';
            this.who.classList.toggle('is-opponent', !!on && on.player === 1);
        }

        // One seal per card, for the link on it that resolves next
        _drawSeals() {
            const wanted = new Map();
            (this.chain || []).forEach(({ link, card, player }) => {
                const state = this.state[link];
                if (state && state !== 'done') wanted.set(card, { link, state, player });
            });
            this.seals.forEach((seal, card) => {
                if (wanted.has(card) && this.hooks.token(card) === seal.on) return;
                this._dropSeal(seal);
                this.seals.delete(card);
            });
            wanted.forEach(({ link, state, player }, card) => {
                let seal = this.seals.get(card);
                if (!seal) {
                    const on = this.hooks.token(card);
                    if (!on) return;
                    const el = document.createElement('span');
                    el.setAttribute('aria-hidden', 'true');
                    on.appendChild(el);
                    on.classList.add('in-chain');
                    seal = { el, on, isNew: !this.instant };
                    this.seals.set(card, seal);
                }
                const look = `chain-seal is-${state}${player === 1 ? ' is-opponent' : ''}${seal.isNew ? ' is-new' : ''}`;
                if (seal.el.className !== look) seal.el.className = look;
                if (seal.el.textContent !== String(link)) seal.el.textContent = link;
            });
        }

        _dropSeal({ el, on }) {
            on.classList.remove('in-chain');
            el.remove();
        }

        // ── Small helpers ──────────────────────────────────────────────────────

        _negation(link) {
            const { negated, disabled } = this.chain[link - 1];
            return negated ? 'activation negated' : disabled ? 'effect negated' : '';
        }

        _ended(link) {
            return this._negation(link) || this.state[link] === 'negated' ? 'negated' : 'done';
        }

        _name(card) {
            return this.hooks.card(card).name;
        }

        _sound(event, detail) {
            if (this.hooks.sound) this.hooks.sound(event, detail);
        }
    }

    root.ChainDisplay = ChainDisplay;
})(window);

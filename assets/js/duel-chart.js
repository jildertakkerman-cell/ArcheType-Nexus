/* ==========================================================================
   DuelChart — cards in hand and on the field of both players, move by move.

   The Match report shows one above its turns, and the full-screen replay uses
   one as its timeline. In both, clicking or dragging on it goes to that move,
   and so do the arrow keys (Page Up and Page Down go by turn).

   It draws a report from ReplayReport.build(). Styles: "Duel chart" in
   assets/css/replay-board.css.
   ========================================================================== */

(function (root) {
    'use strict';

    const BAN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M6 6l12 12"/></svg>';
    const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    class DuelChart {
        /**
         * @param {HTMLElement} host
         * @param {object} report                from ReplayReport.build()
         * @param {object} options
         * @param {function(number)} options.seek  go to a move
         * @param {boolean} [options.turnMarks]  a numbered dot on the moment each turn is about
         * @param {boolean} [options.stopMarks]  a mark where an effect was stopped
         */
        constructor(host, report, { seek, turnMarks = false, stopMarks = false }) {
            this.report = report;
            this.seek = seek;
            this.step = -1;
            this.last = Math.max(1, report.moves - 1);
            this.totals = report.cards.map(c => [c.hand[0] + c.field[0], c.hand[1] + c.field[1]]);
            // The opening hands are drawn one after the other: show both from the start
            const dealt = report.turns.length ? report.turns[0].start - 1 : -1;
            for (let i = 0; i < dealt; i++) this.totals[i] = this.totals[dealt];
            const peak = Math.max(10, ...this.totals.flat());
            this.gap = peak > 20 ? 10 : 5;
            this.max = Math.ceil(peak / this.gap) * this.gap;
            this.host = host;
            this.host.classList.add('dc');
            this.host.innerHTML = this._html(turnMarks, stopMarks);
            this.plot = this.host.querySelector('.dc-plot');
            this.head = this.host.querySelector('.dc-head');
            this.cross = this.host.querySelector('.dc-cross');
            this.tip = this.host.querySelector('.dc-tip');
            this._wire();
        }

        _x(step) { return Math.min(100, Math.max(0, step / this.last * 100)); }

        _y(cards) { return 100 - cards / this.max * 100; }

        _html(turnMarks, stopMarks) {
            const { turns, names, stops } = this.report;
            const line = p => this.totals.map((t, i) => `${this._x(i).toFixed(2)},${this._y(t[p]).toFixed(2)}`);
            const [a, b] = [line(0), line(1)];
            const levels = [];
            for (let v = 0; v <= this.max; v += this.gap) levels.push(v);
            const from = t => (t === turns[0] ? 0 : t.start);
            const to = t => { const i = turns.indexOf(t); return i === turns.length - 1 ? this.last : turns[i + 1].start; };

            return `
                <div class="dc-plot" role="slider" tabindex="0" aria-label="Move of the duel" aria-valuemin="0" aria-valuemax="${this.report.moves}" aria-valuenow="0">
                    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                        ${turns.filter(t => t.player === 1).map(t => `<rect class="dc-band" x="${this._x(from(t))}" y="0" width="${this._x(to(t)) - this._x(from(t))}" height="100"/>`).join('')}
                        ${levels.map(v => `<path class="dc-level" d="M0 ${this._y(v)}H100"/>`).join('')}
                        <polygon class="dc-gap" points="${[...a, ...b.slice().reverse()].join(' ')}"/>
                        <polyline class="dc-line is-p2" points="${b.join(' ')}"/>
                        <polyline class="dc-line is-p1" points="${a.join(' ')}"/>
                    </svg>
                    ${levels.slice(1).map(v => `<span class="dc-number" style="top:${this._y(v)}%">${v}</span>`).join('')}
                    <i class="dc-cross" hidden></i>
                    <i class="dc-head" hidden></i>
                    ${turnMarks ? turns.map(t => `<span class="dc-turn" style="left:${this._x(t.key)}%;top:${this._y(this.totals[t.key][t.player])}%">${t.n}</span>`).join('') : ''}
                    ${stopMarks ? stops.map(s => `<button type="button" tabindex="-1" class="dc-stop" data-step="${s.stoppedAt}" style="left:${this._x(s.stoppedAt)}%" title="${escape(s.card.name)} is stopped">${BAN}</button>`).join('') : ''}
                    <div class="dc-tip" hidden></div>
                </div>
                <div class="dc-turns">
                    ${turns.map(t => `<button type="button" data-turn="${turns.indexOf(t)}" class="is-p${t.player + 1}" style="flex-basis:${(this._x(to(t)) - this._x(from(t))).toFixed(3)}%" aria-label="Turn ${t.n}, ${escape(names[t.player])}"><span class="dc-long">Turn ${t.n}</span><span class="dc-short">${t.n}</span></button>`).join('')}
                </div>`;
        }

        _wire() {
            const at = e => {
                const box = this.plot.getBoundingClientRect();
                return Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * this.last);
            };
            let dragging = false;
            this.plot.addEventListener('pointerdown', e => {
                if (e.button) return;
                const stop = e.target.closest('.dc-stop');
                dragging = true;
                this.plot.setPointerCapture(e.pointerId);
                this._go(stop ? Number(stop.dataset.step) : at(e));
            });
            this.plot.addEventListener('pointermove', e => {
                if (dragging) this._go(at(e));
                if (e.pointerType === 'mouse') this._point(at(e));
            });
            ['pointerup', 'pointercancel'].forEach(type => this.plot.addEventListener(type, () => { dragging = false; }));
            this.plot.addEventListener('pointerleave', () => this._point(null));
            this.plot.addEventListener('keydown', e => {
                const { turns } = this.report;
                const now = turns.findIndex(t => this.step >= t.start && this.step <= t.end);
                const next = {
                    ArrowRight: this.step + 1, ArrowUp: this.step + 1, ArrowLeft: this.step - 1, ArrowDown: this.step - 1,
                    PageUp: turns[Math.min(turns.length - 1, now + 1)]?.start, PageDown: turns[Math.max(0, now - 1)]?.start,
                    Home: 0, End: this.last,
                }[e.key];
                if (next === undefined) return;
                e.preventDefault();
                e.stopPropagation();
                this._go(Math.min(this.last, Math.max(0, next)));
            });
            this.host.querySelector('.dc-turns').addEventListener('click', e => {
                const button = e.target.closest('button');
                if (button) this._go(this.report.turns[Number(button.dataset.turn)].start);
            });
        }

        _go(step) {
            if (step !== this.step) this.seek(step);
        }

        _says(step) {
            const { names, turns } = this.report;
            const turn = [...turns].reverse().find(t => t.start <= step);
            const [a, b] = this.totals[step] || [0, 0];
            return { where: `${turn ? `Turn ${turn.n}, move` : 'Move'} ${step + 1}`, a: `${names[0]} ${a}`, b: `${names[1]} ${b}` };
        }

        // The crosshair and its label, under the mouse
        _point(step) {
            this.cross.hidden = this.tip.hidden = step === null;
            if (step === null) return;
            const { where, a, b } = this._says(step);
            const x = this._x(step);
            this.cross.style.left = `${x}%`;
            this.tip.style.left = `${x}%`;
            this.tip.classList.toggle('is-left', x > 70);
            this.tip.innerHTML = `<b>${where}</b><span class="is-p1">${escape(a)}</span><span class="is-p2">${escape(b)}</span>`;
        }

        /** The board is at this move now; -1 is before the first one. */
        setStep(step) {
            this.step = step;
            this.head.hidden = step < 0;
            this.head.style.left = `${this._x(step)}%`;
            const { where, a, b } = this._says(Math.max(0, step));
            this.plot.setAttribute('aria-valuenow', step + 1);
            this.plot.setAttribute('aria-valuetext', `${where}: ${a}, ${b}`);
            this.host.querySelectorAll('.dc-turns button').forEach((button, i) => {
                const { start, end } = this.report.turns[i];
                if (step >= start && step <= end) button.setAttribute('aria-current', 'true');
                else button.removeAttribute('aria-current');
            });
        }
    }

    root.DuelChart = DuelChart;
})(window);

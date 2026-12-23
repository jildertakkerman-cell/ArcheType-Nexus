/**
 * ComboSounds — Web Audio API synthesized sound effects for the DuelSimulator.
 * No external audio files required. Loaded optionally; combo-system.js degrades
 * gracefully when this file is absent.
 *
 * Usage:  ComboSounds.play('synchro')
 * Events: draw | to-hand | place | attach | normal-summon | special-summon | tribute
 *         synchro | fusion | contact-fusion | xyz | link | ritual | pendulum
 *         equip | effect | negate | attack | lp-damage | lp-recover
 *         to-gy | to-banish | combo-complete | step | deal (another combo is picked)
 *         chain-link | chain-resolve (both take the link: play('chain-link', { link: 2 }))
 *
 * How the set hangs together:
 *   - Pitched sounds share C major / A minor (the key of ComboMusic's first track), so any two can overlap.
 *   - The sounds a combo repeats most don't repeat themselves: effects climb a scale until the next big summon,
 *     Special Summons walk through four chords, and card noises are built from random paper grains.
 *   - A chain climbs a chord as it's built, one note per link, and comes back down the same notes as it resolves.
 *   - A card needs LAND_S to reach its zone, so taps and thuds wait for it.
 *   - Low hits carry a body above 250Hz as well: phone speakers play nothing below that.
 *
 * Signal flow (per play):
 *   sound layers → voice dry bus ─┐
 *   reverb sends → voice wet bus → reverb (HP-filtered, damped IR) ─┤
 *                                           master gain (volume/mute) → subsonic HP → limiter → out
 */
class ComboSounds {
    static _ctx = null;
    static _muted = this._readMuted();
    static _masterVolume = 0.45;
    static _master = null;
    static _reverbIn = null;
    static _noiseBuf = null;
    static _voices = [];
    static _lastPlay = {};
    static _t0 = 0;
    static _openAt = 0;
    static _cents = 0;
    static _wet = null;
    static _wideNoiseBuf = null;

    // What was played before, so the next sound can follow on from it
    static _lastAny = -Infinity;
    static _streak = { event: null, n: 0 };
    static _climb = -1;
    static _chordAt = -1;
    static _handAt = -1;
    static _dealAt = -1;

    // Internal mix reference — every layer gain below is written relative to this
    static BASE = 0.45;
    // Voices started while a 'major' sound plays are left alone; older tails get ducked
    static MAX_VOICES = 10;
    static RETRIGGER_S = 0.035;
    // When a moving card reaches its zone (the boards' 0.5-0.6s move overshoots, and first touches down here)
    static LAND_S = 0.2;
    // Effect activations this close together count as one build-up
    static CLIMB_RESET_S = 7;
    // The note of each chain link: C E G A, then the same an octave up
    static CHAIN_NOTES = [523.25, 659.25, 783.99, 880, 1046.5, 1318.5, 1567.98];

    // [method, tier, trim dB, approx length incl. tail (s), pitch spread (± cents)]
    // Tiers: major = extra deck / finale (ducks older tails), mid, minor = frequent (randomised a little),
    //        layer = under the sound of the step it comes with, so neither of the two ducks the other
    // Spread: wide for card noises (no two cards sound alike), narrow for notes (they must stay in tune)
    static EVENTS = {
        'draw':           ['_draw',           'minor',   3.3, 1.2,   5],
        'to-hand':        ['_toHand',         'minor',   4.1, 0.9,   5],
        'place':          ['_place',          'minor',   2.0, 0.5, 140],
        'attach':         ['_attach',         'minor',   3.8, 0.6,  60],
        'normal-summon':  ['_normalSummon',   'minor',  -1.0, 0.7,  70],
        'special-summon': ['_specialSummon',  'mid',   1.6, 1.5,   0],
        'tribute':        ['_tribute',        'mid',   2.1, 1.4,   0],
        'synchro':        ['_synchro',        'major',  -2.0, 2.2,   0],
        'fusion':         ['_fusion',         'major',   1.6, 2.2,   0],
        'contact-fusion': ['_contactFusion',  'major',   0.9, 1.4,   0],
        'xyz':            ['_xyz',            'major',   0.3, 1.9,   0],
        'link':           ['_link',           'major',   1.3, 1.5,   0],
        'ritual':         ['_ritual',         'major',  -2.4, 2.9,   0],
        'pendulum':       ['_pendulum',       'major',   4.6, 1.7,   0],
        'equip':          ['_equip',          'mid',   0.8, 0.9,   0],
        'effect':         ['_effect',         'minor',   3.2, 1.0,   4],
        'negate':         ['_negate',         'mid',   3.6, 0.8,   0],
        'chain-link':     ['_chainLink',      'minor',   3.8, 0.9,   4],
        'chain-resolve':  ['_chainResolve',   'layer',   8.0, 0.8,   0],
        'attack':         ['_attack',         'mid',   0.0, 0.7,  60],
        'lp-damage':      ['_lpDamage',       'mid',   0.5, 0.9,  30],
        'lp-recover':     ['_lpRecover',      'minor',   0.6, 1.2,   5],
        'to-gy':          ['_toGY',           'minor',   1.2, 0.9,  90],
        'to-banish':      ['_toBanish',       'minor',   4.4, 0.9,  60],
        'combo-complete': ['_comboComplete',  'major',   1.5, 2.6,   0],
        'deal':           ['_deal',           'mid',     0.0, 0.4,   0],
        'step':           ['_step',           'minor',   9.2, 0.1,  80],
    };

    static get ctx() {
        if (!this._ctx) {
            try {
                this._ctx = new (window.AudioContext || window.webkitAudioContext)();
            } catch (e) {
                return null;
            }
        }
        if (this._ctx.state === 'suspended') this._ctx.resume().catch(() => {});
        return this._ctx;
    }

    // ── Bus setup ──────────────────────────────────────────────────────────────

    // Master gain → subsonic high-pass → brick-wall-ish limiter → destination.
    // The limiter only catches stacked peaks; loudness balance comes from EVENTS trims.
    static _getMaster(ctx) {
        if (this._master && this._master.context === ctx) return this._master;
        const master = ctx.createGain();
        master.gain.value = this._muted ? 0 : this._masterVolume / this.BASE;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 28;
        hp.Q.value = 0.7;
        const lim = ctx.createDynamicsCompressor();
        lim.threshold.value = -6;
        lim.knee.value = 3;
        lim.ratio.value = 12;
        lim.attack.value = 0.001;
        lim.release.value = 0.12;
        master.connect(hp); hp.connect(lim); lim.connect(ctx.destination);
        // A new compressor starts closed and needs ~50ms of signal to open, which would swallow the attack of the
        // first sound. An inaudible tone (-100 dB) opens it, and play() waits for that.
        const primer = ctx.createOscillator();
        const primerGain = ctx.createGain();
        primerGain.gain.value = 0.00001;
        primer.connect(primerGain); primerGain.connect(lim);
        primer.start(); primer.stop(ctx.currentTime + 0.5);
        this._openAt = ctx.currentTime + 0.06;
        this._master = master;
        this._reverbIn = null;
        this._voices = [];
        this._lastPlay = {};
        this._lastAny = -Infinity;
        this._streak = { event: null, n: 0 };
        this._climb = this._chordAt = this._handAt = this._dealAt = -1;
        return master;
    }

    // Synthetic convolution reverb — 12ms pre-delay, exponential decay, high end damped over time
    // so tails darken instead of hissing. Input is high-passed to keep sub thumps out of the wash.
    static _getReverbIn(ctx) {
        if (this._reverbIn && this._reverbIn.context === ctx) return this._reverbIn;
        const sr = ctx.sampleRate;
        const len = Math.ceil(sr * 1.8);
        const pre = Math.floor(sr * 0.012);
        const ir = ctx.createBuffer(2, len, sr);
        for (let c = 0; c < 2; c++) {
            const d = ir.getChannelData(c);
            let lp = 0;
            for (let i = pre; i < len; i++) {
                const x = (i - pre) / (len - pre);
                const a = Math.exp(-2 * Math.PI * (9000 - 7800 * x) / sr);
                lp = (1 - a) * (Math.random() * 2 - 1) + a * lp;
                d[i] = lp * Math.exp(-6.9 * x);
            }
            // Early reflections, at other times left and right: they place the sound in a room before the tail starts
            [[11, 0.5], [19, 0.38], [29, 0.3], [41, 0.22], [58, 0.15]].forEach(([ms, level], k) => {
                const at = Math.floor(sr * (ms + (c ? 2.3 + k * 1.1 : 0)) / 1000);
                for (let i = 0; i < 24; i++) d[at + i] += level * (k % 2 ? -1 : 1) * Math.exp(-i / 6);
            });
        }
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 220;
        const conv = ctx.createConvolver();
        conv.buffer = ir;
        hp.connect(conv); conv.connect(this._getMaster(ctx));
        this._reverbIn = hp;
        return hp;
    }

    // One shared 2s noise buffer; each use starts at a random offset
    static _getNoise(ctx) {
        if (this._noiseBuf && this._noiseBuf.sampleRate === ctx.sampleRate) return this._noiseBuf;
        const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        this._noiseBuf = buf;
        return buf;
    }

    // The same in stereo, with unrelated sides: whooshes fill the space instead of sitting in the middle
    static _getWideNoise(ctx) {
        if (this._wideNoiseBuf && this._wideNoiseBuf.sampleRate === ctx.sampleRate) return this._wideNoiseBuf;
        const buf = ctx.createBuffer(2, ctx.sampleRate * 2, ctx.sampleRate);
        for (let c = 0; c < 2; c++) {
            const d = buf.getChannelData(c);
            for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        this._wideNoiseBuf = buf;
        return buf;
    }

    // Build the audio graph ahead of the first sound: that takes a moment, which would hold up what it plays along with
    static warmUp() {
        const ctx = this._muted ? null : this.ctx;
        if (!ctx) return;
        this._getReverbIn(ctx);
        this._getNoise(ctx);
        this._getWideNoise(ctx);
    }

    // ── Playback ───────────────────────────────────────────────────────────────

    static play(event, detail = {}) {
        if (this._muted) return;
        const entry = this.EVENTS[event];
        if (!entry) return;
        const ctx = this.ctx;
        if (!ctx) return;
        const [method, tier, trimDb, length, spread] = entry;
        const master = this._getMaster(ctx);
        const now = ctx.currentTime;

        // Multi-action steps can fire the same event several times in one tick
        if (now - (this._lastPlay[event] ?? -1) < this.RETRIGGER_S) return;
        this._lastPlay[event] = now;

        // Small lookahead so the first envelope segment is never clipped mid render-quantum
        const t0 = Math.max(now + 0.006, this._openAt);
        // Every new sound steps in front of the older tails, a big one further than a small one
        this._voices = this._voices.filter(vc => vc.end > now);
        const layer = tier === 'layer';
        this._voices.forEach(vc => {
            if (layer || (vc.tier === 'layer' && now - vc.born < 0.06)) return;
            // A new combo clears the table: whatever the last one left ringing goes with it
            const duck = event === 'deal' ? 0.05 : tier === 'major' ? 0.4 : (vc.tier === 'major' ? 1 : 0.6);
            if (duck >= vc.duck) return;
            vc.duck = duck;
            this._fadeVoice(vc, vc.level * duck, t0, 0.05);
        });
        while (this._voices.length >= this.MAX_VOICES) {
            this._fadeVoice(this._voices.shift(), 0, t0, 0.02);
        }

        // The same small sound several times in a row (three materials to the GY) moves to the background
        const gap = now - this._lastAny;
        if (!layer) {
            this._lastAny = now;
            this._streak = event === this._streak.event && gap < 3 ? { event, n: this._streak.n + 1 } : { event, n: 0 };
        }
        const minor = tier === 'minor';
        const again = minor && event !== 'effect' && event !== 'chain-link' ? -1.2 * Math.min(this._streak.n, 3) : 0;

        // Frequent sounds get a little pitch/level variation to avoid the machine-gun effect
        this._cents = (Math.random() * 2 - 1) * spread;
        const level = Math.pow(10, (trimDb + again + (minor ? (Math.random() * 2 - 1) * 0.8 : 0)) / 20);
        // Fast playback leaves no time for a tail: less room, so steps don't blur into each other
        const room = Math.max(0.45, Math.min(1, gap / 1.1));
        if (event === 'effect') this._climb = gap < this.CLIMB_RESET_S ? this._climb + 1 : 0;
        else if (tier === 'major' || event === 'deal') this._climb = -1;
        if (event === 'deal') this._chordAt = this._handAt = -1;

        const dry = ctx.createGain();
        const wet = ctx.createGain();
        dry.gain.value = level;
        wet.gain.value = level * room;
        dry.connect(master);
        wet.connect(this._getReverbIn(ctx));

        if (typeof ComboMusic !== 'undefined' && !layer) ComboMusic._duckFor(ctx, t0, tier);

        this._t0 = t0;
        this._wet = wet;
        this[method](ctx, this.BASE, dry, detail);
        this._cents = 0;
        this._voices.push({ dry, wet, level, room, tier, duck: 1, born: now, end: t0 + length + 0.2 });
    }

    static _fadeVoice(vc, target, t, tc) {
        [[vc.dry.gain, target], [vc.wet.gain, target * vc.room]].forEach(([p, to]) => {
            p.cancelScheduledValues(t);
            p.setTargetAtTime(to, t, tc);
        });
    }

    // ── Helpers ────────────────────────────────────────────────────────────────

    static _osc(ctx, type = 'sine') {
        const o = ctx.createOscillator();
        o.type = type;
        o.detune.value = this._cents;
        return o;
    }

    static _filter(ctx, type, freq, t, Q) {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.setValueAtTime(freq, t);
        if (Q !== undefined) f.Q.setValueAtTime(Q, t);
        f.detune.value = this._cents;
        return f;
    }

    // Gain node with 0 → peak (linear) → silence (exponential) envelope.
    // gain.value = 0 matters: a GainNode defaults to 1 until the first event, and when float rounding
    // puts a source's first sample one sample before t, that sample passes at full level as a click.
    static _env(ctx, t, peak, attack, end) {
        const g = ctx.createGain();
        g.gain.value = 0;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(peak, t + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, t + end);
        return g;
    }

    // FM synthesis — returns carrier oscillator with modulator wired to its frequency param
    // Caller must connect carrier to a gain node and set its own amplitude envelope
    // A struck note starts bright and mellows while it rings, as bells and strings do. Without `struck` the tone
    // stays as it is (drones, and ComboMusic's plucks, which are mixed for that).
    static _fm(ctx, carrierFreq, modRatio, modIndex, t, duration, waveType = 'sine', struck = true) {
        const mod = this._osc(ctx);
        const modGain = ctx.createGain();
        mod.frequency.setValueAtTime(carrierFreq * modRatio, t);
        const depth = carrierFreq * modIndex;
        modGain.gain.value = depth;
        if (struck) {
            modGain.gain.setValueAtTime(depth * 2.2, t);
            modGain.gain.exponentialRampToValueAtTime(depth * 0.2, t + duration * 0.55);
        }
        const carrier = this._osc(ctx, waveType);
        carrier.frequency.setValueAtTime(carrierFreq, t);
        mod.connect(modGain); modGain.connect(carrier.frequency);
        mod.start(t); mod.stop(t + duration + 0.05);
        return carrier;
    }

    // Stereo panner convenience wrapper
    static _pan(ctx, panValue) {
        const p = ctx.createStereoPanner();
        p.pan.value = panValue;
        return p;
    }

    // Send a node to the reverb (through the current voice's wet bus) with a given wet gain amount
    static _reverbSend(ctx, sourceNode, wetGain) {
        const send = ctx.createGain();
        send.gain.value = wetGain;
        sourceNode.connect(send);
        send.connect(this._wet);
    }

    static _noise(ctx, gainVal, attack, decay, filterType, filterFreq, delay = 0, out = null, Q) {
        const now = this._t0 + delay;
        const dur = attack + decay;
        const src = ctx.createBufferSource();
        src.buffer = this._getNoise(ctx);
        src.loop = true;
        const f = this._filter(ctx, filterType || 'bandpass', filterFreq || 1000, now, Q);
        const g = this._env(ctx, now, gainVal, attack, dur);
        src.connect(f); f.connect(g); g.connect(out || this._master);
        src.start(now, Math.random() * 1.9); src.stop(now + dur + 0.05);
        return g;
    }

    // Noise through a band-pass whose centre sweeps f0 → f1 — whooshes, swells, materialisation
    static _noiseSweep(ctx, out, t, dur, f0, f1, Q, gainVal, attack) {
        const src = ctx.createBufferSource();
        src.buffer = this._getWideNoise(ctx);
        src.loop = true;
        const f = this._filter(ctx, 'bandpass', f0, t, Q);
        f.frequency.exponentialRampToValueAtTime(f1, t + dur);
        const g = this._env(ctx, t, gainVal, attack, dur);
        src.connect(f); f.connect(g); g.connect(out);
        src.start(t, Math.random() * 1.9); src.stop(t + dur + 0.05);
        return g;
    }

    // Pitch-dropping sine thump. The 2nd/3rd harmonic layers let phone and laptop speakers
    // (which roll off below ~120Hz) still "hear" the fundamental.
    static _thump(ctx, out, t, f0, f1, dur, gainVal, harmonics = true) {
        const layers = harmonics ? [[1, 1], [2, 0.4], [3, 0.16]] : [[1, 1]];
        layers.forEach(([mult, lvl]) => {
            const o = this._osc(ctx);
            o.frequency.setValueAtTime(f0 * mult, t);
            o.frequency.exponentialRampToValueAtTime(f1 * mult, t + dur * 0.75);
            const g = this._env(ctx, t, gainVal * lvl, 0.005, dur);
            o.connect(g); g.connect(out);
            o.start(t); o.stop(t + dur + 0.05);
        });
    }

    // A card sliding: a soft hiss with a handful of tiny paper crackles in it, at random moments, pitches and sides
    static _paper(ctx, out, t, dur, gainVal, tone = 3200, grains = 5) {
        this._noiseSweep(ctx, out, t, dur, tone * 0.55, tone * 1.3, 0.8, gainVal * 0.55, dur * 0.55);
        for (let i = 0; i < grains; i++) {
            const at = t - this._t0 + dur * (i + Math.random() * 0.8) / grains;
            const side = this._pan(ctx, Math.random() * 0.9 - 0.45);
            side.connect(out);
            this._noise(ctx, gainVal * (0.4 + Math.random() * 0.6), 0.001, 0.008 + Math.random() * 0.01,
                'bandpass', tone * (0.7 + Math.random() * 0.7), at, side, 1.5);
        }
    }

    // The body of a hit: two damped partials in the range every speaker can play
    static _body(ctx, out, t, freq, dur, gainVal) {
        [[1, 1], [2.32, 0.35]].forEach(([mult, lvl]) => {
            const o = this._osc(ctx);
            o.frequency.setValueAtTime(freq * mult * 1.25, t);
            o.frequency.exponentialRampToValueAtTime(freq * mult, t + 0.03);
            const g = this._env(ctx, t, gainVal * lvl, 0.002, dur / Math.sqrt(mult));
            o.connect(g); g.connect(out);
            this._reverbSend(ctx, g, 0.1);
            o.start(t); o.stop(t + dur + 0.05);
        });
    }

    // ── Sounds ─────────────────────────────────────────────────────────────────

    // Card off the top of the Deck, then an electric piano arpeggio — C5 → E5 → G5, left to right
    static _draw(ctx, v, out) {
        const now = this._t0;
        this._paper(ctx, out, now, 0.13, v * 0.3, 3600);
        [[523.25, 0.05, -0.3], [659.25, 0.12, 0], [783.99, 0.19, 0.3]].forEach(([freq, delay, pan]) => {
            const t = now + delay;
            const carrier = this._fm(ctx, freq, 2, 0.6, t, 0.5, 'triangle');
            const g = this._env(ctx, t, v * 0.36, 0.006, 0.48);
            const side = this._pan(ctx, pan);
            carrier.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.2);
            carrier.start(t); carrier.stop(t + 0.52);
        });
    }

    // Card picked out of the Deck — a flick and two plucked notes, on another step of the scale each time
    static _toHand(ctx, v, out) {
        const now = this._t0;
        const steps = [[783.99, 1046.5], [659.25, 880], [587.33, 783.99], [659.25, 987.77]];
        this._handAt = (this._handAt + 1) % steps.length;
        this._paper(ctx, out, now, 0.12, v * 0.34, 4000);
        steps[this._handAt].forEach((freq, i) => {
            const t = now + 0.05 + i * 0.075;
            const carrier = this._fm(ctx, freq, 2, 0.5, t, 0.36, 'triangle');
            const g = this._env(ctx, t, v * (i ? 0.32 : 0.24), 0.005, 0.34);
            const side = this._pan(ctx, i ? 0.2 : -0.2);
            carrier.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.16);
            carrier.start(t); carrier.stop(t + 0.38);
        });
    }

    // Card laid or Set on the table — slide, then a light tap when it lands
    static _place(ctx, v, out) {
        const now = this._t0;
        const hit = this.LAND_S;
        this._paper(ctx, out, now, hit * 0.9, v * 0.2, 3000);
        this._noise(ctx, v * 0.3, 0.001, 0.018, 'highpass', 3800, hit, out);
        this._noise(ctx, v * 0.26, 0.001, 0.045, 'bandpass', 1500, hit, out, 1.2);
        this._body(ctx, out, now + hit, 390, 0.1, v * 0.4);
        this._thump(ctx, out, now + hit, 190, 85, 0.13, v * 0.24, false);
    }

    // Material tucked under an Xyz Monster — darker slide, then a soft magnetic lock on a low fifth
    static _attach(ctx, v, out) {
        const now = this._t0;
        const hit = this.LAND_S;
        this._paper(ctx, out, now, hit, v * 0.18, 2000, 4);
        this._noise(ctx, v * 0.24, 0.001, 0.03, 'bandpass', 1100, hit, out, 1.5);
        [[293.66, -0.25, 0], [440, 0.25, 0.045]].forEach(([freq, pan, delay]) => {
            const t = now + hit + delay;
            const o = this._fm(ctx, freq, 1, 0.5, t, 0.26);
            const g = this._env(ctx, t, v * 0.3, 0.004, 0.26);
            const side = this._pan(ctx, pan);
            o.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.14);
            o.start(t); o.stop(t + 0.3);
        });
    }

    // Monster played from the hand — slide, then a solid slap on the table: click, paper, wood and weight
    static _normalSummon(ctx, v, out) {
        const now = this._t0;
        const hit = this.LAND_S;
        this._paper(ctx, out, now, hit * 0.9, v * 0.22, 3000, 4);
        // Card edge, then the card itself flexing
        this._noise(ctx, v * 0.5, 0.001, 0.022, 'highpass', 4200, hit, out);
        this._noise(ctx, v * 0.42, 0.002, 0.06, 'bandpass', 1700, hit, out);
        // Hollow wood: noise ringing in a narrow band, and the table's own two notes
        this._noise(ctx, v * 0.5, 0.002, 0.16, 'bandpass', 460, hit, out, 12);
        this._body(ctx, out, now + hit, 330, 0.2, v * 0.55);
        this._thump(ctx, out, now + hit, 175, 62, 0.28, v * 0.5);
    }

    // Rising rush of air into a chord. The chord moves on with every Special Summon — C, Am, F, G — so a long
    // combo plays a progression instead of the same chord ten times
    static _specialSummon(ctx, v, out) {
        const now = this._t0;
        const chords = [
            [523.25, 659.25, 783.99],
            [523.25, 659.25, 880.00],
            [523.25, 698.46, 880.00],
            [587.33, 783.99, 987.77],
        ];
        this._chordAt = (this._chordAt + 1) % chords.length;
        const ng = this._noiseSweep(ctx, out, now, 0.42, 240, 3000, 1.6, v * 0.42, 0.2);
        this._reverbSend(ctx, ng, 0.2);
        const hit = 0.24;
        this._body(ctx, out, now + hit, 261.63, 0.22, v * 0.22);
        chords[this._chordAt].forEach((freq, i) => {
            const t = now + hit + i * 0.028;
            const carrier = this._fm(ctx, freq, 2, 0.42, t, 0.75);
            const g = this._env(ctx, t, v * (0.34 - i * 0.05), 0.01, 0.74);
            const side = this._pan(ctx, (i - 1) * 0.5);
            carrier.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.26);
            carrier.start(t); carrier.stop(t + 0.8);
        });
        // Glitter on top, an octave above the chord's highest note
        this._noise(ctx, v * 0.07, 0.01, 0.24, 'highpass', 6500, hit + 0.04, out);
    }

    // Triangle sweep + noise burst + FM metallic bell — sci-fi tuner synchronization
    static _synchro(ctx, v, out) {
        const now = this._t0;
        const osc = this._osc(ctx, 'triangle');
        osc.frequency.setValueAtTime(120, now);
        osc.frequency.exponentialRampToValueAtTime(1400, now + 0.6);
        const filter = this._filter(ctx, 'bandpass', 300, now, 1.2);
        filter.frequency.exponentialRampToValueAtTime(2400, now + 0.6);
        const g = ctx.createGain();
        g.gain.value = 0;
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(v * 0.38, now + 0.05);
        g.gain.linearRampToValueAtTime(v * 0.42, now + 0.5);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.76);
        osc.connect(filter); filter.connect(g); g.connect(out);
        osc.start(now); osc.stop(now + 0.8);
        // Noise burst at sweep peak
        this._noise(ctx, v * 0.18, 0.02, 0.22, 'bandpass', 2200, 0.5, out);
        // FM metallic bell — ratio 3.5 for inharmonic ring
        const t = now + 0.54;
        const bell = this._fm(ctx, 1318.5, 3.5, 0.6, t, 1.85, 'sine');
        const bg = this._env(ctx, t, v * 0.52, 0.012, 1.9);
        bell.connect(bg); bg.connect(out);
        this._reverbSend(ctx, bg, 0.28);
        bell.start(t); bell.stop(t + 1.95);
        // Two rings of light around it — fifth and octave, one to each side
        [[1976.5, -0.6, 0.13], [2637, 0.6, 0.08]].forEach(([freq, pan, lvl], i) => {
            const ts = t + 0.02 + i * 0.07;
            const shimmer = this._osc(ctx);
            shimmer.frequency.setValueAtTime(freq, ts);
            const sg = this._env(ctx, ts, v * lvl, 0.015, 1.05);
            const side = this._pan(ctx, pan);
            shimmer.connect(sg); sg.connect(side); side.connect(out);
            this._reverbSend(ctx, sg, 0.3);
            shimmer.start(ts); shimmer.stop(ts + 1.1);
        });
        // Body under the bell, so it lands instead of only ringing
        this._body(ctx, out, t, 329.63, 0.35, v * 0.3);
    }

    // Converging tones + noise swirl + FM chord explosion — powerful magical synthesis
    static _fusion(ctx, v, out) {
        const now = this._t0;
        // High sine descending / low sine ascending — meeting on E4
        [[660, 0.3], [110, 0.38]].forEach(([freq, lvl]) => {
            const o = this._osc(ctx);
            o.frequency.setValueAtTime(freq, now);
            o.frequency.exponentialRampToValueAtTime(330, now + 0.68);
            // Swelling toward the point where they meet
            const g = this._env(ctx, now, v * lvl * 0.8, 0.5, 0.95);
            o.connect(g); g.connect(out);
            o.start(now); o.stop(now + 1.0);
        });
        // Swirl — the materials dissolving, all around
        const swirl = this._noiseSweep(ctx, out, now, 0.7, 300, 1500, 1.1, v * 0.34, 0.5);
        this._reverbSend(ctx, swirl, 0.2);
        // Sustained FM chord — C, E, A and D stacked in open steps: rich, but still in the key of the rest
        [[261.63, -0.15], [329.63, 0.45], [440, -0.45], [587.33, 0.15]].forEach(([freq, pan], i) => {
            const t = now + 0.62 + i * 0.025;
            const carrier = this._fm(ctx, freq, 2, 0.4, t, 1.5, 'sine');
            const g = this._env(ctx, t, v * 0.33, 0.02, 1.4);
            const side = this._pan(ctx, pan);
            carrier.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.22);
            carrier.start(t); carrier.stop(t + 1.45);
        });
        // FM sparkle cap
        const t2 = now + 0.65;
        const sparkle = this._fm(ctx, 1760, 3, 0.25, t2, 0.9, 'sine');
        const sg = this._env(ctx, t2, v * 0.22, 0.015, 1.4);
        sparkle.connect(sg); sg.connect(out);
        this._reverbSend(ctx, sg, 0.3);
        sparkle.start(t2); sparkle.stop(t2 + 1.45);
    }

    // Stereo sawtooth approach + triple-layer collision + sub-bass + dual FM metallic ring
    static _contactFusion(ctx, v, out) {
        const now = this._t0;
        // High sawtooth rushing down from the left, low one rushing up from the right → center
        [[1600, -0.75, 0.26, 0.05], [70, 0.75, 0.34, 0.1]].forEach(([freq, pan, lvl, attack]) => {
            const o = this._osc(ctx, 'sawtooth');
            o.frequency.setValueAtTime(freq, now);
            o.frequency.exponentialRampToValueAtTime(392, now + 0.3);
            const p = ctx.createStereoPanner();
            p.pan.setValueAtTime(pan, now);
            p.pan.linearRampToValueAtTime(0, now + 0.3);
            const soft = this._filter(ctx, 'lowpass', 2400, now, 0.5);
            const g = this._env(ctx, now, v * lvl, attack, 0.36);
            o.connect(soft); soft.connect(p); p.connect(g); g.connect(out);
            o.start(now); o.stop(now + 0.4);
        });
        // Triple-layer collision impact
        const hit = 0.3;
        this._noise(ctx, v * 0.5, 0.004, 0.22, 'bandpass', 650, hit, out);
        this._noise(ctx, v * 0.32, 0.003, 0.14, 'lowpass', 280, hit, out);
        this._noise(ctx, v * 0.2, 0.003, 0.07, 'highpass', 3200, hit, out);
        // Collision thud
        this._body(ctx, out, now + hit, 294, 0.24, v * 0.4);
        this._thump(ctx, out, now + hit, 80, 36, 0.3, v * 0.6);
        // Two slightly detuned FM tones — stereo metallic resonance
        const t = now + hit + 0.05;
        [[392, -0.5], [396, 0.5]].forEach(([freq, pan]) => {
            const merged = this._fm(ctx, freq, 2.8, 1.2, t, 0.78, 'sine');
            merged.frequency.linearRampToValueAtTime(freq * 0.84, t + 0.38);
            const mg = this._env(ctx, t, v * 0.38, 0.024, 0.86);
            const panner = this._pan(ctx, pan);
            merged.connect(mg); mg.connect(panner); panner.connect(out);
            this._reverbSend(ctx, mg, 0.12);
            merged.start(t); merged.stop(t + 0.92);
        });
    }

    // Three falling blips pulled into the overlay, then a slam that opens into a deep gong
    static _xyz(ctx, v, out) {
        const now = this._t0;
        // Materials pulled in, circling: left, right, centre
        [[659.25, -0.6], [440, 0.6], [293.66, 0]].forEach(([freq, pan], i) => {
            const t = now + i * 0.13;
            const osc = this._osc(ctx, 'triangle');
            osc.frequency.setValueAtTime(freq, t);
            osc.frequency.exponentialRampToValueAtTime(freq * 0.2, t + 0.2);
            const g = this._env(ctx, t, v * 0.3, 0.012, 0.24);
            const side = this._pan(ctx, pan);
            osc.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.12);
            osc.start(t); osc.stop(t + 0.28);
        });
        // Air rushing in behind them
        this._noiseSweep(ctx, out, now, 0.4, 1800, 260, 1.4, v * 0.26, 0.3);
        const hit = 0.4;
        const ts = now + hit;
        // Slam: crack, body and weight
        this._noise(ctx, v * 0.4, 0.002, 0.06, 'bandpass', 1300, hit, out, 1.0);
        this._noise(ctx, v * 0.34, 0.005, 0.26, 'lowpass', 260, hit, out);
        this._body(ctx, out, ts, 220, 0.4, v * 0.6);
        this._thump(ctx, out, ts, 72, 36, 0.8, v * 0.5);
        // Gong — the part of an Xyz Summon every speaker can play
        [[220, -0.35, 0.34, 1.25], [329.63, 0.35, 0.26, 1.0], [659.25, 0, 0.1, 0.7]].forEach(([freq, pan, lvl, dur]) => {
            const gong = this._fm(ctx, freq, 1.41, 0.7, ts, dur);
            const g = this._env(ctx, ts, v * lvl, 0.008, dur);
            const side = this._pan(ctx, pan);
            gong.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.26);
            gong.start(ts); gong.stop(ts + dur + 0.05);
        });
    }

    // Circuit nodes activating + FM crystalline ping + highpass digital noise
    static _link(ctx, v, out) {
        const now = this._t0;
        // Six square wave circuit ticks — digital nodes coming online (low-passed to take the edge off)
        const tickLp = this._filter(ctx, 'lowpass', 3200, now, 0.7);
        tickLp.connect(out);
        [220, 330, 440, 587, 784, 1047].forEach((freq, i) => {
            const t = now + i * 0.055;
            const osc = this._osc(ctx, 'square');
            osc.frequency.setValueAtTime(freq, t);
            const g = this._env(ctx, t, v * 0.12, 0.005, 0.12);
            const side = this._pan(ctx, (i % 2 ? 1 : -1) * (0.75 - i * 0.13));
            osc.connect(g); g.connect(side); side.connect(tickLp);
            this._reverbSend(ctx, side, 0.05);
            osc.start(t); osc.stop(t + 0.15);
        });
        // FM crystalline ping — link established, ratio 3 for bright bell
        const t = now + 0.36;
        const ping = this._fm(ctx, 1568, 3, 0.4, t, 0.82, 'sine');
        const pg = this._env(ctx, t, v * 0.4, 0.012, 1.0);
        ping.connect(pg); pg.connect(out);
        this._reverbSend(ctx, pg, 0.22);
        ping.start(t); ping.stop(t + 1.05);
        // The arrows lock in: a low fifth under the ping
        this._body(ctx, out, t, 261.63, 0.3, v * 0.34);
        this._body(ctx, out, t + 0.03, 392, 0.26, v * 0.22);
        // Data flowing
        this._noise(ctx, v * 0.09, 0.01, 0.24, 'highpass', 5500, 0.34, out);
    }

    // Ascending slide + FM metallic click — futuristic armor/weapon equip
    static _equip(ctx, v, out) {
        const now = this._t0;
        // Sharp ascending slide — equip locking on
        const slide = this._osc(ctx);
        slide.frequency.setValueAtTime(200, now);
        slide.frequency.exponentialRampToValueAtTime(750, now + 0.12);
        const sg = this._env(ctx, now, v * 0.34, 0.012, 0.18);
        slide.connect(sg); sg.connect(out);
        slide.start(now); slide.stop(now + 0.22);
        // FM metallic click — ratio 4 for sharp inharmonic clank
        const t = now + 0.11;
        const bell = this._fm(ctx, 1046.5, 4, 0.5, t, 0.72, 'triangle');
        const bg = this._env(ctx, t, v * 0.48, 0.008, 0.72);
        bell.connect(bg); bg.connect(out);
        this._reverbSend(ctx, bg, 0.16);
        bell.start(t); bell.stop(t + 0.77);
        // The clasp: a short knock right on the clank
        this._body(ctx, out, t, 523.25, 0.12, v * 0.3);
        // High shimmer
        const shimmer = this._osc(ctx);
        shimmer.frequency.setValueAtTime(2093, t + 0.02);
        const shg = this._env(ctx, t + 0.02, v * 0.15, 0.015, 0.48);
        shimmer.connect(shg); shg.connect(out);
        shimmer.start(t + 0.02); shimmer.stop(t + 0.55);
    }

    // Crystal bell. Activations that follow each other climb a pentatonic scale (G5 → G6), so a combo is heard
    // building up; the next big summon starts it over from the bottom
    static _effect(ctx, v, out) {
        const now = this._t0;
        const scale = [783.99, 880, 1046.5, 1174.66, 1318.5, 1567.98];
        // Once at the top, keep turning around the last few notes instead of repeating one
        const top = scale.length - 1;
        const over = Math.max(0, this._climb - top);
        const at = Math.max(0, this._climb <= top ? this._climb : top - [0, 1, 2, 1][over % 4]);
        const freq = scale[at];
        const pan = (at % 2 ? 1 : -1) * 0.22;
        const carrier = this._fm(ctx, freq, 3.5, 0.24, now, 0.62);
        const g = this._env(ctx, now, v * 0.32, 0.006, 0.62);
        const side = this._pan(ctx, pan);
        carrier.connect(g); g.connect(side); side.connect(out);
        this._reverbSend(ctx, g, 0.24);
        carrier.start(now); carrier.stop(now + 0.66);
        // Octave below — body under the sparkle
        const low = this._fm(ctx, freq / 2, 1, 0.3, now, 0.46);
        const lg = this._env(ctx, now, v * 0.24, 0.008, 0.46);
        const lowSide = this._pan(ctx, -pan);
        low.connect(lg); lg.connect(lowSide); lowSide.connect(out);
        low.start(now); low.stop(now + 0.5);
    }

    static _chainNote(link) {
        return this.CHAIN_NOTES[Math.max(0, Math.min((link || 1) - 1, this.CHAIN_NOTES.length - 1))];
    }

    // A link going on the chain: the ring of metal closing on metal, twice, and this link's note over it. The first
    // link has nothing to close on yet, so it's the note alone.
    static _chainLink(ctx, v, out, { link = 1 } = {}) {
        const now = this._t0;
        const freq = this._chainNote(link);
        const pan = this._pan(ctx, (link % 2 ? -1 : 1) * 0.18);
        pan.connect(out);
        if (link > 1) {
            [[0, 1], [0.055, 0.7]].forEach(([delay, level]) => {
                const t = now + delay;
                this._noise(ctx, v * 0.2 * level, 0.001, 0.014, 'highpass', 4200, delay, pan);
                // Partials of a small steel ring: not in any scale, and too short to hear as notes
                [[1870, 0.12, 0.1], [2930, 0.09, 0.075], [4410, 0.05, 0.05]].forEach(([f, lvl, dur]) => {
                    const o = this._osc(ctx, 'triangle');
                    o.frequency.setValueAtTime(f * (delay ? 1.06 : 1), t);
                    const g = this._env(ctx, t, v * lvl * level, 0.001, dur);
                    o.connect(g); g.connect(pan);
                    this._reverbSend(ctx, g, 0.12);
                    o.start(t); o.stop(t + dur + 0.02);
                });
            });
            this._body(ctx, out, now + 0.055, 392, 0.09, v * 0.26);
        }
        const at = now + (link > 1 ? 0.06 : 0);
        const note = this._fm(ctx, freq, 2, 0.7, at, 0.5, 'triangle');
        const g = this._env(ctx, at, v * 0.36, 0.005, 0.48);
        note.connect(g); g.connect(pan);
        this._reverbSend(ctx, g, 0.22);
        note.start(at); note.stop(at + 0.52);
        const low = this._fm(ctx, freq / 2, 1, 0.3, at, 0.36);
        const lg = this._env(ctx, at, v * 0.2, 0.008, 0.36);
        low.connect(lg); lg.connect(out);
        low.start(at); low.stop(at + 0.4);
    }

    // A link coming off as it resolves: a light unlatching, and its note again, shorter. The first link is the end of
    // the chain, so its note gets the low octave and the fifth to rest on.
    static _chainResolve(ctx, v, out, { link = 1 } = {}) {
        const now = this._t0;
        const freq = this._chainNote(link);
        this._noise(ctx, v * 0.16, 0.001, 0.016, 'bandpass', 3400, 0, out, 1.4);
        const notes = link > 1 ? [[freq, 0.24, 0.26]] : [[freq, 0.2, 0.42], [freq / 2, 0.12, 0.5], [freq * 0.75, 0.11, 0.46]];
        notes.forEach(([f, level, dur], i) => {
            const t = now + 0.012 + i * 0.012;
            const note = this._fm(ctx, f, 2, 0.35, t, dur, 'triangle');
            const g = this._env(ctx, t, v * level, 0.005, dur);
            const side = this._pan(ctx, [0, -0.2, 0.2][i]);
            note.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.2);
            note.start(t); note.stop(t + dur + 0.04);
        });
    }

    // Glass crack + resonant power-down buzz + weighty thump — aggressive spell cancellation
    static _negate(ctx, v, out) {
        const now = this._t0;
        // Crack — the effect shattering
        this._noise(ctx, v * 0.34, 0.001, 0.05, 'highpass', 3000, 0, out);
        // Sawtooth + tritone square through a closing resonant low-pass — power being cut
        const lp = this._filter(ctx, 'lowpass', 5000, now, 5);
        lp.frequency.exponentialRampToValueAtTime(420, now + 0.32);
        const bus = this._env(ctx, now, 1, 0.004, 0.4);
        lp.connect(bus); bus.connect(out);
        this._reverbSend(ctx, bus, 0.12);
        [['sawtooth', 600, 120, 0.42], ['square', 424, 85, 0.2]].forEach(([type, f0, f1, lvl]) => {
            const o = this._osc(ctx, type);
            o.frequency.setValueAtTime(f0, now);
            o.frequency.exponentialRampToValueAtTime(f1, now + 0.28);
            const g = ctx.createGain();
            g.gain.value = v * lvl;
            o.connect(g); g.connect(lp);
            o.start(now); o.stop(now + 0.45);
        });
        // Weight — the denial lands
        this._thump(ctx, out, now + 0.01, 150, 48, 0.26, v * 0.5);
        // Hard noise burst
        this._noise(ctx, v * 0.3, 0.004, 0.2, 'bandpass', 900, 0.02, out);
    }

    // Swept-noise swing + filtered edge + heavy impact — combat strike
    static _attack(ctx, v, out) {
        const now = this._t0;
        // Whoosh — air moving, band-pass sweeping up as the swing accelerates
        this._noiseSweep(ctx, out, now, 0.16, 350, 2600, 1.2, v * 0.42, 0.09);
        // Tonal edge under the whoosh
        const osc = this._osc(ctx, 'sawtooth');
        osc.frequency.setValueAtTime(180, now);
        osc.frequency.exponentialRampToValueAtTime(1400, now + 0.1);
        const lp = this._filter(ctx, 'lowpass', 1800, now, 0.8);
        const g = this._env(ctx, now, v * 0.12, 0.05, 0.16);
        osc.connect(lp); lp.connect(g); g.connect(out);
        osc.start(now); osc.stop(now + 0.2);
        // Impact
        const hit = 0.14; // the lunge connects
        this._noise(ctx, v * 0.4, 0.001, 0.045, 'bandpass', 1700, hit, out, 0.9);
        this._noise(ctx, v * 0.6, 0.002, 0.13, 'bandpass', 620, hit, out, 1.2);
        this._body(ctx, out, now + hit, 294, 0.24, v * 0.66);
        this._thump(ctx, out, now + hit, 160, 44, 0.34, v * 0.4);
    }

    // Heavy descending sine + thud + lowpass noise — health loss penalty
    static _lpDamage(ctx, v, out) {
        const now = this._t0;
        // Descending tone — HP draining
        const osc = this._osc(ctx);
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(60, now + 0.32);
        const g = this._env(ctx, now, v * 0.52, 0.008, 0.44);
        osc.connect(g); g.connect(out);
        this._reverbSend(ctx, g, 0.12);
        osc.start(now); osc.stop(now + 0.48);
        // Thud — weight of the hit
        this._thump(ctx, out, now, 90, 38, 0.28, v * 0.44);
        // The same fall two octaves up, through a closing filter: this is the part small speakers play
        const growl = this._osc(ctx, 'sawtooth');
        growl.frequency.setValueAtTime(466, now);
        growl.frequency.exponentialRampToValueAtTime(175, now + 0.34);
        const gl = this._filter(ctx, 'lowpass', 1900, now, 1.5);
        gl.frequency.exponentialRampToValueAtTime(380, now + 0.36);
        const gg = this._env(ctx, now, v * 0.44, 0.006, 0.42);
        growl.connect(gl); gl.connect(gg); gg.connect(out);
        growl.start(now); growl.stop(now + 0.46);
        // Crunch on the hit
        this._noise(ctx, v * 0.34, 0.002, 0.07, 'bandpass', 1100, 0, out, 1.2);
        // Low-pass noise punch
        this._noise(ctx, v * 0.18, 0.003, 0.1, 'lowpass', 320, 0, out);
    }

    // FM chime arpeggio + sparkle — warm glowing health recovery
    static _lpRecover(ctx, v, out) {
        const now = this._t0;
        [[523.25, 0], [659.25, 0.065], [783.99, 0.13]].forEach(([freq, delay]) => {
            const t = now + delay;
            const carrier = this._fm(ctx, freq, 2, 0.5, t, 0.48, 'sine');
            const g = this._env(ctx, t, v * 0.3, 0.008, 0.44);
            carrier.connect(g); g.connect(out);
            this._reverbSend(ctx, g, 0.2);
            carrier.start(t); carrier.stop(t + 0.5);
        });
        // High sparkle tail
        this._noise(ctx, v * 0.1, 0.008, 0.2, 'highpass', 5000, 0.1, out);
    }

    // Card dropping into the pit — flutter, a hollow breath falling away and a muted low note where it lands
    static _toGY(ctx, v, out) {
        const now = this._t0;
        this._paper(ctx, out, now, 0.2, v * 0.2, 2300);
        const sw = this._noiseSweep(ctx, out, now, 0.42, 1300, 300, 1.8, v * 0.36, 0.05);
        this._reverbSend(ctx, sw, 0.18);
        // Falling tone, with an octave on top that phones can follow
        [['sine', 300, 70, 0.32], ['triangle', 620, 190, 0.2]].forEach(([type, f0, f1, lvl]) => {
            const osc = this._osc(ctx, type);
            osc.frequency.setValueAtTime(f0, now);
            osc.frequency.exponentialRampToValueAtTime(f1, now + 0.36);
            const g = this._env(ctx, now, v * lvl, 0.01, 0.46);
            osc.connect(g); g.connect(out);
            this._reverbSend(ctx, g, 0.18);
            osc.start(now); osc.stop(now + 0.5);
        });
    }

    // Card pulled through a rift — air sucked away, a tone slipping upward and a glint left behind
    static _toBanish(ctx, v, out) {
        const now = this._t0;
        this._paper(ctx, out, now, 0.12, v * 0.16, 2800, 4);
        // Reverse swell — slow attack, abrupt end
        const sw = this._noiseSweep(ctx, out, now, 0.26, 700, 3600, 1.4, v * 0.36, 0.2);
        this._reverbSend(ctx, sw, 0.24);
        const osc = this._osc(ctx, 'triangle');
        osc.frequency.setValueAtTime(330, now);
        osc.frequency.exponentialRampToValueAtTime(1320, now + 0.22);
        const g = this._env(ctx, now, v * 0.26, 0.06, 0.26);
        osc.connect(g); g.connect(out);
        this._reverbSend(ctx, g, 0.2);
        osc.start(now); osc.stop(now + 0.3);
        // Glint, off to the side
        const t = now + 0.21;
        const glint = this._fm(ctx, 1975.53, 3, 0.2, t, 0.42);
        const gg = this._env(ctx, t, v * 0.12, 0.004, 0.42);
        const side = this._pan(ctx, 0.5);
        glint.connect(gg); gg.connect(side); side.connect(out);
        this._reverbSend(ctx, gg, 0.4);
        glint.start(t); glint.stop(t + 0.46);
    }

    // Deep sacrifice thud + dark filtered sawtooth rise — ominous power
    static _tribute(ctx, v, out) {
        const now = this._t0;
        // Kick — deep sacrifice impact
        this._body(ctx, out, now, 233, 0.26, v * 0.5);
        this._thump(ctx, out, now, 90, 40, 0.28, v * 0.6);
        // Bandpass impact noise burst
        this._noise(ctx, v * 0.32, 0.004, 0.12, 'bandpass', 700, 0, out);
        // Two sawtooths a fifth apart rising through an opening filter — the monster coming up out of the dark
        const tr = now + 0.16;
        [[130.81, 0.3, -0.45], [196, 0.2, 0.45]].forEach(([freq, lvl, pan]) => {
            const rise = this._osc(ctx, 'sawtooth');
            rise.frequency.setValueAtTime(freq, tr);
            rise.frequency.exponentialRampToValueAtTime(freq * 4, now + 0.75);
            const filter = this._filter(ctx, 'lowpass', 500, tr);
            filter.frequency.exponentialRampToValueAtTime(3200, now + 0.75);
            const rg = this._env(ctx, tr, v * lvl, 0.12, 0.8);
            const side = this._pan(ctx, pan);
            rise.connect(filter); filter.connect(rg); rg.connect(side); side.connect(out);
            this._reverbSend(ctx, rg, 0.18);
            rise.start(tr); rise.stop(tr + 0.85);
        });
    }

    // FM drone + inharmonic FM ceremonial bells + long reverb — dark ancient invocation
    static _ritual(ctx, v, out) {
        const now = this._t0;
        // FM drone — warm atmospheric undertone
        const drone = this._fm(ctx, 110, 0.5, 0.2, now, 1.1, 'sine', false);
        const dg = this._env(ctx, now, v * 0.3, 0.18, 1.1);
        drone.connect(dg); dg.connect(out);
        this._reverbSend(ctx, dg, 0.3);
        drone.start(now); drone.stop(now + 1.15);
        // Three FM bells — ratio 2.76 gives inharmonic brass-bell character
        [329.63, 493.88, 659.25].forEach((freq, i) => {
            const t = now + 0.1 + i * 0.22;
            const bell = this._fm(ctx, freq, 2.76, 0.45, t, 0.88, 'sine');
            const g = this._env(ctx, t, v * 0.42, 0.008, 0.9);
            const side = this._pan(ctx, [-0.5, 0.5, -0.2][i]);
            bell.connect(g); g.connect(side); side.connect(out);
            this._reverbSend(ctx, g, 0.32);
            bell.start(t); bell.stop(t + 0.93);
        });
        // Final sustained FM bell — ritual complete
        const t2 = now + 0.78;
        const finalBell = this._fm(ctx, 987.77, 2.76, 0.38, t2, 1.15, 'sine');
        const bg = this._env(ctx, t2, v * 0.54, 0.015, 1.95);
        finalBell.connect(bg); bg.connect(out);
        this._reverbSend(ctx, bg, 0.42);
        finalBell.start(t2); finalBell.stop(t2 + 2.0);
    }

    // Stereo panning convergence — chimes sweep left/right to center + burst chord
    static _pendulum(ctx, v, out) {
        const now = this._t0;
        // High chime from the left, low chime from the right, both converging on A4
        [[880, -0.8], [220, 0.8]].forEach(([freq, pan]) => {
            const o = this._osc(ctx);
            o.frequency.setValueAtTime(freq, now);
            o.frequency.exponentialRampToValueAtTime(440, now + 0.42);
            const p = ctx.createStereoPanner();
            p.pan.setValueAtTime(pan, now);
            p.pan.linearRampToValueAtTime(0, now + 0.42);
            const g = this._env(ctx, now, v * 0.28, 0.03, 0.52);
            o.connect(p); p.connect(g); g.connect(out);
            o.start(now); o.stop(now + 0.57);
        });
        // Burst chord at convergence — F major around the A they met on, swinging side to side
        this._body(ctx, out, now + 0.38, 349.23, 0.3, v * 0.24);
        [[440, -0.7], [523.25, 0.7], [698.46, -0.45], [880, 0.45]].forEach(([freq, pan], i) => {
            const t = now + 0.38 + i * 0.06;
            const osc = this._fm(ctx, freq, 2, 0.35, t, 0.75);
            const g = this._env(ctx, t, v * 0.25, 0.01, 0.75);
            const panner = this._pan(ctx, pan);
            osc.connect(g); g.connect(panner); panner.connect(out);
            this._reverbSend(ctx, g, 0.2);
            osc.start(t); osc.stop(t + 0.8);
        });
    }

    // Another combo picked — a quick flick of cards running together into one crisp snap, with a short round note
    // in it. Over in a quarter of a second: it answers a click, and the next sound is the combo itself.
    // The snap falls where DuelSimulator.dealCards() has the hand in place; change the timing of both together.
    static _deal(ctx, v, out) {
        const now = this._t0;
        const hit = 0.085;
        const t = now + hit;
        // Flick: each card sooner after the last, louder and brighter, left to right
        [0, 0.034, 0.058, 0.074].forEach((at, i) => {
            const side = this._pan(ctx, -0.5 + i * 0.3);
            side.connect(out);
            this._noise(ctx, v * (0.5 + i * 0.16), 0.001, 0.011, 'bandpass', 2300 + i * 450, at, side, 1.3);
        });
        // Snap: edge, card, table
        this._noise(ctx, v * 0.55, 0.001, 0.012, 'highpass', 3600, hit, out);
        this._noise(ctx, v * 0.5, 0.001, 0.032, 'bandpass', 1500, hit, out, 1.0);
        this._body(ctx, out, t, 330, 0.1, v * 0.62);
        this._thump(ctx, out, t, 215, 85, 0.11, v * 0.5);
        // The note in it, one step up the scale each time (C D E G)
        const notes = [523.25, 587.33, 659.25, 783.99];
        this._dealAt = (this._dealAt + 1) % notes.length;
        [[1, 0.34, 0.17], [2, 0.1, 0.1]].forEach(([mult, lvl, dur]) => {
            const note = this._fm(ctx, notes[this._dealAt] * mult, 1, 0.4, t, dur);
            const g = this._env(ctx, t, v * lvl, 0.002, dur);
            note.connect(g); g.connect(out);
            this._reverbSend(ctx, g, 0.08);
            note.start(t); note.stop(t + dur + 0.03);
        });
    }

    // Soft wooden tick — the quiet step in between (a reveal, a phase, a position change)
    static _step(ctx, v, out) {
        const now = this._t0;
        this._noise(ctx, v * 0.2, 0.001, 0.02, 'bandpass', 2400, 0, out, 1.5);
        this._body(ctx, out, now, 880, 0.05, v * 0.2);
    }

    // FM arpeggio + sparkle pair + wide stereo sustained chord — ultimate fanfare
    static _comboComplete(ctx, v, out) {
        const now = this._t0;
        // 4-note FM arpeggio with subtle stereo spread
        [[523.25, 0, -0.25], [659.25, 0.12, 0.25], [783.99, 0.24, -0.15], [1046.5, 0.36, 0]].forEach(([freq, delay, pan]) => {
            const t = now + delay;
            const carrier = this._fm(ctx, freq, 2, 0.6, t, 0.65, 'sine');
            const g = this._env(ctx, t, v * 0.42, 0.01, 0.62);
            const panner = this._pan(ctx, pan);
            carrier.connect(g); g.connect(panner); panner.connect(out);
            this._reverbSend(ctx, g, 0.2);
            carrier.start(t); carrier.stop(t + 0.67);
        });
        // FM sparkle pair — E6 then G6
        [[1318.5, 0], [1567.98, 0.085]].forEach(([freq, offset]) => {
            const t = now + 0.5 + offset;
            const carrier = this._fm(ctx, freq, 3, 0.3, t, 1.0, 'sine');
            const g = this._env(ctx, t, v * 0.22, 0.008, 0.95);
            carrier.connect(g); g.connect(out);
            this._reverbSend(ctx, g, 0.35);
            carrier.start(t); carrier.stop(t + 1.0);
        });
        // Sustained wide stereo chord with a C3 root for weight
        const cs = now + 0.58;
        [[130.81, 0, 0.26], [523.25, -0.3, 0.32], [659.25, 0.3, 0.32], [783.99, 0, 0.32]].forEach(([freq, pan, lvl]) => {
            const carrier = this._fm(ctx, freq, 2, 0.35, cs, 1.5, 'sine');
            const g = this._env(ctx, cs, v * lvl, 0.04, 1.45);
            const panner = this._pan(ctx, pan);
            carrier.connect(g); g.connect(panner); panner.connect(out);
            this._reverbSend(ctx, g, 0.42);
            carrier.start(cs); carrier.stop(cs + 1.5);
        });
    }

    // ── Controls ───────────────────────────────────────────────────────────────

    // Ramps the master bus so muting also silences tails that are still ringing
    static _applyMaster() {
        if (!this._master) return;
        const p = this._master.gain;
        const t = this._master.context.currentTime;
        p.cancelScheduledValues(t);
        p.setTargetAtTime(this._muted ? 0 : this._masterVolume / this.BASE, t, 0.02);
    }

    // Muting holds for every board on the page and for the next visit. Boards repaint their button on the event.
    static toggleMute() {
        this._muted = !this._muted;
        try { localStorage.setItem('combo-sounds', this._muted ? 'off' : 'on'); } catch (e) { /* storage unavailable */ }
        this._applyMaster();
        this._announceMute();
        return this._muted;
    }

    static _readMuted() {
        try { return localStorage.getItem('combo-sounds') === 'off'; } catch (e) { return false; }
    }

    static _announceMute() {
        document.dispatchEvent(new CustomEvent('combo-sounds:mute', { detail: { muted: this._muted } }));
    }

    static setVolume(v) {
        this._masterVolume = Math.max(0, Math.min(1, v));
        this._applyMaster();
    }

    static get isMuted() {
        return this._muted;
    }
}

window.ComboSounds = ComboSounds;
// Boards drawn before this file arrived show "Sound On": tell them if the reader had muted it
if (ComboSounds.isMuted) ComboSounds._announceMute();

/**
 * ComboMusic — generative ambient background loops, synthesized on ComboSounds' audio graph.
 * One of the tracks in TRACKS is picked at random per start; all of them are mixed to sit under the
 * SFX: they duck beneath every ComboSounds.play() and follow its mute/volume.
 *
 * Usage: ComboMusic.start() / ComboMusic.stop() — start(i) forces a track, for auditioning
 *
 * Signal flow:  layers ───────→ fade → duck → ComboSounds master
 *               layer sends ──→ fade → duck → ComboSounds reverb
 */
class ComboMusic {
    static _dry = null;     // { fade, duck }
    static _wet = null;     // { fade, duck }
    static _timer = null;
    static _nextBar = 0;
    static _bar = 0;
    static _track = 0;

    // ~-30 dB short-term — roughly 6 dB under the quietest regular SFX tier
    static LEVEL = 0.53;
    static LOOKAHEAD_S = 2.5;

    /**
     * Each track is { id, name, bar (seconds), gain (x LEVEL), chords, notes, build }.
     * `chords` cycle one per bar; `notes` is the scale the track's struck layer draws from.
     * Voicings stay under ~600Hz so the pads sit below the SFX.
     */
    static TRACKS = [
        {
            id: 'drift',
            name: 'Aether Drift',
            bar: 8,
            gain: 1,
            // A minor (relative of the C-major SFX palette): Am9 -> Fmaj7 -> Cmaj9 -> Em7(add11)
            chords: [
                { root: 110.00, pad: [220.00, 261.63, 329.63, 493.88] },
                { root: 87.31,  pad: [174.61, 220.00, 261.63, 329.63] },
                { root: 130.81, pad: [164.81, 196.00, 246.94, 293.66] },
                { root: 82.41,  pad: [196.00, 246.94, 293.66, 440.00] },
            ],
            notes: [440.00, 523.25, 587.33, 659.25, 783.99, 880.00],
            build: (ctx, t, track, out) => ComboMusic._buildDrift(ctx, t, track, out),
        },
        {
            id: 'undertow',
            name: 'Undertow',
            bar: 6.4,   // eight 0.8s beats — 75 BPM
            gain: 0.95,
            // D minor, darker and a step down: Dm9 -> Bbmaj7 -> Gm7 -> A7sus4
            chords: [
                { root: 73.42,  pad: [146.83, 174.61, 220.00, 329.63] },
                { root: 116.54, pad: [174.61, 233.08, 293.66, 349.23] },
                { root: 98.00,  pad: [146.83, 174.61, 233.08, 293.66] },
                { root: 110.00, pad: [164.81, 220.00, 293.66, 329.63] },
            ],
            notes: [293.66, 349.23, 392.00, 440.00, 523.25, 587.33],
            build: (ctx, t, track, out) => ComboMusic._buildUndertow(ctx, t, track, out),
        },
    ];

    static get isPlaying() {
        return this._timer !== null;
    }

    static get track() {
        return this._track;
    }

    static get trackName() {
        return this.TRACKS[this._track].name;
    }

    // A track is drawn at random per start, so repeat visits don't always open on the same one.
    // Pass an index to force a particular track instead.
    static start(track) {
        if (this._timer) return;
        const ctx = ComboSounds.ctx;
        if (!ctx) return;
        this._track = Number.isInteger(track)
            ? ((track % this.TRACKS.length) + this.TRACKS.length) % this.TRACKS.length
            : Math.floor(Math.random() * this.TRACKS.length);
        // Fresh buses per start so notes still queued from a previous stop() stay silent
        const level = this.LEVEL * this.TRACKS[this._track].gain;
        const bus = (dest) => {
            const fade = ctx.createGain();
            const duck = ctx.createGain();
            fade.gain.value = 0;
            fade.gain.setTargetAtTime(level, ctx.currentTime, 1.2);
            fade.connect(duck); duck.connect(dest);
            return { fade, duck };
        };
        this._dry = bus(ComboSounds._getMaster(ctx));
        this._wet = bus(ComboSounds._getReverbIn(ctx));
        this._nextBar = ctx.currentTime + 0.1;
        this._bar = 0;
        this._tick();
        this._timer = setInterval(() => this._tick(), 500);
        this._resumeOnGesture(ctx);
    }

    // start() may run outside a user gesture (e.g. after an async load), where autoplay policy keeps
    // the context suspended — resume it on the first interaction instead
    static _resumeOnGesture(ctx) {
        if (ctx.state === 'running') return;
        const resume = () => {
            ctx.resume().catch(() => {});
            ['pointerdown', 'keydown'].forEach(type => document.removeEventListener(type, resume, true));
        };
        ['pointerdown', 'keydown'].forEach(type => document.addEventListener(type, resume, true));
    }

    static stop() {
        if (!this._timer) return;
        clearInterval(this._timer);
        this._timer = null;
        const buses = [this._dry, this._wet];
        const t = this._dry.fade.context.currentTime;
        buses.forEach(({ fade }) => {
            fade.gain.cancelScheduledValues(t);
            fade.gain.setTargetAtTime(0, t, 0.4);
        });
        setTimeout(() => buses.forEach(({ duck }) => duck.disconnect()), (this.LOOKAHEAD_S + 3) * 1000);
        this._dry = null;
        this._wet = null;
    }

    // Sidechain-style dip under sound effects, deeper and longer for bigger events
    static _duckFor(ctx, t, tier) {
        if (!this._dry || this._dry.duck.context !== ctx) return;
        const [depth, hold] = { major: [0.3, 1.2], mid: [0.5, 0.5], minor: [0.7, 0.2] }[tier];
        [this._dry.duck.gain, this._wet.duck.gain].forEach(p => {
            p.cancelScheduledValues(t);
            p.setTargetAtTime(depth, t, 0.03);
            p.setTargetAtTime(1, t + hold, 0.6);
        });
    }

    static _tick() {
        const ctx = this._dry.fade.context;
        const track = this.TRACKS[this._track];
        // Throttled timers (background tab) — skip missed bars instead of bursting them all at once
        if (this._nextBar < ctx.currentTime - 0.5) this._nextBar = ctx.currentTime + 0.1;
        while (this._nextBar < ctx.currentTime + this.LOOKAHEAD_S) {
            track.build(ctx, this._nextBar, track, this._dry.fade);
            this._nextBar += track.bar;
            this._bar++;
        }
    }

    // The chord this bar lands on
    static _chord(track) {
        return track.chords[this._bar % track.chords.length];
    }

    static _send(ctx, node, amount) {
        const s = ctx.createGain();
        s.gain.value = amount;
        node.connect(s); s.connect(this._wet.fade);
    }

    // Gain with a slow fade-in, sustain and fade-out over [t, end]
    static _swell(ctx, t, end, level, attack, release) {
        const g = ctx.createGain();
        g.gain.value = 0;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(level, t + attack);
        g.gain.setValueAtTime(level, end - release);
        g.gain.linearRampToValueAtTime(0, end);
        return g;
    }

    // Sustained pad — a detuned oscillator pair per note, spread across the stereo field and shared
    // through one slowly breathing low-pass
    static _pad(ctx, t, end, notes, out, { wave, cutoff, sweep, detune, level, attack, wet }) {
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.Q.value = 0.4;
        lp.frequency.value = cutoff;
        const lfo = ctx.createOscillator();
        const lfoG = ctx.createGain();
        lfo.frequency.value = 0.06 + Math.random() * 0.04;
        lfoG.gain.value = sweep;
        lfo.connect(lfoG); lfoG.connect(lp.frequency);
        const pg = this._swell(ctx, t, end, level, attack, 3);
        lp.connect(pg); pg.connect(out);
        this._send(ctx, pg, wet);
        lfo.start(t); lfo.stop(end);
        notes.forEach((freq, i) => {
            const pan = ctx.createStereoPanner();
            pan.pan.value = (i / (notes.length - 1)) * 1.1 - 0.55;
            pan.connect(lp);
            [-detune, detune].forEach(cents => {
                const o = ctx.createOscillator();
                o.type = wave;
                o.frequency.value = freq;
                o.detune.value = cents;
                o.connect(pan);
                o.start(t); o.stop(end);
            });
        });
    }

    // Single struck note — FM carrier under a fast attack, mostly heard through the reverb
    static _pluck(ctx, t, freq, out, { level, decay, ratio, index, attack, wet }) {
        const carrier = ComboSounds._fm(ctx, freq, ratio, index, t, decay, 'sine', false);
        const g = ComboSounds._env(ctx, t, level, attack, decay);
        carrier.connect(g); g.connect(out);
        this._send(ctx, g, wet);
        carrier.start(t); carrier.stop(t + decay + 0.1);
    }

    // Aether Drift — slow low-passed saw pad, a soft root note and the occasional pentatonic bell
    static _buildDrift(ctx, t, track, out) {
        const chord = this._chord(track);
        const end = t + track.bar + 3; // overlaps the next chord for a crossfade

        this._pad(ctx, t, end, chord.pad, out,
            { wave: 'sawtooth', cutoff: 700, sweep: 220, detune: 7, level: 0.028, attack: 3, wet: 0.35 });

        // Root — soft sine with an octave layer so it's felt without booming
        [[1, 0.05], [2, 0.015]].forEach(([mult, lvl]) => {
            const o = ctx.createOscillator();
            o.frequency.value = chord.root * mult;
            const g = this._swell(ctx, t, end, lvl, 2.5, 3);
            o.connect(g); g.connect(out);
            o.start(t); o.stop(end);
        });

        // Bells — 0–2 sparse pentatonic notes per bar, landing anywhere in the bar
        const count = Math.random() < 0.25 ? 0 : (Math.random() < 0.6 ? 1 : 2);
        for (let i = 0; i < count; i++) {
            const tb = t + 1 + Math.random() * (track.bar - 2);
            const freq = track.notes[Math.floor(Math.random() * track.notes.length)];
            this._pluck(ctx, tb, freq, out,
                { level: 0.02, decay: 2.6, ratio: 2, index: 0.25, attack: 0.01, wet: 0.8 });
        }
    }

    // Undertow — darker triangle pad over a pulsing root heartbeat, with a glassy motif on the beat
    static _buildUndertow(ctx, t, track, out) {
        const chord = this._chord(track);
        const beat = track.bar / 8;
        const end = t + track.bar + 2.5;

        this._pad(ctx, t, end, chord.pad, out,
            { wave: 'triangle', cutoff: 430, sweep: 140, detune: 11, level: 0.042, attack: 2.2, wet: 0.45 });

        // Sustained root, kept low — the pulse below carries the weight
        const sub = ctx.createOscillator();
        sub.frequency.value = chord.root;
        const subG = this._swell(ctx, t, end, 0.022, 2, 2.5);
        sub.connect(subG); subG.connect(out);
        sub.start(t); sub.stop(end);

        // Heartbeat — a root octave swell on every other beat, accented on 1 and 5
        for (let i = 0; i < 8; i += 2) {
            const tb = t + i * beat;
            const o = ctx.createOscillator();
            o.frequency.value = chord.root * 2;
            const g = ComboSounds._env(ctx, tb, i % 4 ? 0.026 : 0.046, 0.06, beat * 1.6);
            o.connect(g); g.connect(out);
            this._send(ctx, g, 0.25);
            o.start(tb); o.stop(tb + beat * 1.7);
        }

        // Motif — 1–3 plucks quantised to the beat, so it reads as rhythm rather than drift
        const beats = [1, 2, 3, 4, 5, 6, 7];
        const count = 1 + Math.floor(Math.random() * 3);
        for (let i = 0; i < count; i++) {
            const b = beats.splice(Math.floor(Math.random() * beats.length), 1)[0];
            const freq = track.notes[Math.floor(Math.random() * track.notes.length)];
            this._pluck(ctx, t + b * beat, freq, out,
                { level: 0.024, decay: 1.6, ratio: 3, index: 0.4, attack: 0.006, wet: 0.9 });
        }
    }
}

window.ComboMusic = ComboMusic;

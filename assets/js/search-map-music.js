/**
 * search-map-music.js — quiet music for the Search map (pages/Search-Map.html).
 *
 * On unless someone turns it off with the speaker on the map (#sm-music); the choice is remembered (localStorage
 * 'searchMapMusic'). Most browsers only allow sound after a click, tap or key press, so that's when it starts, and the
 * speaker shows whether there's music now. Everything is synthesized here, so nothing is downloaded.
 *
 * The big map has a slow theme of its own. Opening an archetype fades that out under the dive and brings in the sound of
 * its main Attribute (SOUNDS): a scale, chords, a tempo and what plays over them. Its name picks the key, one of two
 * progressions and a short tune, so an archetype always sounds the same and rarely like its neighbours. While a chain
 * plays, every step rings, one step higher each time, with a note per card found (up to four), taken from the chord
 * that's sounding.
 *
 * search-map.js tells what happens with events on document:
 *   search-map:place { name, attribute }   an archetype was opened, or the big map (no name)
 *   search-map:step  { step, steps, cards } a chain got to this step and found this many cards
 * This file comes before search-map.js in the page, so it hears the first one.
 *
 * Signal flow: notes → the place's own gains (a new place fades the old one out) → master → high-pass → limiter
 *              with sends to a hall and an echo, which come back into the master
 */
(function () {
    'use strict';

    const button = document.getElementById('sm-music');
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!button) return;
    if (!Context) {
        button.remove();
        return;
    }

    const PREF = 'searchMapMusic';
    const TICK_MS = 80, AHEAD_S = 0.35; // how often notes are planned, and how far ahead
    const MASTER = 0.2;
    const RATE = 32000;                 // nothing here sounds above 16 kHz, and this takes half the work of 48000

    const SCALES = {
        major: [0, 2, 4, 5, 7, 9, 11], lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10],
        dorian: [0, 2, 3, 5, 7, 9, 10], minor: [0, 2, 3, 5, 7, 8, 10], phrygian: [0, 1, 3, 5, 7, 8, 10]
    };
    const SEVENTH = [0, 2, 4, 6], NINTH = [0, 2, 4, 8]; // which steps of the scale make a chord, counted from its root

    // Struck tones: the modulator's pitch against the note's, how bright they start, seconds they ring, level
    const STRUCK = {
        glass: { ratio: 3.5, bright: 1.1, ring: 2.8, level: 1 },
        crystal: { ratio: 7, bright: 0.5, ring: 3.4, level: 0.9 },
        harp: { ratio: 2, bright: 1.3, ring: 1.7, level: 1.15 },
        wood: { ratio: 4, bright: 0.9, ring: 0.8, level: 1.5 },
        toll: { ratio: 1.41, bright: 1.5, ring: 4.5, level: 0.9 }
    };

    /* A place's sound. beat: seconds; a chord lasts eight beats. chords: two progressions, as steps of the scale.
       cut: how bright the pad gets, in Hz. over: what plays over the chords (OVER), on which struck tone and between
       which notes. All of them come out near -26 LUFS, so nobody has to reach for the volume; keep it that way. */
    const SOUNDS = {
        map: { scale: 'lydian', beat: 1.3, chords: [[0, 4, 1, 5], [0, 4, 1, 5]], stack: NINTH, cut: 1100, over: 'twinkle', often: 0.2, tone: 'glass', from: 74, to: 98 },
        LIGHT: { scale: 'major', beat: 0.95, chords: [[0, 3, 5, 4], [3, 0, 4, 5]], stack: NINTH, cut: 1700, over: 'rays', tone: 'glass', from: 67, to: 93 },
        DARK: { scale: 'minor', beat: 1.2, chords: [[0, 5, 2, 6], [0, 3, 5, 6]], stack: SEVENTH, cut: 700, over: 'twinkle', often: 0.13, tone: 'toll', from: 62, to: 86 },
        EARTH: { scale: 'dorian', beat: 0.9, chords: [[0, 3, 0, 6], [0, 6, 3, 0]], stack: SEVENTH, cut: 950, over: 'steps', tone: 'wood', from: 57, to: 81 },
        WATER: { scale: 'major', beat: 0.9, chords: [[3, 0, 5, 4], [5, 3, 0, 4]], stack: SEVENTH, cut: 1000, over: 'waves', tone: 'harp', from: 60, to: 86 },
        FIRE: { scale: 'phrygian', beat: 0.75, chords: [[0, 1, 0, 6], [0, 5, 1, 0]], stack: SEVENTH, cut: 1250, over: 'embers', often: 0.16, tone: 'harp', from: 69, to: 93 },
        WIND: { scale: 'mixolydian', beat: 0.85, chords: [[0, 6, 3, 0], [3, 0, 6, 4]], stack: NINTH, cut: 1500, over: 'gusts', tone: 'crystal', from: 69, to: 96 },
        DIVINE: { scale: 'lydian', beat: 1.25, chords: [[0, 1, 0, 4], [0, 1, 0, 4]], stack: NINTH, cut: 2000, over: 'twinkle', often: 0.25, tone: 'crystal', from: 74, to: 98 }
    };
    const MAP_KEY = 50, KEYS = [48, 50, 51, 53, 55];
    const MAP_TUNE = [[4, 2], [7, 1], [6, 1], [4, 3]];
    const RHYTHMS = [[1, 1, 2, 3], [2, 1, 1, 3], [1.5, 0.5, 2, 3], [1, 1, 1, 1, 3]]; // seven beats each

    const pitch = midi => 440 * 2 ** ((midi - 69) / 12);
    const between = (a, b) => a + Math.random() * (b - a);

    /** A number that belongs to a name (FNV-1a). */
    function numberOf(name) {
        let h = 2166136261;
        for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
        return h;
    }

    /** The tune of a name: [step of the scale, beats], walking up and down from a note of the first chord. */
    function tuneOf(number) {
        let step = [0, 2, 4][(number >>> 3) % 3];
        return RHYTHMS[number % 4].map((beats, i) => {
            if (i) {
                const move = [-2, -1, 1, 2, 3][(number >>> (5 + i * 5)) % 5];
                step += step + move > 7 || step + move < -2 ? -move : move;
            }
            return [step, beats];
        });
    }

    /** Everything a place plays by. */
    function soundOf({ name, attribute }) {
        if (!name) return { ...SOUNDS.map, name: '', key: MAP_KEY, chords: SOUNDS.map.chords[0], tune: MAP_TUNE };
        const number = numberOf(name), sound = SOUNDS[attribute] || SOUNDS.LIGHT;
        return { ...sound, name, key: KEYS[(number >>> 8) % KEYS.length], chords: sound.chords[(number >>> 16) % 2], tune: tuneOf(number) };
    }

    // ---------- The instruments ----------

    function makeEngine(ctx) {
        const gain = value => {
            const g = ctx.createGain();
            g.gain.value = value;
            return g;
        };
        const filter = (type, hz, q) => {
            const f = ctx.createBiquadFilter();
            f.type = type;
            f.frequency.value = hz;
            f.Q.value = q;
            return f;
        };

        const master = gain(0), low = filter('highpass', 30, 0.7), limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 4;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.25;
        master.connect(low).connect(limiter).connect(ctx.destination);

        const hall = ctx.createConvolver();
        hall.buffer = hallSound(4.5);
        hall.connect(master);
        // The echo goes from one side to the other and gets duller each time
        const echo = gain(1), left = ctx.createDelay(1), right = ctx.createDelay(1), dull = filter('lowpass', 2600, 0.5), again = gain(0.42), sides = ctx.createChannelMerger(2);
        left.delayTime.value = right.delayTime.value = 0.43;
        echo.connect(left).connect(dull).connect(right).connect(again).connect(left);
        left.connect(sides, 0, 0);
        right.connect(sides, 0, 1);
        sides.connect(master);
        sides.connect(hall);

        const wave = parts => ctx.createPeriodicWave(new Float32Array(parts.length + 1), new Float32Array([0, ...parts]));
        const warm = wave(Array.from({ length: 14 }, (_, i) => (i + 1) ** -1.35));
        const breath = wave([1, 0.2, 0.07, 0.02]);
        const deep = wave([1, 0.42, 0.2, 0.1, 0.05]); // its overtones are what a phone or laptop plays of the bass

        const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const hiss = noise.getChannelData(0);
        for (let i = 0; i < hiss.length; i++) hiss[i] = Math.random() * 2 - 1;

        function hallSound(seconds) {
            const rate = ctx.sampleRate, size = Math.ceil(rate * seconds), quiet = Math.floor(rate * 0.025);
            const sound = ctx.createBuffer(2, size, rate);
            for (let side = 0; side < 2; side++) {
                const d = sound.getChannelData(side);
                let last = 0;
                for (let i = quiet; i < size; i++) {
                    const x = (i - quiet) / (size - quiet);
                    const keep = Math.exp(-2 * Math.PI * (6500 - 5700 * x) / rate); // darker as it dies away
                    last = (1 - keep) * (Math.random() * 2 - 1) + keep * last;
                    d[i] = last * Math.exp(-6 * x);
                }
            }
            return sound;
        }

        /** Sends a note to the place's gains: straight on, to the hall and to the echo. */
        function send(node, to, wet, back, side) {
            if (side) {
                const pan = ctx.createStereoPanner();
                pan.pan.value = side;
                node = node.connect(pan);
            }
            node.connect(to.dry);
            if (wet) node.connect(gain(wet)).connect(to.wet);
            if (back) node.connect(gain(back)).connect(to.echo);
        }
        /** A level that rises, stays and falls away. */
        function shape(t, peak, rise, stay, fall) {
            const g = gain(0);
            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(peak, t + rise);
            g.gain.setValueAtTime(peak, t + stay);
            g.gain.linearRampToValueAtTime(0, t + stay + fall);
            return g;
        }
        function tone(t, end, hz, form, detune = 0) {
            const o = ctx.createOscillator();
            if (form) o.setPeriodicWave(form);
            o.frequency.value = hz;
            o.detune.value = detune;
            o.start(t);
            o.stop(end);
            return o;
        }

        /** One voice of the held chord. It opens up slowly and closes again. */
        function pad(p, midi, t, len, side) {
            const rise = len * 0.24, fall = len * 0.34, end = t + len + fall;
            const f = filter('lowpass', p.cut * 0.45, 0.4), g = shape(t, 0.05, rise, len, fall);
            f.frequency.setValueAtTime(p.cut * 0.45, t);
            f.frequency.linearRampToValueAtTime(p.cut * between(0.85, 1.15), t + len * 0.55);
            f.frequency.linearRampToValueAtTime(p.cut * 0.5, end);
            [-1, 1].forEach(way => tone(t, end + 0.05, pitch(midi), warm, way * between(5, 9)).connect(f));
            send(f.connect(g), p, 0.5, 0, side);
        }
        function bass(p, midi, t, len) {
            send(tone(t, t + len * 1.3 + 0.05, pitch(midi), deep).connect(shape(t, 0.085, len * 0.12, len * 0.9, len * 0.4)), p, 0.12, 0, 0);
        }
        function struck(p, name, midi, t, force, side = 0) {
            const { ratio, bright, ring, level: loud } = STRUCK[name], hz = pitch(midi);
            const end = t + ring + 0.1, g = gain(0), depth = gain(0);
            // High notes ring shorter and softer, as on a real instrument
            const small = Math.min(1, (900 / hz) ** 0.35);
            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(0.3 * force * loud * small, t + 0.006);
            g.gain.exponentialRampToValueAtTime(0.00002, t + ring * small);
            depth.gain.setValueAtTime(hz * bright * (0.4 + 0.6 * force), t);
            depth.gain.exponentialRampToValueAtTime(hz * 0.02, t + ring * 0.35);
            const o = tone(t, end, hz);
            tone(t, end, hz * ratio).connect(depth).connect(o.frequency);
            send(o.connect(g), p, 0.55, 0.4, side);
        }
        /** The tune's voice, something like a flute. */
        function sing(p, midi, t, len) {
            const end = t + len + 0.9, o = tone(t, end, pitch(midi), breath), sway = gain(0), g = shape(t, 0.13, Math.min(0.22, len * 0.4), len, 0.8);
            sway.gain.setValueAtTime(0, t + 0.3);
            sway.gain.linearRampToValueAtTime(9, t + 1.4);
            tone(t, end, 4.6).connect(sway).connect(o.detune);
            send(o.connect(g), p, 0.6, 0.3, 0);
        }
        function beat(p, t, force) {
            const o = tone(t, t + 0.6, 58, deep), g = gain(0);
            o.frequency.setValueAtTime(105, t);
            o.frequency.exponentialRampToValueAtTime(58, t + 0.07);
            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(0.3 * force, t + 0.008);
            g.gain.exponentialRampToValueAtTime(0.0002, t + 0.5);
            send(o.connect(g), p, 0.2, 0, 0);
        }
        /** Air going past the camera: upwards into an archetype, downwards on the way out. */
        function whoosh(p, t, into) {
            const s = ctx.createBufferSource(), f = filter('bandpass', 300, 1.1), g = gain(0);
            s.buffer = noise;
            s.loop = true;
            f.frequency.setValueAtTime(into ? 260 : 1500, t);
            f.frequency.exponentialRampToValueAtTime(into ? 1700 : 240, t + 1.9);
            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(0.05, t + (into ? 1.3 : 0.5));
            g.gain.linearRampToValueAtTime(0, t + 2.2);
            s.start(t);
            s.stop(t + 2.3);
            send(s.connect(f).connect(g), p, 0.7, 0, 0);
        }

        // ---------- What they play ----------

        let place = null, next = 0, half = 0; // the next moment to plan, in half beats since the place was opened

        const noteAt = (p, step) => {
            const scale = SCALES[p.scale], n = scale.length;
            return p.key + scale[((step % n) + n) % n] + 12 * Math.floor(step / n);
        };
        const notesIn = (names, from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i).filter(m => names.has(m % 12));

        /** Four voices of the chord between C3 and D5, each as near as possible to where it was. */
        function voices(p) {
            const names = p.stack.map(s => noteAt(p, p.root + s) % 12);
            let best = null, least = Infinity;
            const choose = (i, chosen) => {
                if (i === names.length) {
                    const v = [...chosen].sort((a, b) => a - b);
                    let cost = p.voices ? v.reduce((sum, m, j) => sum + Math.abs(m - p.voices[j]), 0) : Math.abs(v[0] + v[3] - 122);
                    for (let j = 1; j < v.length; j++) {
                        if (v[j] - v[j - 1] < 3) cost += v[j] < 60 ? 12 : 4; // no two notes right next to each other, least of all low down
                    }
                    if (v[3] - v[0] < 10) cost += 6;
                    if (cost < least) {
                        least = cost;
                        best = v;
                    }
                    return;
                }
                notesIn(new Set([names[i]]), 48, 74).forEach(m => choose(i + 1, [...chosen, m]));
            };
            choose(0, []);
            return best;
        }

        const strike = (p, list, i, t, force) => struck(p, p.tone, list[Math.max(0, Math.min(list.length - 1, i))], t, force, between(-0.6, 0.6));
        const chance = (p, list, t) => { if (Math.random() < p.often) strike(p, list, Math.floor(Math.random() * list.length), t + between(0, 0.12), between(0.35, 0.8)); };
        // What plays over the chords, at half beat h (0 to 15) of a chord
        const OVER = {
            twinkle: chance,
            rays(p, list, t, h) {
                if (h < 14 && h !== 7) strike(p, list, [0, 2, 4, 3, 5, 4, 6, 0, 1, 3, 5, 4, 6, 7][h], t, h % 4 ? 0.4 : 0.6);
            },
            waves(p, list, t, h) {
                strike(p, list, [0, 1, 2, 3, 4, 5, 4, 3, 1, 2, 3, 4, 5, 6, 5, 3][h], t, 0.35 + 0.25 * Math.sin(Math.PI * (h % 8) / 7));
            },
            steps(p, list, t, h) {
                const at = [0, 3, 6, 8, 11, 14].indexOf(h);
                if (at >= 0) strike(p, list, [0, 2, 3, 1, 4, 2][at], t, h % 8 ? 0.5 : 0.75);
                if (h === 0 || h === 11) beat(p, t, h ? 0.45 : 0.7);
            },
            embers(p, list, t, h) {
                if (h % 8 === 0) beat(p, t, 0.9);
                if (h % 8 === 3) beat(p, t, 0.5);
                if (h % 2 === 0) struck(p, 'harp', p.bass + 12 + (h % 8 === 6 ? 7 : 0), t, h % 4 ? 0.4 : 0.6, h % 4 ? 0.25 : -0.25);
                chance(p, list, t);
            },
            gusts(p, list, t, h) {
                if ((h === 2 || h === 10) && Math.random() < 0.75) {
                    const from = Math.floor(between(0, 4)), down = Math.random() < 0.35;
                    for (let i = 0; i < 6; i++) strike(p, list, from + (down ? 5 - i : i), t + i * 0.12, 0.3 + 0.07 * i);
                }
            }
        };

        function plan(p, t) {
            const h = half % 16, number = Math.floor(half / 16), len = p.beat * 8;
            if (h === 0) {
                p.root = p.chords[number % 4];
                p.names = new Set(p.stack.map(s => noteAt(p, p.root + s) % 12));
                p.voices = voices(p);
                p.bass = noteAt(p, p.root);
                while (p.bass > 44) p.bass -= 12;
                p.voices.forEach((m, i) => pad(p, m, t, len, i / 3 - 0.5));
                bass(p, p.bass, t, len);
                // The tune comes back over another chord each time
                if (p.name ? number % 3 === 0 : number % 3 === 1) {
                    let at = t + (number ? p.beat : Math.max(p.beat, 1.8)); // the first time once the camera is nearly there
                    p.tune.forEach(([step, beats]) => {
                        let m = noteAt(p, step + 7);
                        // A long note right next to one of the chord's moves onto it
                        if (beats >= 1.5 && !p.names.has(m % 12)) m += [-1, 1, -2, 2].find(d => p.names.has((m + d) % 12)) || 0;
                        sing(p, m, at, beats * p.beat * 0.92);
                        at += beats * p.beat;
                    });
                }
            }
            if (number || h > 3) OVER[p.over](p, notesIn(p.names, p.from, p.to), t, h);
        }

        return {
            /** Moves the music to a place, at time t. */
            go(to, t) {
                const sound = soundOf(to), before = place;
                if (before) {
                    before.outs.forEach(g => {
                        g.gain.setValueAtTime(g.gain.value, t);
                        g.gain.setTargetAtTime(0, t, 0.6);
                    });
                    setTimeout(() => before.outs.forEach(g => g.disconnect()), 9000);
                }
                const dry = gain(1), wet = gain(1), back = gain(1);
                dry.connect(master);
                wet.connect(hall);
                back.connect(echo);
                place = { ...sound, dry, wet, echo: back, outs: [dry, wet, back], voices: null };
                next = t;
                half = 0;
                if (before) whoosh(place, t, !!sound.name);
            },
            /** Plans what sounds before time `until`. After a stall it goes on from now. */
            run(now, until) {
                if (next < now) next = now + 0.03;
                for (; next < until; next += place.beat / 2, half++) plan(place, next);
            },
            /** A step of a chain: a note for each card, higher with every step, and a deep one under the last. */
            ring({ step, steps, cards }, t) {
                if (!place || !place.names) return;
                const list = notesIn(place.names, 62, 101), notes = Math.min(4, cards), from = Math.min(1 + step * 2, list.length - notes);
                for (let i = 0; i < notes; i++) struck(place, 'glass', list[from + i], t + i * 0.075, 0.95 - i * 0.1, (i % 2 ? 0.35 : -0.35) * Math.min(1, i + step));
                if (step && step === steps) struck(place, 'toll', place.bass + 24, t + 0.1, 0.8);
            },
            /** Turns it all up or down, over about three times `slow` seconds. */
            fade(up, t, slow) {
                master.gain.cancelScheduledValues(t);
                master.gain.setValueAtTime(master.gain.value, t);
                master.gain.setTargetAtTime(up ? MASTER : 0, t, slow);
            }
        };
    }

    // ---------- On the page ----------

    let on = true;              // until the visitor turns it off
    try { on = localStorage.getItem(PREF) !== 'off'; } catch (_) { /* not remembered */ }
    let here = {};              // the place on the map
    let ctx = null, engine = null, playing = false, timer = 0, sleep = 0;

    function show() {
        button.setAttribute('aria-pressed', String(playing));
        button.title = playing ? 'Turn the music off' : 'Play music';
    }

    /** Starts the music if it's on and the browser allows it: most only do after a click or key press. */
    function play() {
        if (!on || playing || document.hidden) return;
        if (!ctx) {
            ctx = new Context({ latencyHint: 'balanced', sampleRate: RATE });
            engine = makeEngine(ctx);
        }
        clearTimeout(sleep);
        ctx.resume().then(() => {
            if (!on || playing || document.hidden || ctx.state !== 'running') return;
            playing = true;
            show();
            const now = ctx.currentTime;
            engine.go(here, now + 0.1);
            engine.fade(true, now, 0.25);
            engine.run(now, now + AHEAD_S);
            engine.ring({ step: 0, steps: 0, cards: 4 }, now + 0.12); // the chords take a while to rise, this answers at once
            clearInterval(timer);
            timer = setInterval(() => engine.run(ctx.currentTime, ctx.currentTime + AHEAD_S), TICK_MS);
        }, () => { /* tried again at the next click */ });
    }

    function rest() {
        if (!playing) return;
        playing = false;
        show();
        engine.fade(false, ctx.currentTime, 0.25);
        sleep = setTimeout(() => {
            clearInterval(timer);
            ctx.suspend();
        }, 1500);
    }

    // The music can start by itself while the button is being pressed, so what it showed at first counts
    let shown = null;
    button.addEventListener('pointerdown', () => { shown = playing; });
    button.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') shown = playing; });
    button.addEventListener('click', () => {
        on = !(shown === null ? playing : shown); // also when it's on but still waiting for a click: this is the click
        shown = null;
        try { localStorage.setItem(PREF, on ? 'on' : 'off'); } catch (_) { /* not remembered */ }
        if (on) play();
        else rest();
    });
    // It starts by itself, or else with the first click, tap or key anywhere, but not with one on a link that leaves
    ['pointerup', 'click', 'keydown'].forEach(type => window.addEventListener(type, e => {
        const link = e.target.closest && e.target.closest('a[href]');
        if (on && !playing && !button.contains(e.target) && !(link && !link.getAttribute('href').startsWith('#'))) play();
    }, true));

    document.addEventListener('search-map:place', e => {
        const name = e.detail.name || '';
        if (name === (here.name || '')) return;
        here = e.detail;
        if (playing) engine.go(here, ctx.currentTime + 0.05);
    });
    document.addEventListener('search-map:step', e => { if (playing) engine.ring(e.detail, ctx.currentTime + 0.02); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) rest(); else play(); });

    // Leaving through a link: it fades while the next page loads. Still here a moment later (a download): back up.
    document.addEventListener('click', e => {
        const link = playing && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.target.closest('a[href]');
        if (!link || link.getAttribute('href').startsWith('#') || (link.target && link.target !== '_self')) return;
        engine.fade(false, ctx.currentTime, 0.12);
        setTimeout(() => { if (playing) engine.fade(true, ctx.currentTime, 0.7); }, 4000);
    });

    show();
    (window.requestIdleCallback || setTimeout)(play, { timeout: 2000 }); // making the sounds takes a moment: the map goes first
})();

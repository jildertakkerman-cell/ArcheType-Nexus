/**
 * search-map-gl.js — draws the Search map's stars, lines and cards on the graphics chip (WebGL 2).
 *
 * window.SearchMapGL(canvas, faceW, faceH) returns a pen, or null when the browser has no fast WebGL 2; search-map.js
 * then draws with its own pen on an ordinary canvas. Both pens take the same calls, in pixels of the page:
 *   start(W, H, ratio)                          a new, empty picture
 *   dot(x, y, size, alpha)                      a grain of the dust
 *   glow(ink, x, y, r, alpha), ring(...)        a star or spark, and the ring around a new star
 *   line(style, ink, alpha, a, c, b, grown)     from a to b, bent towards c (null: straight), the first part of it
 *   card(card, x, y, w, h, alpha, bright, edge)   edge: the width of its white outline, or 0
 *                                               card: { id, face: its picture or null, plain: { id, face } }
 *   keep(id, face)                              sends a picture ahead; false when this frame has sent enough
 *   frame(x, y, w, h, by, alpha)                an outline that much bigger than a card
 *   flush(), end()
 *
 * Things of one sort that follow each other go to the chip together, so a picture takes some ten calls instead of
 * thousands. The cards' pictures are layers of one texture; a card that wasn't drawn for longest gives up its layer.
 * Until its picture is there a card is plain, in the colour of its kind, and then the picture fades in.
 */
(function () {
    'use strict';

    const PIECES = 16;          // straight pieces in a curve
    const UPLOADS = 4;          // card pictures sent to the chip per frame, so none takes long
    const FADE_MS = 280;        // a picture that's new on the chip fades in
    const SPARE = 24;           // layers more than asked for
    const PRETENDERS = /swiftshader|llvmpipe|softpipe|software|basic render/i;

    const HEAD = `#version 300 es
        precision highp float;
        uniform vec2 size;
        uniform float ratio;
        vec4 place(vec2 p) { return vec4(p.x / size.x * 2. - 1., 1. - p.y / size.y * 2., 0., 1.); }
        vec2 corner() { return vec2(gl_VertexID & 1, gl_VertexID >> 1); }`;
    const FOOT = `#version 300 es
        precision highp float;
        uniform float ratio;
        out vec4 color;`;

    const SPRITE = [`${HEAD}
        layout(location = 0) in vec4 spot;  // x, y, radius, sort
        layout(location = 1) in vec4 ink;
        out vec2 at;                        // from the middle, in pixels of the page
        flat out vec4 vInk;
        flat out vec2 kind;
        void main() {
            float reach = spot.z + 1.5;
            at = (corner() * 2. - 1.) * reach;
            vInk = ink;
            kind = spot.zw;
            gl_Position = place(spot.xy + at);
        }`, `${FOOT}
        in vec2 at;
        flat in vec4 vInk;
        flat in vec2 kind;
        void main() {
            float r = kind.x, a;
            vec3 c = vInk.rgb;
            if (kind.y < .5) {
                vec2 q = clamp((r - abs(at)) * ratio + .5, 0., 1.);
                a = q.x * q.y;
            } else if (kind.y < 1.5) {
                float t = length(at) / r;
                c = mix(vec3(1.), c, clamp(t / .16, 0., 1.));
                a = t < .4 ? mix(1., .333, clamp((t - .16) / .24, 0., 1.)) : .333 * clamp((1. - t) / .6, 0., 1.);
            } else a = clamp((.75 - abs(length(at) - r)) * ratio + .5, 0., 1.);
            color = vec4(c, 1.) * a * vInk.a;
        }`];

    const LINE = [`${HEAD}
        layout(location = 0) in vec4 from;  // a, c
        layout(location = 1) in vec4 to;    // b, width, how much of it
        layout(location = 2) in vec4 ink;
        layout(location = 3) in float dash;
        out vec2 at;                        // along it in pixels of the page, across it in those of the screen
        flat out vec4 vInk;
        flat out vec2 shape;
        void main() {
            vec2 a = from.xy, c = from.zw, b = to.xy;
            float t = float(gl_VertexID >> 1) / ${PIECES}. * to.w, u = 1. - t;
            vec2 way = 2. * u * (c - a) + 2. * t * (b - c);
            if (dot(way, way) < 1e-6) way = b - a;
            way = normalize(way + vec2(1e-6, 0.));
            float reach = (to.z + 1. / ratio) * .5, side = float(gl_VertexID & 1) * 2. - 1.;
            float span = (2. * distance(a, b) + distance(a, c) + distance(c, b)) / 3.;
            at = vec2(t * span, side * reach * ratio);
            vInk = ink;
            shape = vec2(to.z * ratio, dash);
            gl_Position = place(u * u * a + 2. * u * t * c + t * t * b + vec2(-way.y, way.x) * side * reach);
        }`, `${FOOT}
        in vec2 at;
        flat in vec4 vInk;
        flat in vec2 shape;
        void main() {
            float a = clamp(shape.x * .5 + .5 - abs(at.y), 0., 1.) * min(1., shape.x);
            if (shape.y > 0.) a *= clamp((abs(mod(at.x - shape.y * .5, shape.y * 2.) - shape.y) - shape.y * .5) * ratio + .5, 0., 1.);
            color = vec4(vInk.rgb, 1.) * vInk.a * a;
        }`];

    const CARD = [`${HEAD}
        layout(location = 0) in vec4 box;   // x, y, width, height
        layout(location = 1) in vec4 look;  // radius, layer of its picture (-1: none), brightness, width of the outline
        layout(location = 2) in vec4 alpha; // of the card, of its outline, layer of the plain card, how much of the picture shows
        out vec2 at;
        flat out vec2 half_;
        flat out vec4 vLook;
        flat out vec4 vAlpha;
        void main() {
            half_ = box.zw * .5;
            at = (corner() * 2. - 1.) * (half_ + look.w * .5 + 1.);
            vLook = look;
            vAlpha = alpha;
            gl_Position = place(box.xy + half_ + at);
        }`, `${FOOT}
        precision highp sampler2DArray;
        uniform sampler2DArray faces;
        in vec2 at;
        flat in vec2 half_;
        flat in vec4 vLook;
        flat in vec4 vAlpha;
        void main() {
            vec2 q = abs(at) - half_ + vLook.x;
            float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - vLook.x;
            vec2 spot = clamp(at / half_ * .5 + .5, 0., 1.);
            vec4 face = mix(texture(faces, vec3(spot, max(vAlpha.z, 0.))), texture(faces, vec3(spot, max(vLook.y, 0.))), vAlpha.w);
            vec3 dark = vec3(.039, .063, .125);
            vec3 c = mix(dark, face.rgb + dark * (1. - face.a), vLook.z);
            color = vec4(c, 1.) * clamp(.5 - d * ratio, 0., 1.) * vAlpha.x;
            float edge = clamp((vLook.w * .5 - abs(d)) * ratio + .5, 0., 1.) * vAlpha.y;
            if (vLook.w > 0.) color = color * (1. - edge) + edge;
        }`];

    window.SearchMapGL = function (canvas, faceW, faceH) {
        const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
        if (!gl) return null;
        // Without graphics acceleration some browsers still offer WebGL and let the processor play the chip: slower than the ordinary canvas
        const info = gl.getExtension('WEBGL_debug_renderer_info'), chip = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
        if (PRETENDERS.test(chip)) {
            const lose = gl.getExtension('WEBGL_lose_context');
            if (lose) lose.loseContext();
            return null;
        }

        function program([vertex, fragment]) {
            const p = gl.createProgram();
            [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].forEach(([type, text]) => {
                const s = gl.createShader(type);
                gl.shaderSource(s, text);
                gl.compileShader(s);
                gl.attachShader(p, s);
            });
            gl.linkProgram(p);
            if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'WebGL');
            return p;
        }
        /** One sort of thing: its program, and the numbers of those waiting to be drawn. parts: how many numbers each input takes. */
        function sort(texts, parts, corners) {
            const p = program(texts), vao = gl.createVertexArray(), buffer = gl.createBuffer(), each = parts.reduce((a, b) => a + b);
            gl.bindVertexArray(vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            let from = 0;
            parts.forEach((n, i) => {
                gl.enableVertexAttribArray(i);
                gl.vertexAttribPointer(i, n, gl.FLOAT, false, each * 4, from * 4);
                gl.vertexAttribDivisor(i, 1);
                from += n;
            });
            return { p, vao, buffer, each, corners, size: gl.getUniformLocation(p, 'size'), ratio: gl.getUniformLocation(p, 'ratio'), data: new Float32Array(each * 256), used: 0 };
        }
        let sprites, lines, cards;
        try {
            sprites = sort(SPRITE, [4, 4], 4);
            lines = sort(LINE, [4, 4, 4, 1], (PIECES + 1) * 2);
            cards = sort(CARD, [4, 4, 4], 4);
        } catch (err) {
            console.warn('Search map: drawn without the graphics chip.', err);
            return null;
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

        let W = 1, H = 1, ratio = 1, current = null, frame = 0, uploads = 0, calls = 0, now = 0, fading = false, cold = true;

        /** Room for one more of this sort; what waited of another sort is drawn first, as it lies below. */
        function more(sort) {
            if (current !== sort) {
                flush();
                current = sort;
            }
            const at = sort.used;
            sort.used += sort.each;
            if (sort.used > sort.data.length) {
                const bigger = new Float32Array(sort.data.length * 2);
                bigger.set(sort.data);
                sort.data = bigger;
            }
            return at;
        }
        function flush() {
            if (!current || !current.used) return;
            const { p, vao, buffer, each, corners, size, ratio: ratioAt, data, used } = current;
            gl.useProgram(p);
            gl.uniform2f(size, W, H);
            gl.uniform1f(ratioAt, ratio);
            gl.bindVertexArray(vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, used), gl.STREAM_DRAW);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, corners, used / each);
            current.used = 0;
            calls++;
        }

        const inks = new Map();
        let lastInk = '', lastRgb = null; // most of the time it's the one before
        function rgb(ink) {
            if (ink === lastInk) return lastRgb;
            if (!inks.has(ink)) inks.set(ink, [1, 3, 5].map(i => parseInt(ink.slice(i, i + 2), 16) / 255));
            lastInk = ink;
            return lastRgb = inks.get(ink);
        }
        function sprite(ink, x, y, r, kind, alpha) {
            const i = more(sprites), d = sprites.data, c = rgb(ink);
            d[i] = x; d[i + 1] = y; d[i + 2] = r; d[i + 3] = kind;
            d[i + 4] = c[0]; d[i + 5] = c[1]; d[i + 6] = c[2]; d[i + 7] = alpha;
        }

        // ---------- The cards' pictures ----------

        const most = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
        let texture = null, layers = [];    // per layer { id, face, used: the last frame it was drawn in, since: when it came }
        const layerOf = new Map();
        /** Makes room for this many cards; what was there has to be sent again when it grows. */
        function room(cardsNeeded) {
            const n = Math.min(most, cardsNeeded + SPARE);
            if (n <= layers.length) return;
            if (texture) gl.deleteTexture(texture);
            texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
            gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 3, gl.RGBA8, faceW, faceH, n);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); // that's for pictures only
            [0, 1, 2].forEach(level => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))); // the chip empties it now, not at the first picture
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            layers = Array.from({ length: n }, () => ({ id: null, face: null, used: -1, since: 0 }));
            layerOf.clear();
        }
        /** The layer with this picture, or -1 when it isn't there yet. atOnce: it can't wait for its turn. */
        function layer(id, face, atOnce) {
            let i = layerOf.has(id) ? layerOf.get(id) : -1;
            if ((i < 0 || layers[i].face !== face) && (atOnce || uploads < UPLOADS)) {
                if (i < 0) {
                    i = layers.reduce((best, l, k) => (l.used < layers[best].used ? k : best), 0);
                    if (layers[i].used === frame) return -1; // all in use
                    if (current === cards) flush();          // the ones waiting may still need it
                    layerOf.delete(layers[i].id);
                    layerOf.set(id, i);
                    layers[i].id = id;
                }
                layers[i].face = face;
                layers[i].since = now;
                [face.full, face.half, face.quarter].forEach((c, level) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, i, c.width, c.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, c));
                if (!atOnce) uploads++;
            }
            if (i >= 0) layers[i].used = frame;
            return i;
        }
        function rect(x, y, w, h, radius, at, bright, edge, alpha, edgeAlpha, under, shown) {
            const i = more(cards), d = cards.data;
            d[i] = x; d[i + 1] = y; d[i + 2] = w; d[i + 3] = h;
            d[i + 4] = radius; d[i + 5] = at; d[i + 6] = bright; d[i + 7] = edge;
            d[i + 8] = alpha; d[i + 9] = edgeAlpha; d[i + 10] = under; d[i + 11] = shown;
        }

        return {
            chip,
            room,
            start(w, h, by) {
                W = w;
                H = h;
                ratio = by;
                frame++;
                now = performance.now();
                uploads = calls = 0;
                fading = false;
                gl.viewport(0, 0, canvas.width, canvas.height);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            },
            dot(x, y, size, alpha) { sprite('#c9d4ff', x + size / 2, y + size / 2, size / 2, 0, alpha); },
            glow(ink, x, y, r, alpha) { sprite(ink, x, y, r, 1, alpha); },
            ring(ink, x, y, r, alpha) { sprite(ink, x, y, r, 2, alpha); },
            line({ width, dashed }, ink, alpha, a, c, b, grown = 1) {
                const i = more(lines), d = lines.data, k = rgb(ink);
                d[i] = a.x; d[i + 1] = a.y; d[i + 2] = c ? c.x : (a.x + b.x) / 2; d[i + 3] = c ? c.y : (a.y + b.y) / 2;
                d[i + 4] = b.x; d[i + 5] = b.y; d[i + 6] = width; d[i + 7] = grown;
                d[i + 8] = k[0]; d[i + 9] = k[1]; d[i + 10] = k[2]; d[i + 11] = alpha;
                d[i + 12] = dashed ? 6 : 0;
            },
            keep(id, face) {
                if (uploads >= UPLOADS) return false;
                if (!texture) room(1);
                layer(id, face);
                return true;
            },
            card({ id, face, plain }, x, y, w, h, alpha, bright, edge) {
                if (!texture) room(1);
                const at = face ? layer(id, face) : -1, shown = at < 0 ? 0 : Math.min(1, (now - layers[at].since) / FADE_MS);
                if (at >= 0 && shown < 1) fading = true;
                const under = shown < 1 ? layer(plain.id, plain.face, true) : at;
                rect(x, y, w, h, w * 0.03, at, under < 0 ? 0 : bright, edge, alpha, alpha, under, shown);
            },
            frame(x, y, w, h, by, alpha) { rect(x - by, y - by, w + 2 * by, h + 2 * by, w * 0.03 + by, -1, 0, 2, 0, alpha, -1, 0); },
            flush,
            /** True while pictures are still waiting to be sent, or fading in: draw once more. */
            end() {
                if (cold && texture) rect(-9, -9, 1, 1, 0, -1, 0, 0, 0, 0, -1, 0); // out of sight: the chip gets ready to draw cards before the first ones come
                if (texture) cold = false;
                flush();
                return uploads >= UPLOADS || fading;
            },
            calls: () => calls
        };
    };
})();

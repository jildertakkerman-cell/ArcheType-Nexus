/**
 * search-map-faces.js — makes the Search map's card pictures ready for drawing: smaller, and with their corners cut off.
 *
 * Unpacking and shrinking an image takes long enough to stop the camera, and an archetype has a hundred of them. So this
 * file runs twice: on the page, where it's window.SearchMapFaces, and once more as a worker, which does that work beside
 * the page's own. A browser that can't do it there does it on the page.
 *   cut(source, w, h)    { full, half, quarter }: the picture in three sizes
 *   load(urls, w, h)     a promise of the same for the image at the first of these addresses that has one
 */
(function () {
    'use strict';

    const isWorker = typeof document === 'undefined';

    /** A canvas the processor draws on. The graphics chip would have to give the picture back before it's sent to it again. */
    function sheet(w, h) {
        const c = isWorker ? new OffscreenCanvas(w, h) : document.createElement('canvas');
        c.width = w;
        c.height = h;
        return [c, c.getContext('2d', { willReadFrequently: true })];
    }

    function cut(source, w, h) {
        const at = (from, by) => {
            const [c, g] = sheet(w / by, h / by);
            g.beginPath();
            g.roundRect(0, 0, c.width, c.height, c.width * 0.03);
            g.clip();
            g.imageSmoothingQuality = 'high';
            g.drawImage(from, 0, 0, c.width, c.height);
            return c;
        };
        const full = at(source, 1), half = at(full, 2);
        return { full, half, quarter: at(half, 4) };
    }

    if (isWorker) {
        const first = async ([url, ...others]) => {
            const answer = await fetch(url);
            if (answer.ok) return answer;
            if (!others.length) throw new Error(`HTTP ${answer.status}`);
            return first(others);
        };
        self.onmessage = async ({ data: { id, urls, w, h } }) => {
            try {
                const answer = await first(urls);
                const image = await createImageBitmap(await answer.blob(), { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
                const sizes = Object.values(cut(image, w, h)).map(c => c.transferToImageBitmap());
                image.close();
                self.postMessage({ id, sizes }, sizes);
            } catch (err) {
                self.postMessage({ id, error: String(err) });
            }
        };
        return;
    }

    const FILE = document.currentScript.src;
    const waiting = new Map();      // per number what to do with the worker's answer
    let worker = null, tried = false, last = 0;

    function start() {
        tried = true;
        if (!window.Worker || !window.OffscreenCanvas || !window.createImageBitmap) return;
        try { worker = new Worker(FILE); } catch { return; }
        worker.onmessage = ({ data: { id, sizes, error } }) => {
            const { resolve, reject } = waiting.get(id);
            waiting.delete(id);
            if (error) reject(new Error(error));
            else resolve({ full: sizes[0], half: sizes[1], quarter: sizes[2] });
        };
        worker.onerror = () => { // it didn't start
            worker = null;
            waiting.forEach(({ reject }) => reject(new Error('no worker')));
            waiting.clear();
        };
    }

    const beside = (urls, w, h) => new Promise((resolve, reject) => {
        waiting.set(++last, { resolve, reject });
        worker.postMessage({ id: last, urls, w, h });
    });

    function here([url, ...others], w, h) {
        const image = new Image();
        image.crossOrigin = 'anonymous'; // or the graphics chip may not have it
        image.src = url;
        return image.decode().then(() => cut(image, w, h), err => {
            if (!others.length) throw err;
            return here(others, w, h);
        });
    }

    window.SearchMapFaces = {
        cut,
        load(urls, w, h) {
            if (!tried) start();
            return worker ? beside(urls, w, h).catch(() => here(urls, w, h)) : here(urls, w, h);
        }
    };
})();

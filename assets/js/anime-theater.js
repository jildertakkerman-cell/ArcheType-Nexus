/* Anime theater: the episodes of an official anime arc in a page's Lore Archive.
 * One large player with the episode list beside it (under it on tablets and phones).
 *
 * The page holds the text, so it reads without script and search engines see it:
 *   <div class="anime-theater" data-pcs-skip>
 *     <div class="anime-theater-head">
 *       <h3>Seeker of the Sinful Spoils</h3>
 *       <p class="anime-theater-meta">Official anime, five episodes, 39 minutes, English subtitles</p>
 *     </div>
 *     <p class="anime-theater-intro">How the arc relates to the story above.</p>          optional
 *     <ol class="anime-theater-episodes">
 *       <li data-length="8:07" data-released="August 21, 2026">
 *         <a href="https://www.youtube.com/watch?v=ID" target="_blank" rel="noopener">Episode title</a>
 *         <p>One line on what happens.</p>
 *       </li>
 *     </ol>
 *   </div>
 * An episode with data-start is the one shown first, for a page that is about a later episode of its arc.
 * This file turns the <ol> into the player. Nothing comes from YouTube until the reader presses play, and
 * only one video is ever loaded. The styles are in assets/css/anime-theater.css.
 *
 * The stills are <video ID>.webp and <video ID>-small.webp in the bucket. After adding episodes to a page,
 * run: python scripts/build_anime_stills.py
 *
 * While an episode is loaded the slideshow's music is held (window.LoreMusicHeld, see lore-music.js);
 * pressing the slideshow's speaker lifts that.
 */
(function () {
    'use strict';

    const STILLS = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/lore/v1/anime/';
    const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
    const FEW = 3;   // up to this many episodes, the summary fits beside the player, under the list
    const PLAY_ICON = '<svg viewBox="0 0 24 24" width="38" height="38" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    function still(id, size, width) {
        const img = el('img');
        img.alt = '';
        img.width = width;
        img.height = Math.round(width * 9 / 16);
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('error', () => { img.hidden = true; });   // the black frame is enough
        img.src = `${STILLS}${id}${size}.webp`;
        return img;
    }

    function readEpisode(li, index) {
        const link = li.querySelector('a'), line = li.querySelector('p');
        return {
            id: new URL(link.href).searchParams.get('v'),
            number: NUMERALS[index] || String(index + 1),
            title: link.textContent.trim(),
            line: line ? line.textContent.trim() : '',
            length: li.dataset.length || '',
            released: li.dataset.released || '',
            start: 'start' in li.dataset
        };
    }

    function holdMusic() {
        window.LoreMusicHeld = true;
        document.dispatchEvent(new Event('lore-music:hold'));
    }

    function build(root) {
        const source = root.querySelector('.anime-theater-episodes');
        const episodes = source ? [...source.children].map(readEpisode).filter(episode => episode.id) : [];
        if (!episodes.length) return;

        const stage = el('div', 'anime-theater-stage');
        if (episodes.length <= FEW) stage.classList.add('is-few');
        const player = el('div', 'anime-theater-player');
        const list = el('div', 'anime-theater-list');
        const caption = el('div', 'anime-theater-caption');
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', 'Episodes');
        caption.setAttribute('aria-live', 'polite');
        let current = -1, playing = false;

        function showStill(episode) {
            const button = el('button', 'anime-theater-play');
            button.type = 'button';
            button.setAttribute('aria-label', `Play episode ${episode.number}: ${episode.title}`);
            // The list's small still fills the frame until the large one has loaded
            button.style.backgroundImage = `url("${STILLS}${episode.id}-small.webp")`;
            const icon = el('span');
            icon.innerHTML = PLAY_ICON;
            button.append(still(episode.id, '', 1232), icon);
            button.addEventListener('click', () => {
                playing = true;
                showVideo(episode).focus();
            });
            player.replaceChildren(button);
        }

        function showVideo(episode) {
            const frame = el('iframe');
            frame.title = `Episode ${episode.number}: ${episode.title}`;
            frame.referrerPolicy = 'strict-origin-when-cross-origin';
            frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture';
            frame.allowFullscreen = true;
            // The audio is Japanese, so the English subtitles start switched on
            frame.src = `https://www.youtube.com/embed/${episode.id}?autoplay=1&playsinline=1&rel=0&iv_load_policy=3&cc_load_policy=1&cc_lang_pref=en&hl=en`;
            holdMusic();
            player.replaceChildren(frame);
            return frame;
        }

        // The still of the chosen episode, or its video when the reader is already watching one
        function choose(index) {
            if (index === current) return;
            current = index;
            const episode = episodes[index];
            if (playing) showVideo(episode); else showStill(episode);
            buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
            const heading = el('p', 'anime-theater-now', `${episode.number}. ${episode.title}`);
            const facts = [episode.length, episode.released && `released ${episode.released}`].filter(Boolean).join(', ');
            caption.replaceChildren(heading, el('p', 'anime-theater-line', episode.line), el('p', 'anime-theater-facts', facts));
            // On phones the list scrolls sideways: bring the chosen one to the middle, without moving the page
            const button = buttons[index];
            if (list.scrollWidth > list.clientWidth) list.scrollLeft = button.offsetLeft - (list.clientWidth - button.offsetWidth) / 2;
        }

        const buttons = episodes.map((episode, index) => {
            const button = el('button', 'anime-theater-episode');
            button.type = 'button';
            button.setAttribute('aria-label', `Episode ${episode.number}: ${episode.title}`);
            const thumb = el('span', 'anime-theater-thumb');
            thumb.append(still(episode.id, '-small', 256), el('span', 'anime-theater-numeral', episode.number));
            const text = el('span', 'anime-theater-text');
            text.append(el('span', 'anime-theater-name', episode.title), el('span', 'anime-theater-length', [episode.number, episode.length].filter(Boolean).join(' · ')));
            button.append(thumb, text);
            button.addEventListener('click', () => choose(index));
            return button;
        });

        list.append(...buttons);
        stage.append(player, list, caption);
        source.replaceWith(stage);
        choose(Math.max(0, episodes.findIndex(episode => episode.start)));
    }

    function init() {
        document.querySelectorAll('.anime-theater').forEach(build);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();

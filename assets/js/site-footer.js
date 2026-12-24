/**
 * site-footer.js — the Ko-fi support row at the bottom of every page.
 *
 * This is the single source for that row. A page only needs the script in its
 * <head>; the row and its styles are added here:
 *
 *   <script src="../assets/js/site-footer.js" defer></script>
 *
 * The front page (index.html) keeps its own static copy (.nexus-support), next
 * to the fan-site disclaimer. Change the text or the link in both places.
 *
 * It is a plain link on purpose: Ko-fi's widget script would be blocked by the
 * CSP in netlify.toml. The row has its own solid background because it sits on
 * light and dark themed pages alike.
 */
(function () {
    'use strict';

    const KOFI_URL = 'https://ko-fi.com/eternsl';

    const STYLES = `
        .site-support {
            position: relative;
            z-index: 1;
            box-sizing: border-box;
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 0.75rem 1.25rem;
            /* --page-column: the width of a deck page's content, set by card-loader.js.
               100vw - 2rem keeps a gutter on pages whose body has no padding */
            width: min(var(--page-column, 56rem), 100%, 100vw - 2rem);
            margin: 3rem auto 1rem;
            padding: 1rem 1.25rem;
            border: 1px solid rgba(255, 94, 91, 0.25);
            border-radius: 1rem;
            background: #111827;
            font-family: Inter, system-ui, sans-serif;
            text-align: left;
        }
        .site-support .site-support__text {
            display: flex;
            align-items: center;
            gap: 0.75rem;
            flex: 1 1 18rem;
            min-width: 0;
            margin: 0;
            font-size: 0.875rem;
            line-height: 1.6;
            color: #d1d5db;
        }
        .site-support .site-support__icon {
            width: 1.25rem;
            height: 1.25rem;
            flex-shrink: 0;
            color: #ff8a87;
        }
        .site-support .site-support__btn {
            display: inline-flex;
            align-items: center;
            gap: 0.5rem;
            padding: 0.6rem 1.1rem;
            border-radius: 9999px;
            background: #ff5e5b;
            color: #1c0d0d;
            font-size: 0.875rem;
            font-weight: 700;
            line-height: 1.4;
            white-space: nowrap;
            text-decoration: none;
            transition: background-color 0.2s ease;
        }
        .site-support .site-support__btn:hover {
            background: #ff7b78;
            color: #1c0d0d;
        }
        .site-support .site-support__btn:focus-visible {
            outline: 2px solid #fda4af;
            outline-offset: 3px;
        }
        .site-support .site-support__btn svg {
            width: 1rem;
            height: 1rem;
        }
        .site-support .site-support__sr {
            position: absolute;
            width: 1px;
            height: 1px;
            overflow: hidden;
            clip-path: inset(50%);
            white-space: nowrap;
        }
        @media (max-width: 640px) {
            /* Centred, so the floating Follow button (bottom right) never covers it */
            .site-support {
                justify-content: center;
                margin-top: 2rem;
            }
        }
        /* The suggestion row (suggestion-form.html) sits right above on most pages */
        .site-suggest-row + .site-support {
            margin-top: 1rem;
        }
        @media (max-width: 1023px) {
            /* Clear the deck bar, which is fixed to the bottom at this width */
            body:has(nav > #deck-resources-compact) .site-support {
                margin-bottom: calc(4.75rem + env(safe-area-inset-bottom));
            }
        }`;

    const HTML = `
        <p class="site-support__text">
            <svg class="site-support__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M17 8h1a4 4 0 0 1 0 8h-1"></path>
                <path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"></path>
                <path d="M7 2v2M11 2v2M15 2v2"></path>
            </svg>
            <span>Archetype Nexus is free and has no ads. If it has helped your deckbuilding, you can chip in toward the hosting costs.</span>
        </p>
        <a class="site-support__btn" href="${KOFI_URL}" target="_blank" rel="noopener noreferrer">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.6 4.5c2.1 0 3.6 1.1 4.4 2.5.8-1.4 2.3-2.5 4.4-2.5 3.6 0 5.7 3.8 4.2 7.2C19.5 16.4 12 21 12 21Z"></path>
            </svg>
            Support on Ko-fi<span class="site-support__sr"> (opens in a new tab)</span>
        </a>`;

    function render() {
        if (document.querySelector('.site-support, .nexus-support')) return;
        const style = document.createElement('style');
        style.textContent = STYLES;
        document.head.appendChild(style);

        const row = document.createElement('footer');
        row.className = 'site-support';
        row.innerHTML = HTML;
        document.body.appendChild(row);
    }

    if (document.body && document.readyState !== 'loading') render();
    else document.addEventListener('DOMContentLoaded', render);
})();

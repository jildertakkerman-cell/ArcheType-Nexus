/**
 * Fetches vote rows for a batch of static combo ids from `staticcombovotes`
 * in one query, reducing them into per-combo up/down/score/userVote. Shared
 * by ComboSelector (votes of the chosen combo) and ComboGuide (vote bar) so a page
 * only pays for one Supabase round trip instead of two.
 */
async function fetchStaticComboVotes(comboIds) {
    const client = window.Auth?._getClient?.();
    if (!client || !comboIds.length) return { enabled: false, byId: {} };

    const [session, { data: votes }] = await Promise.all([
        window.Auth.getSession(),
        client.from('staticcombovotes').select('comboid, userid, value').in('comboid', comboIds)
    ]);

    const byId = {};
    comboIds.forEach(id => {
        const rows = (votes || []).filter(v => v.comboid === id);
        const up = rows.filter(v => v.value === 1).length;
        const down = rows.filter(v => v.value === -1).length;
        byId[id] = {
            up, down, score: up - down,
            userVote: session ? (rows.find(v => v.userid === session.user.id)?.value ?? 0) : 0
        };
    });
    return { enabled: !!session, byId };
}

// Replay combos in format version 2 (docs/replay-combo-format.md) are played
// through replay-v2.js, which sits next to this file, and chain-display.js shows
// their chains. Pages with hand-written combos only never load either.
const COMBO_SYSTEM_SRC = (document.currentScript && document.currentScript.src) || '';
let replayV2Promise = null;

const isReplayV2Combo = combo => !!combo && Number(combo.formatVersion) >= 2 && !combo._v2;

function loadComboScript(file) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = new URL(file, COMBO_SYSTEM_SRC || new URL('../assets/js/', document.baseURI)).href;
        s.onload = resolve;
        s.onerror = () => reject(new Error(`could not load ${file}`));
        document.head.appendChild(s);
    });
}

function ensureReplayV2() {
    if (window.ReplayV2 && window.ChainDisplay) return Promise.resolve(window.ReplayV2);
    if (!replayV2Promise) {
        replayV2Promise = Promise.all([
            window.ReplayV2 || loadComboScript('replay-v2.js'),
            // A board without its chain display still plays the combo
            window.ChainDisplay || loadComboScript('chain-display.js').catch(e => console.warn('[DuelSimulator]', e)),
        ]).then(() => window.ReplayV2, e => {
            replayV2Promise = null; // let the next combo try again
            throw e;
        });
    }
    return replayV2Promise;
}

// The Replay Analyzer page plays a whole v2 duel; `src` is a site combo file
// (assets/data/combos/…) or a GCS object path (combo-json/…, replays_json/…).
function fullDuelUrl(src, key) {
    const page = new URL('../../pages/Replay-Analyzer.html', COMBO_SYSTEM_SRC || new URL('../assets/js/', document.baseURI));
    page.searchParams.set('duel', src);
    if (key) page.searchParams.set('combo', key);
    return page.href;
}

const V2_PHASE_NAMES = {
    standby: 'Standby Phase',
    main1: 'Main Phase 1',
    battle: 'Battle Phase',
    main2: 'Main Phase 2',
    end: 'End Phase',
};

// Heading for a v2 turn or phase marker step. Player 0 is the combo player.
function v2MarkerText(step) {
    if (step.type === 'turn') return `Turn ${step._v2.turn} · ${step.player === 0 ? 'your turn' : "opponent's turn"}`;
    return V2_PHASE_NAMES[step._v2.phase] || step.text;
}

/**
 * ComboLoader - Utility for loading and initializing combo visualizer data
 * * This utility provides methods to:
 * - Load combo data from JSON files
 * - Initialize DuelSimulator instances with the loaded data
 * - Handle lazy-loading of combo simulators
 */
class ComboLoader {
    /**
     * Load combo data from a JSON file
     * @param {string} archetypeName - Name of the archetype (e.g., 'yummy', 'blue-eyes')
     * @returns {Promise<Object>} The loaded combo data
     */
    static async loadCombos(archetypeName) {
        try {
            const response = await fetch(`../assets/data/combos/${archetypeName.toLowerCase()}-combos.json`);
            if (!response.ok) {
                const error = new Error(`Failed to load combos for ${archetypeName}: ${response.statusText}`);
                error.notFound = response.status === 404;
                throw error;
            }
            return await response.json();
        } catch (error) {
            // A missing combo file just means no interactive combos have been authored yet for
            // this archetype - that's an expected, quiet case, not a real error to log loudly.
            if (!error.notFound) {
                console.error(`Error loading combo data for ${archetypeName}:`, error);
            }
            throw error;
        }
    }

    /**
     * Initialize a single DuelSimulator instance
     * @param {string} elementId - ID of the element to attach the simulator to
     * @param {Object} comboData - Combo configuration data
     * @returns {DuelSimulator} The initialized simulator instance
     */
    static initializeSimulator(elementId, comboData) {
        return new DuelSimulator(elementId, comboData);
    }

    /**
     * Load combo data and initialize all simulators
     * This is the main convenience method for initializing all combos at once
     * @param {string} archetypeName - Name of the archetype
     * @param {Object} comboMap - Map of combo IDs to element IDs { comboId: elementId }
     * @returns {Promise<Object>} Map of combo IDs to simulator instances
     */
    static async loadAndInitializeAll(archetypeName, comboMap) {
        const data = await this.loadCombos(archetypeName);
        const simulators = {};

        for (const [comboId, elementId] of Object.entries(comboMap)) {
            if (data.combos[comboId]) {
                simulators[comboId] = this.initializeSimulator(elementId, {
                    [comboId]: data.combos[comboId]
                });
            } else {
                console.warn(`Combo ${comboId} not found in loaded data`);
            }
        }

        return simulators;
    }

    /**
     * Create lazy-loading wrapper functions for combo simulators
     * @param {Object} comboData - The loaded combo data object
     * @param {number} comboNum - The combo number (1-6)
     * @param {string} elementId - ID of the element to attach simulator to
     * @returns {Function} A function that initializes the combo when called
     */
    static createLazyInitializer(comboData, comboNum, elementId) {
        return function () {
            const comboId = `combo${comboNum}`;
            if (comboData.combos[comboId]) {
                return ComboLoader.initializeSimulator(elementId, {
                    [comboId]: comboData.combos[comboId]
                });
            } else {
                console.error(`Combo ${comboId} not found in data`);
                return null;
            }
        };
    }

    /**
     * Render the complete combo system with a single function call
     * This is the main entry point for loading combos onto a page
     * @param {string} containerId - ID of the container element (will create sub-containers inside)
     * @param {string} archetypeName - Name of the archetype (e.g., 'Blue-Eyes', 'Yummy')
     * @param {Object} options - Optional configuration
     * @param {string} options.selectorContainerId - Custom ID for selector container (default: 'combo-selector-container')
     * @param {string} options.guideContainerId - Custom ID for guide container (default: 'combo-guide-container')
     * @param {Object} options.selectorOptions - Options to pass to ComboSelector.render
     * @returns {Promise<Object>} Object containing loaded data and initialized simulators
     */
    static async renderComboSystem(containerId, archetypeName, options = {}) {
        const container = document.getElementById(containerId);
        if (!container) {
            console.error(`[ComboLoader] Container not found: ${containerId}`);
            return null;
        }

        const {
            selectorContainerId = 'combo-selector-container',
            guideContainerId = 'combo-guide-container',
            selectorOptions = {}
        } = options;

        try {
            // 1. Load combo data first
            const comboData = await this.loadCombos(archetypeName);

            if (!comboData || !comboData.combos) {
                console.error(`[ComboLoader] No combo data found for ${archetypeName}`);
                return null;
            }

            // The guide and the board must show the same steps, so a v2 replay
            // combo is cut to its window once, here, before either renders.
            const comboFile = `assets/data/combos/${archetypeName.toLowerCase()}-combos.json`;
            if (Object.values(comboData.combos).some(isReplayV2Combo)) {
                await ensureReplayV2();
                Object.keys(comboData.combos).forEach(key => {
                    comboData.combos[key] = ReplayV2.prepareForSimulator(comboData.combos[key]);
                });
            }

            const curatedCount = Object.keys(comboData.combos).length;

            const submitComboUrl = `../pages/Replay-Analyzer.html?archetype=${encodeURIComponent(archetypeName)}&action=combo`;

            // 2. Setup container structure with unified Combo Hub navigation tabs
            container.innerHTML = `
                <div class="combo-hub-nav">
                    <div class="combo-hub-tabs" role="tablist" aria-label="Combo Guide Sources">
                        <button type="button" class="combo-hub-tab active" data-tab="curated" id="${containerId}-tab-curated" role="tab" aria-selected="true" aria-controls="${containerId}-curated-view">
                            <i class="fas fa-film"></i> Curated Guides (<span id="${containerId}-curated-count">${curatedCount}</span>)
                        </button>
                        <button type="button" class="combo-hub-tab" data-tab="community" id="${containerId}-tab-community" role="tab" aria-selected="false" aria-controls="${containerId}-community-view">
                            <i class="fas fa-users"></i> Community Lines (<span id="${containerId}-community-count">0</span>)
                        </button>
                    </div>
                    <a href="${submitComboUrl}" class="combo-hub-submit-btn" title="Submit a verified combo line for ${archetypeName}">
                        <i class="fas fa-plus-circle"></i> Submit Replay
                    </a>
                </div>
                <div id="${containerId}-curated-view" class="combo-hub-view">
                    <div class="combo-stage">
                        <div id="${selectorContainerId}"></div>
                        <div class="combo-stage-body" id="${guideContainerId}"></div>
                    </div>
                </div>
                <div id="${containerId}-community-view" class="combo-hub-view" style="display: none;">
                    <div id="${containerId}-community-mount"></div>
                    <div id="${containerId}-community-empty" class="combo-hub-empty-state" style="display: none;">
                        <div class="combo-hub-empty-icon"><i class="fas fa-users"></i></div>
                        <div class="combo-hub-empty-title">No Community Lines Yet</div>
                        <p class="combo-hub-empty-desc">No duelist combo guides have been submitted for ${archetypeName} yet. Be the first to analyze a replay and submit a route!</p>
                        <a href="${submitComboUrl}" class="combo-hub-submit-btn" style="display:inline-flex;">
                            <i class="fas fa-cloud-upload-alt mr-1"></i> Submit a Combo Guide →
                        </a>
                    </div>
                </div>
            `;

            // 3. Tab switching logic
            const tabCurated = document.getElementById(`${containerId}-tab-curated`);
            const tabCommunity = document.getElementById(`${containerId}-tab-community`);
            const curatedView = document.getElementById(`${containerId}-curated-view`);
            const communityView = document.getElementById(`${containerId}-community-view`);

            const switchHubTab = (tabName) => {
                if (tabName === 'curated') {
                    tabCurated.classList.add('active');
                    tabCurated.setAttribute('aria-selected', 'true');
                    tabCommunity.classList.remove('active');
                    tabCommunity.setAttribute('aria-selected', 'false');
                    curatedView.style.display = '';
                    communityView.style.display = 'none';
                } else {
                    tabCommunity.classList.add('active');
                    tabCommunity.setAttribute('aria-selected', 'true');
                    tabCurated.classList.remove('active');
                    tabCurated.setAttribute('aria-selected', 'false');
                    curatedView.style.display = 'none';
                    communityView.style.display = '';
                    const panels = communityView.querySelectorAll('[id^="community-sim-"][data-combo-path]');
                    panels.forEach(p => {
                        if (p.style.display !== 'none' && typeof window._loadComboSim === 'function') {
                            window._loadComboSim(p, p.dataset.comboPath);
                        }
                    });
                }
            };

            if (tabCurated && tabCommunity) {
                tabCurated.addEventListener('click', () => switchHubTab('curated'));
                tabCommunity.addEventListener('click', () => switchHubTab('community'));
            }

            // 4. Register active hub for community-combos.js integration
            window.ComboHubs = window.ComboHubs || {};
            ComboLoader.activeHubs = window.ComboHubs;
            const hubEntry = {
                containerId,
                archetypeName,
                switchTab: switchHubTab,
                mountCommunity: (combos, session) => {
                    const countEl = document.getElementById(`${containerId}-community-count`);
                    if (countEl) countEl.textContent = combos ? combos.length : 0;
                    const mount = document.getElementById(`${containerId}-community-mount`);
                    const empty = document.getElementById(`${containerId}-community-empty`);
                    if (!combos || combos.length === 0) {
                        if (mount) mount.innerHTML = '';
                        if (empty) empty.style.display = '';
                    } else {
                        if (empty) empty.style.display = 'none';
                        if (mount && typeof window._buildCommunityCombosView === 'function') {
                            mount.innerHTML = '';
                            window._buildCommunityCombosView(mount, combos, session, archetypeName);
                        }
                    }
                }
            };
            window.ComboHubs[archetypeName.toLowerCase()] = hubEntry;

            // Check if community combos arrived before renderComboSystem completed
            if (window.ComboHubData && window.ComboHubData[archetypeName.toLowerCase()]) {
                const cached = window.ComboHubData[archetypeName.toLowerCase()];
                hubEntry.mountCommunity(cached.combos, cached.session);
            }

            // Two labs on one page can hold the same combo numbers (Blue-Eyes and its Maestros tab both have
            // combo7-10). The later lab then prefixes its ids, so each one finds its own guides and boards.
            const idPrefix = Object.keys(comboData.combos).some(key => document.getElementById(`duel-simulator-${key}`)) ? `${containerId}-` : '';

            // 5. Define the showCombo callback for switching between combos
            const showCombo = (comboKey) => {
                const combos = comboData.combos || {};
                Object.keys(combos).forEach(key => {
                    const normalizedKey = key.replace('combo', '');
                    const contentDiv = document.getElementById(`${idPrefix}combo-${normalizedKey}-content`);
                    if (contentDiv) {
                        contentDiv.classList.add('hidden');
                    }
                });

                const selectedContent = document.getElementById(`${idPrefix}combo-${comboKey}-content`);
                if (selectedContent) {
                    selectedContent.classList.remove('hidden');
                }
            };

            // 6. Shared vote fetch
            const archetypeSlug = archetypeName.toLowerCase();
            const comboIds = Object.keys(comboData.combos).map(key => `${archetypeSlug}-${key}`);
            const votesPromise = fetchStaticComboVotes(comboIds);

            // 7. Render combo selector
            const selector = ComboSelector.render(selectorContainerId, comboData, showCombo, { ...selectorOptions, archetypeSlug, votesPromise });

            // 8. Render combo guide (includes simulators)
            ComboGuide.render(guideContainerId, comboData, archetypeSlug, votesPromise, idPrefix);
            // The guide opens on the file's first combo; the selector may start on another (the newest).
            if (selector) showCombo(selector.dataset.value);

            // 9. Initialize all DuelSimulator instances
            // The combo on view goes first, so its cards are first in line for the connection.
            const simulators = {};
            const shownKey = selector ? `combo${selector.dataset.value}` : null;
            const simulatorKeys = Object.keys(comboData.combos).sort((a, b) => (b === shownKey) - (a === shownKey));
            simulatorKeys.forEach(key => {
                const normalizedKey = key.replace('combo', '');
                const simElementId = `${idPrefix}duel-simulator-${key}`;
                simulators[key] = new DuelSimulator(simElementId, { [normalizedKey]: comboData.combos[key] }, {
                    duelSource: { src: comboFile, key }
                });
            });

            console.log(`[ComboLoader] Successfully loaded combo system for ${archetypeName}`);

            // 7. Inject AI-generated content warnings for combo sections
            if (window.CardLoader && typeof window.CardLoader.injectComboWarnings === 'function') {
                setTimeout(() => window.CardLoader.injectComboWarnings(), 100);
            }

            return {
                data: comboData,
                simulators: simulators,
                showCombo: showCombo
            };

        } catch (error) {
            if (error.notFound) {
                // No interactive combo data authored yet for this archetype - remove the
                // section quietly instead of showing a scary error box for a normal state.
                console.info(`[ComboLoader] No combo data for ${archetypeName}; hiding interactive combo section.`);
                const section = container.closest('section') || container;
                section.remove();
            } else {
                console.error(`[ComboLoader] Failed to render combo system for ${archetypeName}:`, error);
                container.innerHTML = `
                    <div class="p-6 text-center text-red-400">
                        <i class="fas fa-exclamation-triangle text-4xl mb-4"></i>
                        <p>Failed to load combo system for ${archetypeName}</p>
                        <p class="text-sm mt-2 opacity-75">${error.message}</p>
                    </div>
                `;
            }
            return null;
        }
    }
}

/**
 * ComboSelector - the combo picker above every combo lab.
 * One picture tile per combo: the art of its key cards, its short name and its month, newest first and
 * grouped by turn. Next to the tiles (under them on a narrow screen) a panel says what the chosen combo
 * does: title, credit, date and description. Picker, board and guide share one frame (`.combo-stage`, made
 * by ComboLoader).
 *
 * Read from each combo in assets/data/combos/*-combos.json, all optional:
 *   title       plain text, no HTML; without it, "Combo #N"
 *   shortTitle  the tile's name ("Dictator + Maiden"); without it the tile shows the full title
 *   keyCards    one or two card names for the art; without them, the first hand card the line plays
 *   turn        "second" or "opponent" (a line on the opponent's turn); left out means going first
 *   description what the line does; <br><br> starts a new paragraph, a long one is cut short with "Read more"
 */
class ComboSelector {
    /** Height in px the panel beside the tiles may take before its text is cut short; taller tiles give it more. */
    static PANEL_HEIGHT = 304;

    /**
     * Convert a '#rrggbb'/'#rgb' hex color or an 'rgb(...)'/'rgba(...)' string
     * into an 'rgba(r, g, b, alpha)' string. Theme accent colors can come from
     * either format depending on how inferTheme() resolved them.
     */
    static colorWithAlpha(color, alpha) {
        const fallback = `rgba(96, 165, 250, ${alpha})`;
        if (!color) return fallback;
        const trimmed = color.trim();
        if (trimmed.startsWith('#')) {
            let hex = trimmed.slice(1);
            if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
            if (hex.length !== 6) return fallback;
            const r = parseInt(hex.substr(0, 2), 16);
            const g = parseInt(hex.substr(2, 2), 16);
            const b = parseInt(hex.substr(4, 2), 16);
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }
        const parts = trimmed.match(/\d+(\.\d+)?/g);
        if (parts && parts.length >= 3) {
            return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${alpha})`;
        }
        return fallback;
    }

    /** Any CSS color as [r, g, b, a], resolved by the browser. */
    static toRgba(color) {
        const probe = document.createElement('span');
        probe.style.color = color;
        document.body.appendChild(probe);
        const parts = (getComputedStyle(probe).color.match(/[\d.]+/g) || []).map(Number);
        probe.remove();
        return parts.length >= 3 ? [parts[0], parts[1], parts[2], parts[3] ?? 1] : [0, 0, 0, 1];
    }

    static contrast(a, b) {
        const lum = c => c.slice(0, 3).map(v => v / 255)
            .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    }

    /**
     * Colors for the picker. A lab can sit in a panel that is darker or lighter than the page, so the text
     * colors are checked against what is really behind the container instead of the page's own mode.
     */
    static pickerColors(container, theme) {
        const over = (top, bottom) => [0, 1, 2].map(i => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
        const layers = [];
        for (let el = container; el; el = el.parentElement) {
            const bg = ComboSelector.toRgba(getComputedStyle(el).backgroundColor);
            if (bg[3] > 0) layers.push(bg);
            if (bg[3] === 1) break;
        }
        const base = theme.isDarkMode === false ? [255, 255, 255, 1] : [12, 18, 30, 1];
        const backdrop = layers.reduceRight((below, layer) => over(layer, below), base);
        const css = c => `rgb(${c.slice(0, 3).map(Math.round).join(', ')})`;
        const readable = (wanted, bg, min = 4.5) => {
            const color = ComboSelector.toRgba(wanted);
            if (ComboSelector.contrast(color, bg) >= min) return css(color);
            return ComboSelector.contrast([255, 255, 255], bg) >= ComboSelector.contrast([17, 24, 39], bg) ? '#ffffff' : '#111827';
        };
        const accent = ComboSelector.toRgba(theme.accentColor);
        const tile = over(ComboSelector.toRgba(theme.cardBg), backdrop);
        const bar = over([accent[0], accent[1], accent[2], 0.16], backdrop);
        return {
            accent: css(accent),
            onAccent: ComboSelector.contrast([17, 24, 39], accent) >= ComboSelector.contrast([255, 255, 255], accent) ? '#111827' : '#ffffff',
            text: readable(theme.textColor, backdrop, 7),
            // Also used in the bar, which is the backdrop with a touch of the accent
            heading: readable(theme.accentColor, ComboSelector.contrast(accent, bar) < ComboSelector.contrast(accent, backdrop) ? bar : backdrop),
            bar: css(bar),
            tile: css(tile),
            tileText: readable(theme.textColor, tile, 7),
            isDark: ComboSelector.contrast([255, 255, 255], backdrop) >= ComboSelector.contrast([17, 24, 39], backdrop)
        };
    }

    /**
     * Inject the (page-agnostic) stylesheet for the tiles once. Per-instance
     * colors are CSS custom properties on the `.combo-selector-wrapper` itself.
     */
    static injectStyles() {
        if (document.getElementById('combo-selector-dynamic-styles')) return;
        const style = document.createElement('style');
        style.id = 'combo-selector-dynamic-styles';
        style.textContent = `
            .combo-stage {
                border: 1px solid var(--csel-line);
                border-radius: 16px;
                background: rgba(6, 10, 20, 0.6);
                box-shadow: 0 16px 40px rgba(0, 0, 0, 0.3);
            }
            .combo-stage.is-light { background: rgba(255, 255, 255, 0.8); box-shadow: 0 10px 30px rgba(0, 0, 0, 0.12); }
            .combo-stage-body { padding: 1rem 0.5rem 1.25rem; }
            .combo-selector-wrapper { container-type: inline-size; text-align: left; color: var(--csel-text); }
            .combo-selector-groups { display: flex; flex-direction: column; gap: 1.6rem; padding: 1.1rem 0.85rem 1.4rem; }
            .combo-selector-group-label { margin: 0 0 0.85rem; font-size: 1rem; line-height: 1.3; font-weight: 600; color: var(--csel-heading); }
            .combo-selector-tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.75rem; }
            .combo-selector-option {
                display: flex;
                flex-direction: column;
                align-items: stretch;
                justify-content: flex-start;
                width: 100%;
                margin: 0;
                padding: 0;
                border: 0;
                border-radius: 10px;
                overflow: hidden;
                background: var(--csel-tile);
                color: var(--csel-tile-text);
                box-shadow: 0 0 0 1px var(--csel-line);
                font-family: inherit;
                font-size: 0.875rem;
                font-weight: 600;
                line-height: 1.3;
                text-align: left;
                cursor: pointer;
                transition: transform 0.18s ease-out, box-shadow 0.18s ease-out;
            }
            .combo-selector-option:hover { transform: translateY(-4px); box-shadow: 0 0 0 1px var(--csel-accent); }
            .combo-selector-option:focus-visible { outline: 3px solid var(--csel-text); outline-offset: 4px; }
            .combo-selector-option[aria-pressed="true"] {
                background: var(--csel-accent);
                color: var(--csel-on-accent);
                transform: translateY(-3px);
                box-shadow: 0 0 0 3px var(--csel-accent), 0 14px 28px rgba(0, 0, 0, 0.35);
            }
            .combo-selector-art { display: block; position: relative; aspect-ratio: 2 / 1; overflow: hidden; background: rgba(0, 0, 0, 0.45); }
            .combo-selector-art img {
                position: absolute;
                top: 0;
                left: 0;
                width: 100%;
                max-width: none;
                height: 100%;
                margin: 0;
                border: 0;
                border-radius: 0;
                object-fit: cover;
                object-position: 50% 6%;
            }
            /* Two key cards share the picture, split on a slant. */
            .combo-selector-art.is-duo img { width: 60%; object-position: 50% 25%; }
            .combo-selector-art.is-duo img[data-side="0"] { clip-path: polygon(0 0, 100% 0, 70% 100%, 0 100%); }
            .combo-selector-art.is-duo img[data-side="1"] { left: 40%; clip-path: polygon(36% 0, 100% 0, 100% 100%, 6% 100%); }
            .combo-selector-option[aria-pressed="false"] .combo-selector-art { filter: var(--csel-fade, none); }
            .combo-selector-option-title,
            .combo-selector-option-date { display: block; padding: 0 0.7rem; }
            .combo-selector-option-title { padding-top: 0.5rem; padding-bottom: 0.6rem; overflow-wrap: anywhere; }
            .combo-selector-option-title:not(:last-child) { padding-bottom: 0; }
            .combo-selector-option-date { padding-bottom: 0.6rem; font-size: 0.8125rem; font-weight: 400; opacity: 0.8; }
            .combo-selector-option[aria-pressed="true"] .combo-selector-option-date { opacity: 1; }

            /* What the chosen combo does, in the color of its tile. */
            .combo-selector-detail {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 0.6rem;
                min-width: 0;
                padding: 1rem 0.85rem;
                scroll-margin-top: 6rem;
                background: var(--csel-bar);
                border-bottom: 1px solid var(--csel-line);
            }
            .combo-selector-detail:first-child { border-radius: 15px 15px 0 0; }
            .combo-selector-groups + .combo-selector-detail { border-top: 3px solid var(--csel-accent); }
            .combo-selector-detail-title { margin: 0; font-size: 1.2rem; line-height: 1.3; font-weight: 700; color: var(--csel-text); text-wrap: balance; }
            .combo-selector-detail-text { max-width: 60rem; font-size: 0.9375rem; line-height: 1.6; color: var(--csel-text); }
            .combo-selector-detail-text p { margin: 0; font-size: inherit; line-height: inherit; color: inherit; opacity: 0.9; text-wrap: pretty; }
            .combo-selector-detail-text p + p { margin-top: 0.75rem; }
            .combo-selector-detail-text.is-clamped { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--lines); overflow: hidden; }
            .combo-selector-detail-more {
                min-height: 2.75rem;
                margin: -0.5rem 0 -0.6rem;
                padding: 0;
                border: 0;
                background: none;
                color: var(--csel-heading);
                font-family: inherit;
                font-size: 0.9375rem;
                font-weight: 600;
                cursor: pointer;
            }
            .combo-selector-detail-more:hover { text-decoration: underline; }
            .combo-selector-detail-more:focus-visible { outline: 3px solid var(--csel-text); outline-offset: 2px; }
            .combo-selector-detail-text[hidden], .combo-selector-detail-more[hidden] { display: none; }
            .combo-selector-detail-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 1rem; font-size: 0.9375rem; }
            .combo-selector-detail-meta:empty { display: none; }
            .combo-selector-detail-meta i { margin-right: 0.4rem; color: var(--csel-heading); }
            .combo-selector-detail-credits { font-weight: 600; }
            .combo-selector-detail-date { color: var(--csel-heading); }
            .combo-selector-detail-votes { display: inline-flex; gap: 0.75rem; }
            .combo-selector-legacy-note {
                display: flex;
                align-items: flex-start;
                gap: 0.6rem;
                padding: 0.65rem 0.85rem;
                border: 1px solid rgba(248, 113, 113, 0.45);
                border-radius: 0.5rem;
                background-color: rgba(248, 113, 113, 0.1);
                font-size: 0.875rem;
                line-height: 1.45;
                color: var(--csel-text);
            }
            .combo-selector-legacy-note[hidden] { display: none; }
            .combo-selector-legacy-note > i { color: var(--csel-legacy); margin-top: 0.2rem; }
            .combo-selector-legacy-note strong { color: var(--csel-legacy); }

            @container (min-width: 34rem) {
                .combo-selector-tiles { grid-template-columns: repeat(auto-fill, minmax(10.5rem, 1fr)); gap: 0.875rem; }
                .combo-selector-option { font-size: 0.9375rem; }
                .combo-selector-art { aspect-ratio: 3 / 2; }
                .combo-selector-groups { padding: 1.25rem 1.25rem 1.6rem; }
                .combo-selector-detail { padding: 1.1rem 1.25rem; }
                .combo-selector-detail-title { font-size: 1.35rem; }
                .combo-selector-detail-text { font-size: 1rem; }
            }
            @media (min-width: 640px) {
                .combo-stage-body { padding: 1.25rem; }
            }
            /* Wide enough for the panel to sit beside the tiles (set by fitPanel). Up to three tiles stand in one
               row, at most 15rem wide each. */
            .combo-selector-top.is-beside { display: grid; grid-template-columns: auto minmax(0, 1fr); border-bottom: 1px solid var(--csel-line); }
            .is-beside .combo-selector-groups {
                --tile: min(15rem, calc((54cqw - 2.5rem - (var(--tiles) - var(--groups)) * 0.875rem - (var(--groups) - 1) * 2rem) / var(--tiles)));
                flex-direction: row;
                align-items: flex-start;
                gap: 2rem;
                padding: 1.25rem;
            }
            .is-beside .combo-selector-group { flex: 0 0 calc(var(--span) * var(--tile) + (var(--span) - 1) * 0.875rem); min-width: 0; }
            .is-beside .combo-selector-tiles { grid-template-columns: repeat(var(--span), minmax(0, 1fr)); }
            .is-beside .combo-selector-detail { padding: 1.15rem 1.5rem; border-top: 0; border-bottom: 0; border-radius: 0 15px 0 0; }
            .is-beside .combo-selector-detail.is-measuring { align-self: start; }

            /* Four or more tiles, or a narrower page: rows with the art on the left, in one or two columns, so the
               tiles stay about as tall as the text beside them. */
            .is-rows .combo-selector-groups { display: grid; grid-template-columns: repeat(var(--columns), minmax(0, 1fr)); align-content: start; align-items: start; gap: 1.35rem 0.875rem; box-sizing: border-box; width: min(40rem, 52cqw); }
            .is-rows.is-narrow .combo-selector-groups { width: clamp(16rem, 38cqw, 20rem); }
            .is-rows .combo-selector-group.is-wide { grid-column: span var(--columns); }
            .is-rows .combo-selector-tiles { grid-template-columns: minmax(0, 1fr); grid-auto-rows: minmax(var(--row), auto); }
            .is-rows .is-wide .combo-selector-tiles { grid-template-columns: repeat(var(--columns), minmax(0, 1fr)); }
            .is-rows .combo-selector-option { display: grid; grid-template-columns: min(42%, calc(var(--row) * 1.42)) minmax(0, 1fr); grid-template-rows: 1fr auto auto 1fr; }
            .is-rows .combo-selector-art { grid-row: 1 / -1; aspect-ratio: auto; }
            .is-rows .combo-selector-option-title { grid-area: 2 / 2; padding: 0.35rem 0.75rem 0; }
            .is-rows .combo-selector-option-date { grid-area: 3 / 2; padding: 0 0.75rem 0.35rem; }

            /* The step-by-step guide under the board (ComboGuide). */
            .combo-guide-toggle {
                display: flex;
                align-items: center;
                gap: 0.75rem;
                width: 100%;
                min-height: 3.75rem;
                margin: 0;
                padding: 0.5rem 1.25rem;
                border: 0;
                background: none;
                font-family: inherit;
                font-size: 1.0625rem;
                font-weight: 600;
                line-height: 1.3;
                text-align: left;
                cursor: pointer;
            }
            .combo-guide-toggle:hover { background: rgba(127, 127, 127, 0.12); }
            .combo-guide-toggle:focus-visible { outline: 3px solid currentColor; outline-offset: -3px; }
            .combo-guide-count { font-size: 0.9375rem; font-weight: 400; opacity: 0.8; }
            .combo-guide-chevron { margin-left: auto; opacity: 0.7; transition: transform 0.3s; }
            .combo-guide-toggle[aria-expanded="true"] .combo-guide-chevron { transform: rotate(180deg); }
            @media (prefers-reduced-motion: reduce) {
                .combo-selector-option, .combo-guide-chevron { transition: none; }
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Card names are compared without case, spaces or punctuation: combo files
     * write "Cupsy★Yummy Way" and "\"A Case for K9\"", the banlist
     * "Cupsy☆Yummy Way" and "A Case for K9".
     */
    static banlistKey(name) {
        return String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    }

    /**
     * Resolve to the TCG Forbidden list as a Set of banlistKey()s. CardLoader
     * already caches the banlist (and switches to a scheduled list on its
     * date); a page that loads it after this script reads the JSON itself.
     */
    static loadForbiddenKeys() {
        if (!ComboSelector._forbiddenPromise) {
            const names = window.CardLoader && typeof window.CardLoader.fetchBanlistData === 'function'
                ? window.CardLoader.fetchBanlistData('tcg').then(map => Object.keys(map || {}).filter(name => map[name] === 'Forbidden'))
                : fetch('../assets/data/banlist.json').then(r => (r.ok ? r.json() : {})).then(data => (data.tcg && data.tcg.forbidden) || []);
            ComboSelector._forbiddenPromise = names.then(list => {
                // Don't keep a failed load for the page's life.
                if (!list.length) ComboSelector._forbiddenPromise = null;
                return new Set(list.map(ComboSelector.banlistKey));
            });
        }
        return ComboSelector._forbiddenPromise;
    }

    /**
     * The Forbidden cards a combo's own player uses: their cards that move in a
     * step, plus a step's featuredCard. The opponent's cards don't count, and
     * neither does a card that only sits in the opening hand.
     */
    static forbiddenCardsIn(combo, forbiddenKeys) {
        const cards = new Map((combo.cards || []).map(c => [c.id, c]));
        const isOwn = c => c && !c.isOpponentCard && c.player !== 1 && !/^p2-/.test(c.id || '');
        const found = [];
        const check = name => {
            if (name && forbiddenKeys.has(ComboSelector.banlistKey(name)) && !found.includes(name)) found.push(name);
        };
        (combo.steps || []).forEach(step => {
            [step.card, ...(step.actions || []).map(a => a && a.card)].forEach(id => {
                const card = cards.get(id);
                if (isOwn(card)) check(card.name);
            });
            if (step.player !== 1) check(step.featuredCard);
        });
        return found;
    }

    /** What a combo's tile shows and which group it belongs to. */
    static tileInfo(combo, num) {
        const title = String(combo.title || `Combo #${num}`);
        let turn = combo.turn;
        if (!turn) {
            const second = combo.viewPlayer === 1 || combo.viewedAs === 1 || /^going second/i.test(title);
            turn = second ? 'second' : 'first';
        }
        let cards = (combo.keyCards || []).slice(0, 2);
        if (!cards.length) {
            const hand = new Map((combo.cards || [])
                .filter(c => c.zone === 'zone-hand' && !c.isDummy && !c.isOpponentCard && !/^p2-/.test(c.id || ''))
                .map(c => [c.id, c.name]));
            const step = (combo.steps || []).find(s => hand.has(s.card));
            const name = step ? hand.get(step.card) : [...hand.values()][0];
            if (name) cards = [name];
        }
        const time = Date.parse(combo.date || '');
        return { num, turn, cards, name: combo.shortTitle || title, time: Number.isNaN(time) ? null : new Date(time) };
    }

    /**
     * The art of an older line loses color, so its age shows before its date is read: full color for the
     * first two months, then paler each month down to a third. Lines without a date don't fade.
     */
    static fadeFor(time) {
        if (!time) return 'none';
        const now = new Date();
        const months = (now.getFullYear() - time.getFullYear()) * 12 + now.getMonth() - time.getMonth();
        const color = Math.max(0.35, Math.min(1, 1 - (months - 2) * 0.09));
        return color === 1 ? 'none' : `saturate(${color.toFixed(2)}) brightness(${(0.7 + color * 0.25).toFixed(2)})`;
    }

    /**
     * Height in px of one tile when the tiles are rows beside the panel. A few rows are drawn taller, so the
     * tiles fill the height of the text next to them.
     */
    static rowHeight(counts, showLabels, columns) {
        let lines = 0, rows = 0, halfFull = false;
        counts.forEach(n => {
            // With two columns, two groups of one tile share a line; a bigger group has its own (see .is-wide).
            if (n === 1 && halfFull) { halfFull = false; return; }
            halfFull = n === 1 && columns > 1;
            lines++;
            rows += Math.ceil(n / columns);
        });
        const room = ComboSelector.PANEL_HEIGHT - 40 - (showLabels ? lines * 34 : 0) - (lines - 1) * 22 - (rows - lines) * 14;
        return Math.round(Math.max(62, Math.min(124, room / rows)));
    }

    /**
     * @param {string} containerId - Element the picker is rendered into
     * @param {Object} comboData - A combo file ({ combos: { combo1: {...} } })
     * @param {Function} onChangeCallback - Called with the combo number, once at the start and on every pick
     * @param {Object} options
     * @param {string} options.labelText - Name of the tile group for screen readers
     * @param {string} options.selectorId - Id prefix; tiles are `${selectorId}-option-${num}`
     * @param {string} options.defaultCombo - Combo to open on; without it, the newest going-first combo that uses
     *   no Forbidden cards
     * @returns {HTMLElement} The picker; `dataset.value` is the chosen combo number
     *
     * Pages open a line by clicking its tile: `.combo-selector-option[data-value="N"]`.
     */
    static render(containerId, comboData, onChangeCallback, options = {}) {
        const container = document.getElementById(containerId);
        if (!container) return;

        const {
            labelText = 'Select a Combo',
            selectorId = 'combo-selector',
            defaultCombo = null,
            votesPromise = null
        } = options;

        const combos = comboData.combos || {};
        const escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

        // Newest first; combos of the same day, and those without a date, keep the file's order.
        const tiles = Object.keys(combos).map(key => ComboSelector.tileInfo(combos[key], key.replace('combo', '')))
            .sort((a, b) => (b.time || 0) - (a.time || 0));
        if (!tiles.length) return;
        const groups = [['first', 'Going first'], ['second', 'Going second'], ['opponent', "Opponent's turn"]]
            .map(([turn, label]) => ({ turn, label, tiles: tiles.filter(t => t.turn === turn) }))
            .filter(g => g.tiles.length);
        const showLabels = groups.length > 1 || (groups[0] && groups[0].turn !== 'first');

        const theme = ComboSelector.inferTheme();
        ComboSelector.injectStyles();
        const stage = container.closest('.combo-stage');
        if (stage) {
            // The frame takes the side (light or dark) of what is behind it; the text colors are then measured on the frame.
            stage.classList.toggle('is-light', !ComboSelector.pickerColors(stage.parentElement, theme).isDark);
            stage.style.setProperty('--csel-line', ComboSelector.colorWithAlpha(theme.accentColor, 0.45));
        }
        const colors = ComboSelector.pickerColors(container, theme);

        const monthOf = time => time.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
        const tileHtml = tile => `
            <button type="button" class="combo-selector-option" data-value="${tile.num}" aria-pressed="false" id="${selectorId}-option-${tile.num}" style="--csel-fade: ${ComboSelector.fadeFor(tile.time)};">
                <span class="combo-selector-art${tile.cards.length > 1 ? ' is-duo' : ''}" aria-hidden="true"></span>
                <span class="combo-selector-option-title">${escapeHtml(tile.name)}</span>
                ${tile.time ? `<span class="combo-selector-option-date">${monthOf(tile.time)}</span>` : ''}
            </button>`;
        const groupsHtml = groups.map(g => `
            <div class="combo-selector-group${g.tiles.length > 1 ? ' is-wide' : ''}" role="group" style="--span: ${g.tiles.length};" aria-label="${escapeHtml(showLabels ? `${labelText}: ${g.label}` : labelText)}">
                ${showLabels ? `<p class="combo-selector-group-label">${g.label}</p>` : ''}
                <div class="combo-selector-tiles">${g.tiles.map(tileHtml).join('')}</div>
            </div>`).join('');

        container.innerHTML = `
            <div id="${selectorId}" class="combo-selector-wrapper" style="
                --csel-accent: ${colors.accent};
                --csel-on-accent: ${colors.onAccent};
                --csel-text: ${colors.text};
                --csel-heading: ${colors.heading};
                --csel-tile: ${colors.tile};
                --csel-tile-text: ${colors.tileText};
                --csel-line: ${ComboSelector.colorWithAlpha(colors.accent, 0.35)};
                --csel-bar: ${colors.bar};
                --csel-legacy: ${colors.isDark ? '#fca5a5' : '#b91c1c'};
            ">
                <div class="combo-selector-top">
                    ${tiles.length > 1 ? `<div class="combo-selector-groups" style="--tiles: ${tiles.length}; --groups: ${groups.length};">${groupsHtml}</div>` : ''}
                    <div class="combo-selector-detail" id="${selectorId}-detail">
                        <h3 class="combo-selector-detail-title"></h3>
                        <div class="combo-selector-detail-meta"></div>
                        <div id="${selectorId}-legacy-note" class="combo-selector-legacy-note" role="note" hidden>
                            <i class="fas fa-ban" aria-hidden="true"></i>
                            <span><strong>Legacy line.</strong> It uses cards that are Forbidden in the TCG: <span class="combo-selector-legacy-cards"></span>. It stays here as an archive of how the deck played, but you can't play it as written.</span>
                        </div>
                        <div id="${selectorId}-text" class="combo-selector-detail-text"></div>
                        <button type="button" class="combo-selector-detail-more" aria-expanded="false" aria-controls="${selectorId}-text" hidden>Read more</button>
                    </div>
                </div>
            </div>
        `;

        const root = document.getElementById(selectorId);
        const detail = root.querySelector('.combo-selector-detail');
        const optionEls = Array.from(root.querySelectorAll('.combo-selector-option'));

        // Votes and the Forbidden list arrive later; keyed by combo number.
        const voteMap = {};
        // Lines that use a card now Forbidden in the TCG stay up as a legacy archive; choosing one shows a note naming the cards.
        const legacyCards = {};
        const listNames = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]);

        const showMeta = (num) => {
            const combo = combos[`combo${num}`];
            const parts = [];
            const credits = String(combo.credits || '').replace(/✨/g, '').trim();
            if (credits) parts.push(`<span class="combo-selector-detail-credits"><i class="fas fa-user-circle" aria-hidden="true"></i>${credits}</span>`);
            if (combo.date) parts.push(`<span class="combo-selector-detail-date">${combo.date}</span>`);
            const v = voteMap[num];
            if (v && v.up + v.down > 0) {
                parts.push(`<span class="combo-selector-detail-votes">
                    <span><i class="fas fa-thumbs-up" aria-hidden="true"></i><span class="sr-only">Votes up: </span>${v.up}</span>
                    <span><i class="fas fa-thumbs-down" aria-hidden="true"></i><span class="sr-only">Votes down: </span>${v.down}</span>
                </span>`);
            }
            detail.querySelector('.combo-selector-detail-meta').innerHTML = parts.join('');
        };
        const showLegacyNote = (num) => {
            const note = document.getElementById(`${selectorId}-legacy-note`);
            const names = legacyCards[num];
            note.hidden = !names;
            if (names) note.querySelector('.combo-selector-legacy-cards').textContent = listNames(names);
        };

        const textEl = detail.querySelector('.combo-selector-detail-text');
        const moreEl = detail.querySelector('.combo-selector-detail-more');
        const groupsEl = root.querySelector('.combo-selector-groups');
        let expanded = false;
        // Set by fitPanel: the height the panel may take beside the tiles, or null when it sits under them.
        let panelRoom = null;

        // Cut a long description to the room there is, so the board starts at the same height for every combo.
        const fitText = () => {
            const paragraphs = Array.from(textEl.children);
            textEl.classList.remove('is-clamped');
            paragraphs.forEach(p => { p.hidden = false; });
            moreEl.hidden = true;
            if (!paragraphs.length || !textEl.offsetHeight) return;

            const line = parseFloat(getComputedStyle(textEl).lineHeight);
            const panelHeight = detail.offsetHeight;
            // Under the tiles, or without tiles: a fixed number of lines
            const room = panelRoom ? panelRoom - (panelHeight - textEl.offsetHeight) : line * (tiles.length > 1 ? 6 : 8);
            if (textEl.offsetHeight <= room + 1) return;

            moreEl.hidden = false;
            moreEl.textContent = expanded ? 'Show less' : 'Read more';
            moreEl.setAttribute('aria-expanded', String(expanded));
            if (expanded) return;

            const buttonHeight = panelRoom ? detail.offsetHeight - panelHeight : line * 2;
            const lines = Math.max(4, Math.floor((room - buttonHeight) / line + 0.05));
            // Stop after a whole paragraph when the next one would only get a line of its own.
            const top = textEl.getBoundingClientRect().top;
            const space = p => lines * line - (p.getBoundingClientRect().bottom - top);
            const last = paragraphs.filter(p => space(p) > -1).pop();
            if (last && space(last) < line * 2) {
                paragraphs.slice(paragraphs.indexOf(last) + 1).forEach(p => { p.hidden = true; });
            } else {
                textEl.style.setProperty('--lines', lines);
                textEl.classList.add('is-clamped');
            }
        };

        const fillPanel = (num) => {
            const combo = combos[`combo${num}`];
            detail.querySelector('.combo-selector-detail-title').textContent = combo.title || `Combo #${num}`;
            showMeta(num);
            showLegacyNote(num);
            const paragraphs = ComboGuide.parseMarkdownLinks(combo.description || '', colors.heading)
                .split(/(?:<br\s*\/?>\s*){2,}/i).filter(p => p.trim());
            textEl.hidden = !paragraphs.length;
            textEl.innerHTML = paragraphs.map(p => `<p>${p}</p>`).join('');
            detail.classList.add('is-measuring');
            fitText();
            const height = detail.offsetHeight;
            detail.classList.remove('is-measuring');
            return height;
        };

        // Puts the panel beside the tiles where it fits, measures the room there, then draws the chosen combo's panel. Runs again whenever the
        // picker's width changes, which includes the moment a closed tab opens (a hidden picker has no size).
        const fitPanel = () => {
            const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
            const beside = !!groupsEl && root.clientWidth >= 42 * rem;
            const columns = root.clientWidth >= 58 * rem ? 2 : 1;
            const topEl = detail.parentElement;
            topEl.classList.toggle('is-beside', beside);
            topEl.classList.toggle('is-rows', beside && (tiles.length > 3 || columns === 1));
            topEl.classList.toggle('is-narrow', columns === 1);
            detail.style.minHeight = '';
            panelRoom = null;
            if (beside) {
                groupsEl.style.setProperty('--columns', columns);
                groupsEl.style.setProperty('--row', `${ComboSelector.rowHeight(groups.map(g => g.tiles.length), showLabels, columns)}px`);
                const bottom = Math.max(...Array.from(groupsEl.children, g => g.getBoundingClientRect().bottom));
                const tilesHeight = bottom - groupsEl.getBoundingClientRect().top + parseFloat(getComputedStyle(groupsEl).paddingBottom);
                panelRoom = Math.max(tilesHeight, ComboSelector.PANEL_HEIGHT);
                if (tilesHeight < panelRoom - 1) {
                    // The text can be taller than the tiles: keep the height of the longest one for all of them.
                    const shown = expanded;
                    expanded = false;
                    const tallest = Math.max(...tiles.map(t => fillPanel(t.num)));
                    expanded = shown;
                    detail.style.minHeight = `${Math.min(tallest, panelRoom)}px`;
                }
            }
            fillPanel(root.dataset.value);
        };

        const selectCombo = (num) => {
            if (!combos[`combo${num}`]) return;
            root.dataset.value = num;
            optionEls.forEach(opt => opt.setAttribute('aria-pressed', String(opt.dataset.value === num)));
            expanded = false;
            fillPanel(num);
            if (onChangeCallback) onChangeCallback(num);
        };

        moreEl.addEventListener('click', () => {
            expanded = !expanded;
            fillPanel(root.dataset.value);
            // Measuring hides the button for a moment, which drops the keyboard focus.
            moreEl.focus({ preventScroll: true });
        });

        let picked = false;
        root.addEventListener('pointerdown', () => { if (typeof ComboSounds !== 'undefined') ComboSounds.warmUp(); }, { once: true });
        optionEls.forEach(opt => opt.addEventListener('click', event => {
            picked = true;
            // The new hand being dealt (see DuelSimulator.dealCards); not when this combo is already open
            if (opt.dataset.value !== root.dataset.value && typeof ComboSounds !== 'undefined') ComboSounds.play('deal');
            selectCombo(opt.dataset.value);
            // On a phone the tiles can fill the screen: bring the chosen combo into view. Only for a reader's own
            // click; a page's "Play line N" button does its own scrolling.
            if (event.isTrusted && detail.getBoundingClientRect().top > window.innerHeight - 120) {
                const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                detail.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
            }
        }));

        const wanted = combos[`combo${defaultCombo}`] ? String(defaultCombo) : null;
        const inOrder = groups.flatMap(g => g.tiles.map(t => t.num));
        selectCombo(wanted || inOrder[0]);
        fitPanel();
        if ('ResizeObserver' in window) {
            let width = root.clientWidth;
            new ResizeObserver(() => {
                if (root.clientWidth === width) return;
                width = root.clientWidth;
                fitPanel();
            }).observe(root);
        }
        // The page's own fonts can arrive after the first measurement.
        if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(fitPanel);

        if (tiles.length > 1) ComboSelector.loadArt(root, tiles, selectorId);

        if (votesPromise) {
            votesPromise.then(({ byId }) => {
                if (!byId) return;
                tiles.forEach(({ num }) => {
                    const votes = byId[`${options.archetypeSlug}-combo${num}`];
                    if (votes) voteMap[num] = votes;
                });
                fitPanel();
            }).catch(err => console.error('[ComboSelector] Failed to load votes:', err));
        }
        // The reader voted under the board (castStaticVote): the count is shown here.
        document.addEventListener('combo-voted', ({ detail: vote }) => {
            const tile = tiles.find(({ num }) => `${options.archetypeSlug}-combo${num}` === vote.comboId);
            if (!tile) return;
            voteMap[tile.num] = { up: vote.up, down: vote.down };
            fitPanel();
        });

        ComboSelector.loadForbiddenKeys().then(keys => {
            tiles.forEach(({ num }) => {
                const names = ComboSelector.forbiddenCardsIn(combos[`combo${num}`], keys);
                if (names.length) legacyCards[num] = names;
            });
            // Nobody chose this line yet: open on one that can still be played, if there is one.
            const playable = inOrder.find(num => !legacyCards[num]);
            if (!picked && !wanted && legacyCards[root.dataset.value] && playable) selectCombo(playable);
            if (Object.keys(legacyCards).length) fitPanel();
        }).catch(err => console.error('[ComboSelector] Failed to load the banlist:', err));

        return root;
    }

    /** Fill the tiles' art once the picker is near the screen; a lab in a closed tab costs nothing until it opens. */
    static loadArt(root, tiles, selectorId) {
        if (!window.CardLoader || typeof window.CardLoader.getCardCroppedImageUrl !== 'function') return;
        const load = () => {
            const urls = {};
            tiles.forEach(tile => tile.cards.forEach((name, side) => {
                urls[name] = urls[name] || window.CardLoader.getCardCroppedImageUrl(name);
                urls[name].then(url => {
                    const art = document.querySelector(`#${selectorId}-option-${tile.num} .combo-selector-art`);
                    if (!url || !art) return;
                    const img = document.createElement('img');
                    img.alt = '';
                    img.dataset.side = side;
                    img.src = url;
                    art.appendChild(img);
                }).catch(() => { /* the tile keeps its plain background */ });
            }));
        };
        if (!('IntersectionObserver' in window)) { load(); return; }
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(e => e.isIntersecting)) return;
            observer.disconnect();
            load();
        }, { rootMargin: '400px' });
        observer.observe(root);
    }

    static setTheme(theme) {
        const root = document.documentElement;

        console.log('[ComboSelector] Applying theme:', theme);

        // Set accent/primary colors
        if (theme.accentColor) {
            root.style.setProperty('--combo-accent', theme.accentColor);
            root.style.setProperty('--combo-selector-focus-border', theme.accentColor);
            root.style.setProperty('--primary-color', theme.accentColor);
            root.style.setProperty('--combo-selector-border', theme.accentColor);
            root.style.setProperty('--combo-selector-label-color', theme.accentColor);

            // Set arrow color (needs to be URL-encoded for SVG)
            const arrowColor = theme.accentColor.replace('#', '%23');
            root.style.setProperty('--combo-selector-arrow-color', arrowColor);

            // Create focus ring color with opacity
            const accentRgb = theme.accentColor.match(/\d+/g);
            if (accentRgb && accentRgb.length >= 3) {
                root.style.setProperty('--combo-selector-focus-ring', `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.5)`);
            } else if (theme.accentColor.startsWith('#')) {
                // Convert hex to rgba
                const hex = theme.accentColor.replace('#', '');
                const r = parseInt(hex.substr(0, 2), 16);
                const g = parseInt(hex.substr(2, 2), 16);
                const b = parseInt(hex.substr(4, 2), 16);
                root.style.setProperty('--combo-selector-focus-ring', `rgba(${r}, ${g}, ${b}, 0.5)`);
            }
        }

        // Set background colors
        if (theme.backgroundColor) {
            root.style.setProperty('--combo-selector-bg', theme.backgroundColor);
        }

        // Set text color
        if (theme.textColor) {
            root.style.setProperty('--combo-selector-text', theme.textColor);
            root.style.setProperty('--combo-selector-option-text', theme.textColor);
        }

        // Set hover background (slightly more opaque than base)
        if (theme.backgroundColor) {
            const bgMatch = theme.backgroundColor.match(/rgba?\(([^)]+)\)/);
            if (bgMatch) {
                const parts = bgMatch[1].split(',').map(p => p.trim());
                if (parts.length === 4) {
                    // Increase opacity for hover
                    const newOpacity = Math.min(parseFloat(parts[3]) + 0.2, 1);
                    root.style.setProperty('--combo-selector-hover-bg', `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${newOpacity})`);
                }
            }
        }

        // Set option background
        if (theme.cardBg) {
            root.style.setProperty('--combo-selector-option-bg', theme.cardBg);
        }

        // Set gradient colors for options
        if (theme.secondaryColor && theme.accentColor) {
            root.style.setProperty('--combo-selector-option-gradient-start', theme.secondaryColor);
            root.style.setProperty('--combo-selector-option-gradient-end', theme.accentColor);
        } else if (theme.accentColor) {
            root.style.setProperty('--combo-selector-option-gradient-start', theme.accentColor);
            root.style.setProperty('--combo-selector-option-gradient-end', theme.accentColor);
        }

        console.log('[ComboSelector] Theme applied successfully');
    }

    static inferTheme() {
        const getStyle = (el, prop) => window.getComputedStyle(el).getPropertyValue(prop);
        const bodyBg = getStyle(document.body, 'background-color');
        const root = document.documentElement;

        console.log('[ComboSelector] Inferring theme... Page title:', document.title);
        console.log('[ComboSelector] Body background:', bodyBg);

        // 1. Explicit Archetype Detection

        // A-to-Z Theme (Golden Yellow)
        if (document.title.toLowerCase().includes('a-to-z') || bodyBg.includes('10, 14, 26')) {
            console.log('[ComboSelector] Detected A-to-Z theme');
            return {
                accentColor: '#facc15', // Golden Yellow
                secondaryColor: '#fbbf24', // Amber-400
                isDarkMode: true,
                backgroundColor: 'rgba(22, 30, 45, 0.95)', // Dark Blue-Gray
                cardBg: 'rgba(32, 42, 58, 0.8)',
                textColor: '#d1d5db'
            };
        }

        // Kewl Tune Theme (Neon Pink/Cyan)
        if (document.title.toLowerCase().includes('kewl tune') || bodyBg.includes('kewl')) {
            return {
                accentColor: '#ff00ff', // Neon Pink
                secondaryColor: '#00ffff', // Neon Cyan
                isDarkMode: true,
                backgroundColor: 'rgba(20, 20, 30, 0.8)', // Dark background
                cardBg: 'rgba(0, 0, 0, 0.5)',
                textColor: '#ffffff'
            };
        }

        // Yummy Theme (Purple/Pink)
        if (bodyBg.includes('26, 17, 42') || bodyBg.includes('#1a112a') ||
            getStyle(document.body, 'border-color').includes('236, 72, 153') || // Pink-500
            document.querySelector('.text-pink-500') ||
            document.title.toLowerCase().includes('yummy')) {
            return {
                accentColor: '#ec4899', // Pink-500
                secondaryColor: '#a855f7', // Purple-500
                isDarkMode: true,
                backgroundColor: 'rgba(88, 28, 135, 0.5)', // Deep Purple
                cardBg: 'rgba(26, 17, 42, 0.8)',
                textColor: '#fdf2f8'
            };
        }

        // Blue-Eyes Theme (Cyan/Blue)
        if (document.title.toLowerCase().includes('blue-eyes') || bodyBg.includes('12, 21, 36')) {
            return {
                accentColor: '#38bdf8', // Sky-400
                isDarkMode: true,
                backgroundColor: 'rgba(30, 41, 59, 0.6)',
                cardBg: '#1e293b',
                textColor: '#f0f9ff'
            };
        }

        // Mermail Theme (Cyan/Blue)
        if (document.title.toLowerCase().includes('mermail') || bodyBg.includes('3, 12, 20')) {
            return {
                accentColor: '#38bdf8', // Sky-400
                secondaryColor: '#0ea5e9', // Sky-500
                isDarkMode: true,
                backgroundColor: 'rgba(11, 26, 42, 0.95)',
                cardBg: 'rgba(11, 26, 42, 0.95)',
                textColor: '#e0f2fe'
            };
        }

        // 2. Enhanced Generic Scanner (Fallback)
        // First check CSS variables
        let accentColor = getComputedStyle(root).getPropertyValue('--accent-color') ||
            getComputedStyle(root).getPropertyValue('--primary-color');

        // Check for .text-accent class elements
        if (!accentColor || !accentColor.trim()) {
            const accentElements = document.querySelectorAll('.text-accent, strong.text-accent');
            for (const el of accentElements) {
                const color = getStyle(el, 'color');
                if (color && color !== 'rgb(0, 0, 0)' && color !== 'rgb(255, 255, 255)') {
                    accentColor = color;
                    break;
                }
            }
        }

        // Check headers for colorful text
        if (!accentColor || !accentColor.trim()) {
            const headers = document.querySelectorAll('h1, h2, h3, h4');
            for (const h of headers) {
                const color = getStyle(h, 'color');
                const rgb = color.match(/\d+/g);
                // Look for non-grayscale colors (where RGB values differ significantly)
                if (rgb && (Math.abs(rgb[0] - rgb[1]) > 30 || Math.abs(rgb[1] - rgb[2]) > 30 || Math.abs(rgb[0] - rgb[2]) > 30)) {
                    accentColor = color;
                    break;
                }
            }
        }

        // Check .card elements for border colors
        if (!accentColor || !accentColor.trim()) {
            const cards = document.querySelectorAll('.card, .card-panel');
            for (const card of cards) {
                const borderColor = getStyle(card, 'border-left-color') || getStyle(card, 'border-color');
                const rgb = borderColor.match(/\d+/g);
                if (rgb && (Math.abs(rgb[0] - rgb[1]) > 30 || Math.abs(rgb[1] - rgb[2]) > 30)) {
                    accentColor = borderColor;
                    break;
                }
            }
        }

        if (!accentColor || !accentColor.trim()) accentColor = '#60a5fa'; // Blue-400 fallback

        const rgb = bodyBg.match(/\d+/g);
        const isDarkMode = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : true;

        // Detect card background color from existing .card elements
        let cardBg = isDarkMode ? 'rgba(0, 0, 0, 0.2)' : '#ffffff';
        const existingCard = document.querySelector('.card, .card-panel');
        if (existingCard) {
            const cardBgColor = getStyle(existingCard, 'background-color');
            if (cardBgColor && cardBgColor !== 'rgba(0, 0, 0, 0)') {
                cardBg = cardBgColor;
            }
        }

        return {
            accentColor: accentColor.trim(),
            isDarkMode: isDarkMode,
            backgroundColor: isDarkMode ? 'rgba(30, 41, 59, 0.6)' : 'rgba(255, 255, 255, 0.8)',
            cardBg: cardBg,
            textColor: isDarkMode ? '#f3f4f6' : '#1f2937'
        };
    }
}

/**
 * ComboGuide Module
 * Dynamically renders each combo's board and, under it, its step-by-step guide, using the inferred page theme.
 * What the combo does (title, credit, description) is in ComboSelector's panel, above the board.
 * Uses CardLoader to handle image fetching and popups.
 */
class ComboGuide {
    static render(containerId, comboData, archetypeSlug, votesPromise = null, idPrefix = '') {
        const container = document.getElementById(containerId);
        if (!container) return;

        // 1. Get Smart Theme
        const theme = ComboSelector.inferTheme();
        ComboSelector.injectStyles();
        const accent = theme.accentColor;
        const textMain = theme.textColor;

        // 2. Clear & Setup
        container.innerHTML = '';
        const combos = comboData.combos || {};
        const imageMap = {};
        const comboIds = [];

        Object.keys(combos).forEach((key, comboIndex) => {
            const combo = combos[key];
            const normalizedKey = key.replace('combo', '');
            const comboId = `${archetypeSlug}-${key}`;
            comboIds.push(comboId);

            const comboSection = document.createElement('div');
            comboSection.id = `${idPrefix}combo-${normalizedKey}-content`;
            comboSection.className = 'combo-content hidden flex flex-col gap-6';
            if (comboIndex === 0) comboSection.classList.remove('hidden');

            const cardNameMap = {};
            if (combo.cards) combo.cards.forEach(c => cardNameMap[c.id] = c.name);
            // A v2 replay's steps also name the opponent's cards, which have no token.
            if (combo._v2) Object.assign(cardNameMap, combo._v2.names);
            // Tokens are just "Token" by name, so their step art comes by passcode, as on the board.
            const tokenCodeMap = {};
            if (combo.cards) combo.cards.forEach(c => { if (c.isToken && c.code) tokenCodeMap[c.id] = c.code; });

            // ---------------------------------------------
            // PART 1: SIMULATOR (First)
            // ---------------------------------------------
            const simDiv = document.createElement('div');
            simDiv.id = `${idPrefix}duel-simulator-${key}`;
            simDiv.className = 'w-full mb-2';
            comboSection.appendChild(simDiv);

            // ---------------------------------------------
            // PART 2: COLLAPSIBLE STEP-BY-STEP GUIDE (Second)
            // ---------------------------------------------
            const guideContainer = document.createElement('div');
            guideContainer.className = 'rounded-2xl border shadow-lg overflow-hidden backdrop-blur-sm';
            guideContainer.style.backgroundColor = theme.backgroundColor;
            guideContainer.style.borderColor = ComboSelector.colorWithAlpha(accent, 0.4);

            // --- TOGGLE BAR ---
            const header = document.createElement('button');
            header.type = 'button';
            header.className = 'combo-guide-toggle';
            header.style.color = textMain;
            header.setAttribute('aria-expanded', 'false');
            header.setAttribute('aria-controls', `${idPrefix}guide-steps-${key}`);
            header.innerHTML = `
                <i class="fas fa-book-open" style="color: ${accent}" aria-hidden="true"></i>
                <span>Step-by-step guide</span>
                <span class="combo-guide-count"></span>
                <i class="fas fa-chevron-down combo-guide-chevron" aria-hidden="true"></i>
            `;
            const setGuideOpen = (open) => {
                stepsWrapper.classList.toggle('hidden', !open);
                header.setAttribute('aria-expanded', String(open));
            };
            header.addEventListener('click', () => setGuideOpen(stepsWrapper.classList.contains('hidden')));
            guideContainer.appendChild(header);

            // --- STEPS CONTAINER ---
            const stepsWrapper = document.createElement('div');
            stepsWrapper.id = `${idPrefix}guide-steps-${key}`;
            stepsWrapper.className = `pt-6 px-6 pb-6 md:px-8 md:pb-8 flex flex-col gap-8 hidden`;
            stepsWrapper.style.backgroundColor = theme.isDarkMode ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.4)';
            guideContainer.appendChild(stepsWrapper);

            // --- VOTE BAR ---
            const voteBarDiv = document.createElement('div');
            voteBarDiv.innerHTML = this.voteBarHtml(comboId, accent, textMain, theme.isDarkMode, combo.title);
            guideContainer.appendChild(voteBarDiv.firstElementChild);

            let stepNum = 0;
            if (combo.steps) {
                combo.steps.forEach((step, stepIndex) => {
                    // v2 replay steps: turn and phase markers are headings, not steps,
                    // and a phase nothing happens in is left out.
                    const v2Step = step._v2;
                    if (v2Step && v2Step.kind === 'marker') {
                        if (!v2Step.empty) stepsWrapper.appendChild(this.markerDivider(v2MarkerText(step), accent, step.type === 'turn'));
                        return;
                    }
                    stepNum++;
                    const isOpponentStep = !!v2Step && v2Step.kind === 'opponent';
                    const badgeColor = isOpponentStep ? '#ef4444' : accent;
                    const badgeText = `STEP ${stepNum}`
                        + (isOpponentStep ? ' · OPPONENT' : '')
                        + this.chainBadge(v2Step);

                    // Resolve primary card for this step (handle single card or multiple actions)
                    let primaryCardId = step.card;
                    if (!primaryCardId && step.actions && step.actions.length > 0) {
                        primaryCardId = step.actions[0].card;
                    }

                    const cardName = cardNameMap[primaryCardId] || primaryCardId || "Unknown Card";
                    // Names can hold quotes (Therion "King" Regulus): escape them for attributes,
                    // and let the click handler read the name back from data-card-name.
                    const cardNameAttr = String(cardName).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
                        .replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    const imgId = `${idPrefix}combo-${key}-step-${stepNum}-img`;

                    // Collect cards for batch loading via CardLoader
                    const tokenCode = tokenCodeMap[primaryCardId];
                    if (cardName && !tokenCode) imageMap[imgId] = cardName;

                    // 1. Use customText if available, otherwise use auto-generated text
                    let displayText = step.customText || step.text;

                    // 2. Expand Jargon (SS -> Special Summon) only if using auto-generated text
                    if (!step.customText) {
                        displayText = this.formatForBeginners(displayText);
                    }

                    // 3. Highlight Cards
                    const highlightedText = this.highlightKeywords(displayText, cardNameMap, accent, theme.isDarkMode);

                    const stepCard = document.createElement('div');
                    stepCard.className = 'relative group';

                    stepCard.innerHTML = `
                        <div class="
                            flex flex-col md:flex-row items-center gap-6 
                            p-5 rounded-xl border shadow-sm
                            transition-all duration-300 hover:shadow-md
                            relative overflow-hidden
                        " style="
                            background-color: ${theme.cardBg};
                            border-color: ${badgeColor}40;
                        ">
                            <div class="absolute top-0 left-0 px-3 py-1 rounded-br-lg text-[10px] font-bold tracking-widest z-10 shadow-sm"
                                 style="background: ${badgeColor}; color: ${theme.isDarkMode && !isOpponentStep ? '#000' : '#fff'};">
                                ${badgeText}
                            </div>

                            <div id="${imgId}" 
                                 class="relative flex-shrink-0 w-24 h-36 md:w-28 md:h-40 rounded-lg overflow-hidden cursor-pointer shadow-md border mt-3 md:mt-0 transition-transform duration-300 group-hover:scale-105"
                                 style="border-color: ${accent};"
                                 ${tokenCode ? '' : `data-card-name="${cardNameAttr}" onclick="if(window.CardLoader) window.CardLoader.showPopup(event, this.dataset.cardName)"`}>
                                ${tokenCode
                                    ? `<img src="https://images.ygoprodeck.com/images/cards/${tokenCode}.jpg" alt="${cardNameAttr}" loading="lazy" class="w-full h-full object-cover">`
                                    : `<div class="w-full h-full flex items-center justify-center opacity-50 bg-black">
                                    <i class="fas fa-spinner fa-spin" style="color: ${accent}"></i>
                                </div>`}
                            </div>

                            <div class="flex-grow text-center md:text-left">
                                <p class="text-base md:text-lg leading-relaxed font-medium" style="color: ${textMain}">
                                    ${highlightedText}
                                </p>
                            </div>
                        </div>
                    `;
                    stepsWrapper.appendChild(stepCard);

                    // Arrow (none into a v2 turn/phase heading)
                    const nextStep = combo.steps[stepIndex + 1];
                    if (nextStep && !(nextStep._v2 && nextStep._v2.kind === 'marker')) {
                        const arrow = document.createElement('div');
                        arrow.className = 'flex justify-center -my-3 opacity-30';
                        arrow.innerHTML = `<i class="fas fa-arrow-down text-xl" style="color: ${accent}"></i>`;
                        stepsWrapper.appendChild(arrow);
                    }
                });
            }

            header.querySelector('.combo-guide-count').textContent = stepNum ? `${stepNum} step${stepNum === 1 ? '' : 's'}` : '';

            // Fixed collapse button — lives on document.body to escape overflow:hidden
            const fixedCollapseBtn = document.createElement('button');
            // Set each style individually to avoid any cssText parsing failures
            Object.assign(fixedCollapseBtn.style, {
                position: 'fixed',
                bottom: '28px',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: '9999',
                display: 'none',
                alignItems: 'center',
                gap: '0.5rem',
                background: 'rgba(8,6,20,0.94)',
                border: '1px solid rgba(255,255,255,0.2)',
                color: '#ffffff',
                fontSize: '0.875rem',
                fontWeight: '700',
                padding: '0.6rem 1.4rem',
                borderRadius: '999px',
                cursor: 'pointer',
                fontFamily: 'inherit',
                backdropFilter: 'blur(14px)',
                boxShadow: '0 4px 24px rgba(0,0,0,0.7), 0 0 0 1px rgba(255,255,255,0.06)',
                transition: 'transform 0.15s, box-shadow 0.15s',
                whiteSpace: 'nowrap',
            });
            fixedCollapseBtn.innerHTML = '<i class="fas fa-chevron-up" style="font-size:0.7rem;"></i>&nbsp;Collapse combo';
            fixedCollapseBtn.onmouseenter = () => {
                fixedCollapseBtn.style.transform = 'translateX(-50%) translateY(-2px)';
                fixedCollapseBtn.style.boxShadow = '0 6px 28px rgba(0,0,0,0.8), 0 0 0 1px rgba(255,255,255,0.1)';
            };
            fixedCollapseBtn.onmouseleave = () => {
                fixedCollapseBtn.style.transform = 'translateX(-50%)';
                fixedCollapseBtn.style.boxShadow = '0 4px 24px rgba(0,0,0,0.7), 0 0 0 1px rgba(255,255,255,0.06)';
            };
            fixedCollapseBtn.onclick = () => {
                // Capture header position before the page shrinks
                const headerTop = header.getBoundingClientRect().top + window.pageYOffset;
                setGuideOpen(false);
                fixedCollapseBtn.style.display = 'none';
                window.scrollTo({ top: headerTop });
            };
            document.body.appendChild(fixedCollapseBtn);

            function syncCollapseBtn() {
                const stepsOpen = !stepsWrapper.classList.contains('hidden');
                const headerGone = header.getBoundingClientRect().bottom < 0;
                console.log('[CollapseBtn] stepsOpen:', stepsOpen, 'headerGone:', headerGone);
                fixedCollapseBtn.style.display = (stepsOpen && headerGone) ? 'inline-flex' : 'none';
            }

            window.addEventListener('scroll', syncCollapseBtn, { passive: true });
            document.addEventListener('scroll', syncCollapseBtn, { passive: true });
            // Re-check after header click (toggle open/close)
            header.addEventListener('click', () => setTimeout(syncCollapseBtn, 0));
            // Initial check in case the combo loads while page is already scrolled
            setTimeout(syncCollapseBtn, 500);

            comboSection.appendChild(guideContainer);

            container.appendChild(comboSection);
        });

        // --- UPLOAD YOUR OWN REPLAY CTA ---
        // These combos are curated/hand-authored; make it obvious there's a
        // way to contribute your own rather than leaving that undiscoverable.
        const uploadCta = document.createElement('div');
        uploadCta.style.cssText = `padding:1rem 0.5rem 0; text-align:center; font-size:0.82rem; color:${textMain}; opacity:0.85;`;
        const ctaUrl = `../pages/Replay-Analyzer.html?archetype=${encodeURIComponent(archetypeSlug || '')}&action=combo`;
        uploadCta.innerHTML = `<i class="fas fa-upload" style="margin-right:0.45rem;"></i>Got a replay of your own?
            <a href="${ctaUrl}" style="color:${accent}; font-weight:600; text-decoration:none;">Upload it and share your combo guide &rarr;</a>`;
        container.appendChild(uploadCta);

        // Defer card loading to existing CardLoader
        if (window.CardLoader) {
            setTimeout(() => window.CardLoader.loadCards(imageMap), 100);
        }

        // Patch the (initially disabled/loading) vote bars once the shared
        // vote fetch resolves. Falls back to fetching directly if this guide
        // is ever rendered standalone without a pre-started promise.
        if (comboIds.length) {
            (votesPromise || fetchStaticComboVotes(comboIds)).then(({ enabled, byId }) => {
                comboIds.forEach(comboId => {
                    const v = byId?.[comboId];
                    ComboGuide._applyVoteState(comboId, v?.up ?? 0, v?.down ?? 0, v?.userVote ?? 0, !!enabled);
                });
            }).catch(err => console.error('[ComboGuide] Failed to load votes:', err));
        }
    }

    /**
     * Vote bar HTML for a single combo, keyed by its derived comboId
     * (`${archetypeSlug}-${comboKey}`). Starts disabled/loading; the caller's
     * votesPromise patches in the reader's own vote and the enabled state
     * once Supabase responds (see ComboGuide.render and _applyVoteState).
     * The count itself is in ComboSelector's panel, next to the title.
     *
     * Ends with a "Suggest an improvement" link: a vote says a line is off,
     * the page's suggestion form (CardLoader.openSuggestionForm, opened right
     * under this bar) says how. No sign-in needed for that one.
     */
    static voteBarHtml(comboId, accent, textMain, isDark, comboTitle) {
        // Titles are plain text; escape them for the attribute.
        const context = `Combo guide: ${comboTitle || comboId}`
            .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `
            <div data-suggest-anchor style="color:${textMain}; padding:0.75rem 1.25rem; display:flex; align-items:center; gap:0.85rem; flex-wrap:wrap;
                        border-top:1px solid ${ComboSelector.colorWithAlpha(accent, 0.3)}; background-color: ${isDark ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.4)'};">
                <span style="font-size:0.78rem; color:${textMain}; opacity:0.75; flex-shrink:0;">Was this guide helpful?</span>
                <div style="display:flex; align-items:center; gap:0.5rem;">
                    <button id="static-vote-up-${comboId}" data-active="0" disabled title="Log in to vote"
                            onclick="castStaticVote('${comboId}', 1)"
                            style="display:inline-flex; align-items:center; gap:0.4rem; padding:0.4rem 0.9rem; border-radius:0.5rem;
                                   background:rgba(127,127,127,0.14); border:1px solid rgba(127,127,127,0.4); color:inherit;
                                   font-size:0.82rem; font-weight:600; cursor:default; font-family:inherit; transition:all 0.15s;">
                        <i class="fas fa-thumbs-up" style="font-size:0.8rem;"></i> Yes
                    </button>
                    <button id="static-vote-down-${comboId}" data-active="0" disabled title="Log in to vote"
                            onclick="castStaticVote('${comboId}', -1)"
                            style="display:inline-flex; align-items:center; gap:0.4rem; padding:0.4rem 0.9rem; border-radius:0.5rem;
                                   background:rgba(127,127,127,0.14); border:1px solid rgba(127,127,127,0.4); color:inherit;
                                   font-size:0.82rem; font-weight:600; cursor:default; font-family:inherit; transition:all 0.15s;">
                        <i class="fas fa-thumbs-down" style="font-size:0.8rem;"></i> No
                    </button>
                </div>
                <span id="static-vote-login-${comboId}" style="display:inline-flex; align-items:center; gap:0.5rem;">
                    <span style="font-size:0.72rem; color:${textMain}; opacity:0.6;">Log in to vote:</span>
                    <button onclick="window.Auth && window.Auth.signInWithDiscord()" title="Log in with Discord"
                            style="display:inline-flex; align-items:center; justify-content:center; width:1.85rem; height:1.85rem;
                                   border-radius:50%; background:#5865F2; border:1px solid rgba(255,255,255,0.2);
                                   color:#fff; font-size:0.82rem; cursor:pointer; font-family:inherit; transition:box-shadow 0.15s;"
                            onmouseover="this.style.boxShadow='0 0 10px rgba(88,101,242,0.7)'"
                            onmouseout="this.style.boxShadow='none'">
                        <i class="fab fa-discord"></i>
                    </button>
                    <button onclick="window.Auth && window.Auth.signInWithGoogle()" title="Log in with Google"
                            style="display:inline-flex; align-items:center; justify-content:center; width:1.85rem; height:1.85rem;
                                   border-radius:50%; background:#4285F4; border:1px solid rgba(255,255,255,0.2);
                                   color:#fff; font-size:0.78rem; cursor:pointer; font-family:inherit; transition:box-shadow 0.15s;"
                            onmouseover="this.style.boxShadow='0 0 10px rgba(66,133,244,0.7)'"
                            onmouseout="this.style.boxShadow='none'">
                        <i class="fab fa-google"></i>
                    </button>
                </span>
                <button type="button" data-suggest="${context}"
                        style="margin-left:auto; display:inline-flex; align-items:center; gap:0.4rem; padding:0.25rem 0;
                               background:none; border:none; color:${accent}; font-size:0.78rem; font-weight:600;
                               cursor:pointer; font-family:inherit;"
                        onmouseover="this.style.textDecoration='underline'"
                        onmouseout="this.style.textDecoration='none'">
                    <i class="fas fa-edit" style="font-size:0.72rem;"></i> Suggest an improvement
                </button>
            </div>`;
    }

    /**
     * Sync a vote bar's DOM to the reader's vote and enabled state; the counts are kept on it for castStaticVote.
     */
    static _applyVoteState(comboId, up, down, userVote, enabled) {
        const upBtn = document.getElementById(`static-vote-up-${comboId}`);
        const downBtn = document.getElementById(`static-vote-down-${comboId}`);
        const loginEl = document.getElementById(`static-vote-login-${comboId}`);
        if (!upBtn || !downBtn) return;

        upBtn.dataset.count = up;
        downBtn.dataset.count = down;
        if (loginEl) loginEl.style.display = enabled ? 'none' : 'inline-flex';

        [[upBtn, 1], [downBtn, -1]].forEach(([btn, val]) => {
            const active = userVote === val;
            btn.dataset.active = active ? '1' : '0';
            btn.disabled = !enabled;
            btn.title = enabled ? '' : 'Log in to vote';
            btn.style.cursor = enabled ? 'pointer' : 'default';
            btn.style.background = active ? (val === 1 ? 'rgba(34,197,94,0.2)' : 'rgba(239,68,68,0.2)') : 'rgba(127,127,127,0.14)';
            btn.style.borderColor = active ? (val === 1 ? 'rgba(34,197,94,0.5)' : 'rgba(239,68,68,0.5)') : 'rgba(127,127,127,0.4)';
            btn.style.color = active ? (val === 1 ? '#4ade80' : '#f87171') : 'inherit';
        });
    }

    /**
     * Turn or phase heading between the steps of a v2 replay combo.
     */
    /** What a v2 step is to a chain of two or more links, for its badge. */
    static chainBadge(v2Step) {
        if (!v2Step) return '';
        const { frame, chainLink, chainSize } = v2Step;
        // Exports from before `causedBy` only number the activations
        if (!frame) return chainSize > 1 ? ` · CHAIN LINK ${chainLink}` : '';
        return {
            activate: ` · CHAIN LINK ${frame.link}`,
            cost: ` · COST OF CHAIN LINK ${frame.link}`,
            effect: ` · CHAIN LINK ${frame.link} RESOLVES`,
        }[frame.as] || '';
    }

    static markerDivider(text, accent, isTurn) {
        const el = document.createElement('div');
        el.style.cssText = `display:flex; align-items:center; gap:0.75rem; color:${accent}; margin:${isTurn ? '0.5rem' : '-0.5rem'} 0 -0.5rem;`;
        const rule = `<span style="flex:1; height:1px; background:${accent}40;"></span>`;
        const label = document.createElement('span');
        label.style.cssText = `font-size:${isTurn ? '0.8rem' : '0.68rem'}; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; opacity:${isTurn ? 1 : 0.75};`;
        label.textContent = text;
        el.innerHTML = rule;
        el.appendChild(label);
        el.insertAdjacentHTML('beforeend', rule);
        return el;
    }

    /**
     * Replaces competitive jargon with beginner-friendly terms
     */
    static formatForBeginners(text) {
        if (!text) return "";
        let t = text;

        const replacements = [
            { regex: /\bGY\b/gi, val: 'Graveyard' },
            { regex: /\bSS\b/gi, val: 'Special Summon' },
            { regex: /\bNS\b/gi, val: 'Normal Summon' },
            { regex: /\bSp\.?\s?Summon\b/gi, val: 'Special Summon' },
            { regex: /\bLP\b/gi, val: 'Life Points' },
            { regex: /\bATK\b/gi, val: 'Attack Points' },
            { regex: /\bDEF\b/gi, val: 'Defense Points' },
            { regex: /\bS\/T\b/gi, val: 'Spell/Trap' },
            { regex: /\bCL(\d+)/gi, val: 'Chain Link $1' },
            // Action Verbs
            { regex: /\bpop\b/gi, val: 'destroy' },
            { regex: /\bmill\b/gi, val: 'send from Deck to Graveyard' },
            { regex: /\bbounce\b/gi, val: 'return to hand' },
            { regex: /\bspin\b/gi, val: 'return to Deck' },
            { regex: /\bsearch\b/gi, val: 'add to your hand' },
            { regex: /\btribute\b/gi, val: 'Tribute' }
        ];

        replacements.forEach(r => {
            t = t.replace(r.regex, r.val);
        });

        // Sentence case fix for the very first letter if needed
        return t.charAt(0).toUpperCase() + t.slice(1);
    }

    /**
     * Parse markdown links and convert them to beautiful HTML anchors with icons
     * @param {string} text - Text containing markdown links
     * @param {string} accentColor - Accent color for styling links
     * @returns {string} Text with HTML links
     */
    static parseMarkdownLinks(text, accentColor) {
        if (!text) return '';

        // Match markdown links: [text](url)
        const markdownLinkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;

        return text.replace(markdownLinkRegex, (match, linkText, url) => {
            // Detect if it's a YouTube link
            const isYouTube = url.includes('youtube.com') || url.includes('youtu.be');
            const icon = isYouTube ? 'fab fa-youtube' : 'fas fa-external-link-alt';

            // Create a beautiful pill-shaped button with icon
            return `<a href="${url}" target="_blank" rel="noopener noreferrer" 
                       class="inline-flex items-center gap-2 px-4 py-2 rounded-full font-semibold text-sm transition-all duration-300 hover:scale-105 hover:shadow-lg no-underline"
                       style="
                           background: linear-gradient(135deg, ${accentColor}20, ${accentColor}40);
                           border: 2px solid ${accentColor};
                           color: ${accentColor};
                           box-shadow: 0 2px 8px ${accentColor}30;
                       "
                       onmouseover="this.style.background='linear-gradient(135deg, ${accentColor}40, ${accentColor}60)'; this.style.boxShadow='0 4px 16px ${accentColor}50';"
                       onmouseout="this.style.background='linear-gradient(135deg, ${accentColor}20, ${accentColor}40)'; this.style.boxShadow='0 2px 8px ${accentColor}30';">
                        <i class="${icon}"></i>
                        <span>${linkText}</span>
                        <i class="fas fa-arrow-right text-xs"></i>
                    </a>`;
        });
    }

    static highlightKeywords(text, nameMap, color, isDark) {
        let processed = text;
        const names = [...new Set(Object.values(nameMap))].sort((a, b) => b.length - a.length);
        const hoverColor = isDark ? '#fff' : '#000';

        names.forEach(name => {
            if (processed.includes(name)) {
                // Escape special regex chars in card names (like parentheses)
                const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const regex = new RegExp(escapedName, 'g');

                processed = processed.replace(regex,
                    `<span class="font-bold border-b border-dotted cursor-help transition-colors" 
                           style="color: ${color}; border-color: ${color}80;"
                           onmouseover="this.style.color='${hoverColor}'" 
                           onmouseout="this.style.color='${color}'">${name}</span>`
                );
            }
        });
        return processed;
    }
}

class DuelSimulator {
    constructor(containerId, comboData, options = {}) {
        this.containerId = containerId;
        this.combos = comboData;
        this.options = (typeof options === 'function') ? { onStepChange: options } : (options || {});
        this.onStepChange = this.options.onStepChange || null;
        this.currentComboId = Object.keys(comboData)[0];
        this.currentStep = 0;
        this.isPlaying = false;
        this.interval = null;
        this.cards = {};
        this.speed = 1200;
        this.resizeObserver = null;
        this.lastEffectCard = null;
        this.lastEffectDesc = null;
        this.equippedTo = {};
        this.fieldMonsterOrder = [];

        // A v2 replay combo is played through replay-v2.js, fetched on first use.
        // If that fails it still plays, unwindowed and with both players' cards.
        // Callers that drive the board right away (jumpToStep) wait on `ready`.
        if (Object.values(comboData).some(isReplayV2Combo) && !window.ReplayV2) {
            this.ready = ensureReplayV2()
                .catch(e => console.warn('[DuelSimulator] Playing a v2 replay combo without replay-v2.js:', e))
                .then(() => this.init());
            return;
        }
        this.init();
        this.ready = Promise.resolve();
    }

    notifyStepChange() {
        if (typeof this.onStepChange === 'function') {
            try { this.onStepChange(this.currentStep); } catch (e) { console.error('onStepChange error', e); }
        }
        const container = document.getElementById(this.containerId);
        if (container) {
            container.dispatchEvent(new CustomEvent('duel-step-change', {
                bubbles: true,
                detail: {
                    step: this.currentStep,
                    totalSteps: (this.combos[this.currentComboId]?.steps || []).length
                }
            }));
        }
    }

    init() {
        const container = document.getElementById(this.containerId);
        if (!container) return;

        // 0. Cut v2 replay combos to the window this board plays: player 0's
        //    first turn unless options.v2Range says otherwise ('all', {start, end}).
        if (window.ReplayV2 && Object.values(this.combos).some(isReplayV2Combo)) {
            const prepared = {};
            Object.entries(this.combos).forEach(([key, combo]) => {
                prepared[key] = ReplayV2.prepareForSimulator(combo, { range: this.options.v2Range });
            });
            this.combos = prepared;
        }

        // 1. Render Board
        this.renderBoard(container);

        // 2. Cache Elements
        this.tokenLayer = container.querySelector('.token-layer');
        this.logEl = container.querySelector('.sim-log');
        this.boardEl = container.querySelector('.duel-board');
        this.playBtn = container.querySelector('.btn-play');
        this.lastEffectPanel = container.querySelector('.sim-last-effect');
        this.lastEffectNameEl = container.querySelector('.sim-last-effect-cardname');
        this.lastEffectTextEl = container.querySelector('.sim-last-effect-text');
        const lastEffectCloseBtn = container.querySelector('.sim-last-effect-close');
        if (lastEffectCloseBtn) {
            lastEffectCloseBtn.addEventListener('click', () => this.clearLastEffect());
        }

        // NOTE: Removed internal createPopup(). Using global CardLoader.showPopup instead.

        if (window.ChainDisplay && Object.values(this.combos).some(c => c._v2 && c._v2.hasChains)) {
            this.chain = this.createChainDisplay();
        }

        // 3. Resize Observer (Keeps cards aligned when tabs change)
        // Optimized to not trigger during scrolling for better performance
        if (window.ResizeObserver) {
            let resizeTimeout;
            let scrollTimeout;
            let isScrolling = false;

            // Detect scrolling to pause resize observer
            const handleScroll = () => {
                isScrolling = true;
                clearTimeout(scrollTimeout);
                scrollTimeout = setTimeout(() => {
                    isScrolling = false;
                    // Reposition once after scrolling stops
                    this.repositionCards();
                }, 150);
            };

            window.addEventListener('scroll', handleScroll, { passive: true });

            let wasShown = false;
            this.resizeObserver = new ResizeObserver(() => {
                const shown = this.boardEl.offsetParent !== null;
                if (shown !== wasShown) {
                    wasShown = shown;
                    // A hidden board has no size, so its cards have no place yet. This runs before the
                    // browser paints: put them there now, or they trail behind the board.
                    if (shown) {
                        this.snapCards();
                        this.dealCards();
                        this.releaseArt();
                    }
                    // Switched away in the middle of a line: don't play on, with sound, out of sight.
                    else {
                        if (this.isPlaying) this.togglePlay();
                        if (this.chain) this.chain.finish();
                    }
                }
                if (shown && !isScrolling) {
                    clearTimeout(resizeTimeout);
                    resizeTimeout = setTimeout(() => this.repositionCards(), 250);
                }
            });
            this.resizeObserver.observe(this.boardEl);
        }

        // 4. Start Loading
        this.loadCombo(this.currentComboId);

        // FIX: Ensure cards are positioned correctly after board is fully rendered.
        setTimeout(() => this.repositionCards(), 50);
        setTimeout(() => this.repositionCards(), 300); // Safety fallback

        // Trigger preload via CardLoader
        this.preloadAllImages();
    }

    async preloadAllImages() {
        if (typeof window.CardLoader === 'undefined') return;
        const names = new Set();
        // Tokens and placeholders aren't looked up by name (see the token art cases), so skip them here too.
        Object.values(this.combos).forEach(c => {
            c.cards.forEach(card => {
                const isPlaceholder = card.isDummy || String(card.id).startsWith('dummy-') || String(card.name).toLowerCase().startsWith('any ');
                if (!(card.isToken && card.code) && !isPlaceholder) names.add(card.name);
            });
            // v2: the opponent's cards have no token, but what they activate still
            // shows its text in the Last Effect panel.
            if (c._v2) c.steps.forEach(s => {
                if (s.type === 'activate' && s._v2.kind === 'opponent' && c._v2.names[s.card]) names.add(c._v2.names[s.card]);
            });
        });
        // Use the robust CardLoader to handle API calls and caching
        window.CardLoader.preloadCards(Array.from(names));
    }

    renderBoard(container) {
        container.classList.add('duel-board-wrapper');
        container.innerHTML = `
            <div class="duel-board">
                <div class="field-grid">
                    <div class="empty-corner top-left"></div>
                    <div class="extra-monster-zones">
                        <div class="zone extra-monster-zone" id="zone-em-left"></div>
                        <div class="zone extra-monster-zone" id="zone-em-right"></div>
                    </div>
                    <!-- Banished Zone takes this spot -->
                    
                    <div class="zone field-zone" id="zone-field"></div>
                    <div class="main-monster-zones">
                        <div class="zone main-monster-zone" id="zone-m1"></div>
                        <div class="zone main-monster-zone" id="zone-m2"></div>
                        <div class="zone main-monster-zone" id="zone-m3"></div>
                        <div class="zone main-monster-zone" id="zone-m4"></div>
                        <div class="zone main-monster-zone" id="zone-m5"></div>
                    </div>
                    <div class="zone banished-zone" id="zone-banish" title="Banished Cards"></div>
                    <div class="zone gy-zone" id="zone-gy"></div>
                    
                    <div class="zone extra-deck-zone" id="zone-extra"></div>
                    <div class="spell-trap-zones">
                        <div class="zone spell-trap-zone" id="zone-s1"><div class="pendulum-icon blue">◆</div></div>
                        <div class="zone spell-trap-zone" id="zone-s2"></div>
                        <div class="zone spell-trap-zone" id="zone-s3"></div>
                        <div class="zone spell-trap-zone" id="zone-s4"></div>
                        <div class="zone spell-trap-zone" id="zone-s5"><div class="pendulum-icon red">◆</div></div>
                    </div>
                    <div class="zone deck-zone" id="zone-deck"></div>
                </div>
                <div class="hand-area" id="zone-hand"></div>
                <div class="token-layer" style="position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none;"></div>
            </div>

            <div class="sim-controls">
                <button class="sim-btn sim-btn-nav btn-reset"><i class="fas fa-undo"></i> Reset</button>
                <button class="sim-btn sim-btn-nav btn-prev" title="Previous step" aria-label="Previous step"><i class="fas fa-step-backward" aria-hidden="true"></i></button>
                <button class="sim-btn sim-btn-play btn-play"><i class="fas fa-play"></i> Play</button>
                <button class="sim-btn sim-btn-nav btn-next" title="Next step" aria-label="Next step"><i class="fas fa-step-forward" aria-hidden="true"></i></button>
                <button class="sim-btn sim-btn-nav btn-gy" title="View Graveyard"><i class="fas fa-skull"></i> GY</button>
                <button class="sim-btn sim-btn-nav btn-extra" title="View Extra Deck"><i class="fas fa-layer-group"></i> Extra</button>
                <button class="sim-btn sim-btn-nav btn-banish" title="View Banished Cards"><i class="fas fa-fire"></i> Banish</button>
                <button class="sim-btn sim-btn-sound btn-sound" title="Sound On"><i class="fas fa-volume-up"></i></button>
                ${this.fullDuelHref() ? `<a class="sim-btn sim-btn-nav btn-duel" href="${this.fullDuelHref()}" target="_blank" rel="noopener" style="text-decoration:none;" title="Watch the whole duel, both players' moves"><i class="fas fa-film"></i> Full duel</a>` : ''}
            </div>
            <div class="sim-settings">
                <i class="fas fa-tachometer-alt" style="color:var(--text-muted); font-size: 0.8rem;"></i>
                <input type="range" class="sim-speed" min="400" max="2400" step="200" value="1600" style="flex:1;" title="Playback Speed" aria-label="Playback speed">
            </div>
            <div class="sim-last-effect" style="display:none;">
                <div class="sim-last-effect-header">
                    <span><i class="fas fa-bolt" style="font-size:0.65rem;margin-right:0.35rem;"></i>Last Effect</span>
                    <button type="button" class="sim-last-effect-close" title="Dismiss">&times;</button>
                </div>
                <div class="sim-last-effect-cardname"></div>
                <div class="sim-last-effect-text"></div>
            </div>
            <div class="sim-log" tabindex="0" role="log" aria-label="Combo log"><div class="log-entry" style="color:#94a3b8">Ready to duel.</div></div>
        `;

        const b = document.createElement('div');
        b.innerHTML = 'BETA';
        b.style.cssText = 'position:absolute; top:10px; right:10px; background:#dc2626; color:white; padding:2px 8px; border-radius:4px; font-size:10px; font-weight:bold; box-shadow:0 2px 4px rgba(0,0,0,0.3); z-index:10; pointer-events:none;';
        container.appendChild(b);

        container.querySelector('.btn-reset').onclick = () => this.loadCombo(this.currentComboId);
        container.querySelector('.btn-prev').onclick = () => this.prevStep();
        container.querySelector('.btn-next').onclick = () => this.nextStep();
        container.querySelector('.btn-play').onclick = () => this.togglePlay();
        container.querySelector('.btn-gy').onclick = () => this.showGraveyardContents();
        const extraBtn = container.querySelector('.btn-extra');
        if (extraBtn) extraBtn.onclick = () => this.showExtraDeckContents();
        container.querySelector('.btn-banish').onclick = () => this.showBanishedContents();

        // Make physical board zones interactive
        const gyZone = container.querySelector('#zone-gy');
        if (gyZone) {
            gyZone.style.cursor = 'pointer';
            gyZone.title = 'Click to inspect Graveyard';
            gyZone.onclick = (e) => {
                if (e.target.closest('.card-token')) return;
                this.showGraveyardContents();
            };
        }
        const extraZone = container.querySelector('#zone-extra');
        if (extraZone) {
            extraZone.style.cursor = 'pointer';
            extraZone.title = 'Click to inspect Extra Deck';
            extraZone.onclick = (e) => {
                if (e.target.closest('.card-token')) return;
                this.showExtraDeckContents();
            };
        }
        const banishZone = container.querySelector('#zone-banish');
        if (banishZone) {
            banishZone.style.cursor = 'pointer';
            banishZone.title = 'Click to inspect Banished cards';
            banishZone.onclick = (e) => {
                if (e.target.closest('.card-token')) return;
                this.showBanishedContents();
            };
        }
        container.querySelector('.sim-speed').oninput = (e) => {
            this.speed = 2800 - parseInt(e.target.value); // fuller bar = faster (shorter delay)
            if (this.isPlaying) {
                clearInterval(this.interval);
                this.interval = setInterval(() => this.autoStep(), this.speed);
            }
        };
        const soundBtn = container.querySelector('.btn-sound');
        if (soundBtn) {
            const showMuted = muted => {
                soundBtn.innerHTML = muted ? '<i class="fas fa-volume-mute"></i>' : '<i class="fas fa-volume-up"></i>';
                soundBtn.title = muted ? 'Sound Off' : 'Sound On';
                soundBtn.classList.toggle('sound-muted', muted);
            };
            // Every board has its own button for the one setting: they all follow it
            soundBtn.onclick = () => { if (typeof ComboSounds !== 'undefined') ComboSounds.toggleMute(); };
            document.addEventListener('combo-sounds:mute', e => showMuted(e.detail.muted));
            if (typeof ComboSounds !== 'undefined' && ComboSounds.isMuted) showMuted(true);
        }
    }

    loadCombo(id) {
        this.reset();
        this.currentComboId = id;
        const combo = this.combos[id];
        if (!combo) return;

        this.log(`Loaded: ${combo.title}`);
        if (this.chain) this.chain.reserve(combo._v2 && combo._v2.hasChains);

        // 1. Create Cards. The ones on view at the start (hand, field, top of each pile) fetch their art first.
        // A hidden board leaves it at those until it's shown: a lab with ten combos would otherwise fetch every
        // card at once, and a switch would show card backs until the new hand had its turn.
        const topOfPile = {};
        combo.cards.forEach(c => { topOfPile[c.zone || 'zone-deck'] = c.id; });
        this.heldArt = [];
        combo.cards.forEach(c => {
            const zone = c.zone || 'zone-deck';
            const onView = zone === 'zone-hand' || /^zone-(?:[ms]\d|em-|field)/.test(zone) || topOfPile[zone] === c.id;
            this.createCardToken(c, onView);
        });
        if (!window.ResizeObserver || this.boardEl.offsetParent !== null) this.releaseArt();

        // 2. Fill Hand. A v2 replay's opening hand is exact, so it needs no stand-ins.
        if (combo._v2) {
            this.setUpV2Start(combo);
        } else {
            const hand = combo.cards.filter(c => c.zone === 'zone-hand');
            for (let i = 0; i < (5 - hand.length); i++) {
                this.createCardToken({
                    id: `dummy-${i}`, name: "Random Card", type: "monster",
                    zone: "zone-hand", isDummy: true
                });
            }
        }

        requestAnimationFrame(() => this.repositionCards());
        this.notifyStepChange();
    }

    // What a v2 window can open on besides cards in zones: Xyz Materials already
    // attached, and (going second) an opponent's board this one-sided view can
    // only name.
    setUpV2Start(combo) {
        (combo._v2.startMaterials || []).forEach(({ card, host }) => this.attachMaterial(card, host));
        const field = combo._v2.opponentField || [];
        if (field.length) {
            const faceUp = field.filter(c => !c.faceDown).map(c => c.name);
            const set = field.length - faceUp.length;
            const parts = faceUp.concat(set ? [`${set} Set card${set > 1 ? 's' : ''}`] : []);
            this.log(`Opponent's field: ${parts.join(', ')}`, 'log-opponent');
        }
    }

    // The chain stack on the board, and the seals on the cards in it (chain-display.js)
    createChainDisplay() {
        const names = () => this.combos[this.currentComboId]._v2.names;
        return new window.ChainDisplay(this.boardEl, {
            token: id => (this.cards[id] ? this.cards[id].element : null),
            card: id => {
                const name = names()[id] || 'Card';
                const known = typeof window.CardLoader !== 'undefined' && !/^Card #\d+$/.test(name);
                return { name, art: known ? window.CardLoader.getCardImageUrl(name, true) : null };
            },
            open: (e, name) => {
                if (typeof window.CardLoader !== 'undefined') window.CardLoader.showPopup(e, name);
            },
            log: text => this.log(`  ${text}`, 'log-chain'),
            sound: (event, detail) => {
                if (typeof ComboSounds !== 'undefined') ComboSounds.play(event, detail);
            },
        });
    }

    // Link to the whole duel on the Replay Analyzer, for a v2 combo that has
    // more to it than this board plays. A trimmed curated combo names the replay
    // it came from (`source`); otherwise the caller says where this combo's file
    // is (options.duelSource: { src, key }).
    fullDuelHref() {
        const combo = this.combos[this.currentComboId];
        if (!combo || !combo._v2) return null;
        if (combo.source) return fullDuelUrl(combo.source, combo.sourceKey);
        const src = this.options.duelSource;
        if (!src || combo._v2.totalSteps <= combo.steps.length) return null;
        return fullDuelUrl(src.src, src.key);
    }

    /** Fetch the card art loadCombo held back. */
    releaseArt() {
        const held = this.heldArt || [];
        this.heldArt = [];
        held.forEach(load => load());
    }

    createCardToken(data, artNow = true) {
        const token = document.createElement('div');
        token.id = `token-${data.id}`;
        token.className = `card-token ctype-${data.type || 'monster'}`;

        // 1. Initialize with NO transition to prevent "flying in" on load
        token.style.transition = 'none';
        // Note: will-change is set only during transitions to save GPU memory

        // Helper to set background safely
        const setImg = (url) => {
            if (url) token.style.backgroundImage = `url('${url}')`;
        };

        // Case 1: Explicit Dummy / Placeholder
        if (data.isDummy || String(data.id).startsWith('dummy-') || String(data.name).toLowerCase().startsWith('any ')) {
            setImg("https://images.ygoprodeck.com/images/cards/back_high.jpg");
        }
        // Case 2: Tokens are never in the public card database (name is just the generic
        // "Token" string), so fetch their art directly by passcode instead of by name.
        else if (data.isToken && data.code) {
            setImg(`https://images.ygoprodeck.com/images/cards/${data.code}.jpg`);
        }
        // Case 3: Use CardLoader to fetch URL (cached or API)
        else if (typeof window.CardLoader !== 'undefined') {
            // Set default back while loading
            setImg("https://images.ygoprodeck.com/images/cards/back_high.jpg");

            // Attempt to get the URL from CardLoader
            const loadArt = () => window.CardLoader.getCardImageUrl(data.name, artNow).then(url => {
                if (url) {
                    setImg(url);
                    // Only transition background if it changes later
                    // We check if transition is re-enabled first to avoid conflict
                    if (token.style.transition !== 'none') {
                        token.style.transition += ', background-image 0.3s ease';
                    }
                    // Update preview panel if mouse is already over this token
                    if (token._hovered) {
                        window.CardLoader.showCardPreview(url);
                    }
                }
            });
            if (artNow) loadArt();
            else this.heldArt.push(loadArt);
        }

        this.tokenLayer.appendChild(token);
        this.cards[data.id] = { element: token, data: data };
        token.setAttribute('data-zone', data.zone || 'zone-deck');
        this.trackFieldMonster(data.id, data.zone || 'zone-deck');

        token.style.pointerEvents = 'auto';
        token.style.cursor = 'pointer';

        // 2. Snap to initial position immediately (Instant)
        this.setPosition(token, data.zone || 'zone-deck');

        // 3. Enable smooth transitions for future moves
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                token.style.transition = 'left 0.6s cubic-bezier(0.34, 1.56, 0.64, 1), top 0.6s cubic-bezier(0.34, 1.56, 0.64, 1), width 0.3s, height 0.3s, opacity 0.3s, transform 0.3s';
            });
        });

        // Attach Click Event to Global CardLoader Popup
        token.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!data.isDummy && typeof window.CardLoader !== 'undefined') {
                window.CardLoader.showPopup(e, data.name);
            }
        });

        // Hover preview panel
        token.addEventListener('mouseenter', () => {
            token._hovered = true;
            if (data.isDummy || typeof window.CardLoader === 'undefined') return;
            const bgUrl = token.style.backgroundImage;
            const m = bgUrl.match(/url\(['"]?([^'"]+)['"]?\)/);
            const url = m ? m[1] : null;
            if (url && !url.includes('back_high')) {
                window.CardLoader.showCardPreview(url);
            }
        });

        token.addEventListener('mouseleave', () => {
            token._hovered = false;
            if (typeof window.CardLoader !== 'undefined') {
                window.CardLoader.hideCardPreview();
            }
        });
    }

    setPosition(token, zoneId, cachedRects = null) {
        // "zone-vanish" is not a real board location — cards that start here (mostly
        // Tokens not yet Special Summoned) or that have vanished must not be rendered
        // anywhere: no pile, no position, no count. Nor is "zone-offside": a v2
        // replay card on the opponent's half, which this board doesn't draw.
        if (zoneId === 'zone-vanish' || zoneId === 'zone-offside') {
            token.style.opacity = '0';
            token.style.display = 'none';
            token.style.pointerEvents = 'none';
            return;
        }

        const wrapper = document.getElementById(this.containerId);

        let boardRect, zoneRect;

        if (cachedRects) {
            boardRect = cachedRects.board;
            zoneRect = cachedRects.zones[zoneId];
        } else {
            const zone = wrapper.querySelector(`#${zoneId}`);
            if (!zone) return;
            boardRect = this.boardEl.getBoundingClientRect();
            zoneRect = zone.getBoundingClientRect();
        }

        if (!zoneRect || boardRect.width === 0) return;

        const isMobile = window.matchMedia("(max-width: 768px)").matches;
        let w = isMobile ? 62 : 120;
        let h = isMobile ? 90 : 175;
        if (this.boardEl) {
            const cs = getComputedStyle(this.boardEl);
            const cw = parseFloat(cs.getPropertyValue('--card-w'));
            const ch = parseFloat(cs.getPropertyValue('--card-h'));
            if (!isNaN(cw) && cw > 0) w = cw;
            if (!isNaN(ch) && ch > 0) h = ch;
        }

        token.style.width = `${w}px`;
        token.style.height = `${h}px`;

        if (zoneId === 'zone-hand') {
            const handTokens = Array.from(this.tokenLayer.children).filter(t => t.getAttribute('data-zone') === 'zone-hand');
            const idx = handTokens.indexOf(token);
            const total = handTokens.length;
            // Fan cards when hand is large: compress step so all cards stay within the zone
            const normalStep = w + 5;
            const step = total > 1 ? Math.min(normalStep, (zoneRect.width - w) / (total - 1)) : normalStep;
            const totalWidth = total > 1 ? (total - 1) * step + w : w;
            const startX = (zoneRect.width - totalWidth) / 2;

            token.style.left = (zoneRect.left - boardRect.left + startX + (idx * step)) + 'px';
            token.style.top = (zoneRect.top - boardRect.top + (zoneRect.height - h) / 2) + 'px';
            token.style.zIndex = String(10 + idx);
        } else {
            // Piles look a little untidy. Each card keeps its own offset, so laying the board out again moves nothing.
            const inPile = zoneId.includes('gy') || zoneId.includes('deck') || zoneId.includes('banish');
            if (inPile && !token._pileOffset) token._pileOffset = [Math.random() * 4 - 2, Math.random() * 4 - 2];
            const [jX, jY] = inPile ? token._pileOffset : [0, 0];
            token.style.left = (zoneRect.left - boardRect.left + (zoneRect.width - w) / 2 + jX) + 'px';
            token.style.top = (zoneRect.top - boardRect.top + (zoneRect.height - h) / 2 + jY) + 'px';
            // Rotate banished cards sideways. This goes through --tk-rot rather
            // than transform so it composes with the summon animations, which
            // drive --tk-fx (see the .card-token comment in Visualizer_Styles.css).
            if (zoneId.includes('banish')) {
                token.style.setProperty('--tk-rot', '90deg');
            } else {
                token.style.removeProperty('--tk-rot');
            }
        }
    }

    repositionCards() {
        if (!this.boardEl) return;

        const boardRect = this.boardEl.getBoundingClientRect();
        if (boardRect.width === 0) return;

        const wrapper = document.getElementById(this.containerId);
        const zoneIds = [
            'zone-em-left', 'zone-em-right',
            'zone-field', 'zone-banish', 'zone-gy', 'zone-deck', 'zone-extra', 'zone-hand',
            'zone-m1', 'zone-m2', 'zone-m3', 'zone-m4', 'zone-m5',
            'zone-s1', 'zone-s2', 'zone-s3', 'zone-s4', 'zone-s5'
        ];

        const cachedRects = {
            board: boardRect,
            zones: {}
        };

        zoneIds.forEach(id => {
            const el = wrapper.querySelector(`#${id}`);
            if (el) cachedRects.zones[id] = el.getBoundingClientRect();
        });

        Object.values(this.cards).forEach(c => {
            const z = c.element.getAttribute('data-zone') || c.data.zone;
            this.setPosition(c.element, z, cachedRects);
        });
        Object.keys(this.equippedTo).forEach(cardId => this.positionEquippedCard(cardId));
    }

    /** Put every card straight on its zone, without the move animation. */
    snapCards() {
        const tokens = Object.values(this.cards).map(c => c.element);
        const before = tokens.map(t => t.style.transition);
        tokens.forEach(t => { t.style.transition = 'none'; });
        this.repositionCards();
        void this.tokenLayer.offsetWidth; // apply the positions before the animation is back on
        tokens.forEach((t, i) => { t.style.transition = before[i]; });
    }

    /**
     * A board coming into view: its hand is dealt in, card by card, and everything else fades in on its place.
     * ComboSounds' 'deal' runs in step with it: change the timing here and there together.
     * Only opacity and `translate` move, so it stays smooth and leaves the token's own transform and summon
     * animations (--tk-fx, --tk-rot) alone.
     */
    dealCards() {
        if (!this.tokenLayer.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        let inHand = 0;
        Object.values(this.cards).forEach(({ element }) => {
            if (element.style.display === 'none') return;
            const dealt = element.getAttribute('data-zone') === 'zone-hand';
            element.animate(
                dealt ? [{ opacity: 0, translate: '0 35%' }, { opacity: 1, translate: '0 0' }] : [{ opacity: 0 }, { opacity: 1 }],
                { duration: dealt ? 200 : 140, delay: dealt ? 16 * inHand++ : 0, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)', fill: 'backwards' }
            );
        });
    }

    getEquipTargetId(step, cardId) {
        const explicitTarget = step.equipTarget || step.equippedTo;
        if (explicitTarget && this.cards[explicitTarget]) return explicitTarget;
        if (explicitTarget) {
            const explicitName = String(explicitTarget).trim().toLowerCase();
            const namedTarget = Object.entries(this.cards).find(([id, card]) =>
                id !== cardId &&
                card.data.name.trim().toLowerCase() === explicitName &&
                /^zone-(?:m[1-5]|em-(?:left|right))$/.test(card.element.getAttribute('data-zone') || '')
            );
            if (namedTarget) return namedTarget[0];
        }

        const match = /^\s*equip(?:ped|ping)?\s+(.+?)\s+(?:to|onto)\s+(.+?)\s*\.?$/i.exec(step.text || '');
        if (!match) return null;

        const equippedCard = this.cards[cardId];
        const clean = value => String(value || '').replace(/[.'"]/g, '').trim().toLowerCase();
        if (!equippedCard || clean(match[1]) !== clean(equippedCard.data.name)) return null;

        const targetName = clean(match[2]);
        const candidates = Object.entries(this.cards).filter(([id, card]) =>
            id !== cardId &&
            clean(card.data.name) === targetName &&
            /^zone-(?:m[1-5]|em-(?:left|right))$/.test(card.element.getAttribute('data-zone') || '')
        );
        return candidates.length ? candidates[0][0] : null;
    }

    moveStepCard(step, cardId, targetZoneId) {
        let equipTargetId = this.getEquipTargetId(step, cardId);
        const priorSteps = this.combos[this.currentComboId]?.steps?.slice(0, this.currentStep) || [];
        const unionEffectActive = /union hangar|union driver/i.test(step.text || '') ||
            priorSteps.some(priorStep => /union hangar|union driver/i.test(priorStep.text || ''));
        if (
            !equipTargetId &&
            /^zone-s[1-5]$/.test(targetZoneId || '') &&
            unionEffectActive &&
            ['monster', 'extra'].includes(String(this.cards[cardId]?.data.type || '').toLowerCase())
        ) {
            equipTargetId = this.getLastFieldMonsterId(cardId);
        }
        this.moveCard(cardId, equipTargetId ? `equip:${equipTargetId}:${targetZoneId || ''}` : targetZoneId);
    }

    getLastFieldMonsterId(excludeId) {
        for (let i = this.fieldMonsterOrder.length - 1; i >= 0; i--) {
            const cardId = this.fieldMonsterOrder[i];
            const card = this.cards[cardId];
            if (
                cardId !== excludeId &&
                card &&
                /^zone-(?:m[1-5]|em-(?:left|right))$/.test(card.element.getAttribute('data-zone') || '')
            ) {
                return cardId;
            }
        }
        return null;
    }

    trackFieldMonster(cardId, zoneId) {
        this.fieldMonsterOrder = this.fieldMonsterOrder.filter(id => id !== cardId);
        const card = this.cards[cardId];
        if (
            card &&
            ['monster', 'extra'].includes(String(card.data.type || '').toLowerCase()) &&
            /^zone-(?:m[1-5]|em-(?:left|right))$/.test(zoneId || '')
        ) {
            this.fieldMonsterOrder.push(cardId);
        }
    }

    attachEquip(cardId, parentId, targetZoneId = null) {
        const card = this.cards[cardId];
        const parent = this.cards[parentId];
        if (!card || !parent || cardId === parentId) return;

        this.detachEquip(cardId);
        if (this.materials) {
            Object.values(this.materials).forEach(list => {
                const index = list.indexOf(cardId);
                if (index !== -1) list.splice(index, 1);
            });
        }

        this.equippedTo[cardId] = parentId;
        card.element.classList.add('equipped-card');
        card.element.style.borderColor = '#fbbf24';
        card.element.style.boxShadow = '0 0 12px rgba(251, 191, 36, 0.75)';
        card.element.setAttribute('data-equipped-to', parentId);
        card.element.title = `${card.data.name} equipped to ${parent.data.name}`;
        card.element.style.display = 'block';
        card.element.style.opacity = '1';
        card.element.style.pointerEvents = 'auto';
        card.element.style.width = '';
        card.element.style.height = '';
        card.element.style.zIndex = '';
        const spellTrapZones = ['zone-s1', 'zone-s2', 'zone-s3', 'zone-s4', 'zone-s5'];
        const isOccupied = zoneId => Object.entries(this.cards).some(([otherId, other]) =>
            otherId !== cardId &&
            other.element.getAttribute('data-zone') === zoneId &&
            other.element.style.display !== 'none' &&
            other.element.style.opacity !== '0'
        );
        const currentZone = card.element.getAttribute('data-zone');
        const preferredZone = spellTrapZones.includes(targetZoneId)
            ? targetZoneId
            : spellTrapZones.includes(currentZone) ? currentZone : null;
        const equipZone = preferredZone && !isOccupied(preferredZone)
            ? preferredZone
            : spellTrapZones.find(zoneId => !isOccupied(zoneId)) || preferredZone || spellTrapZones[0];
        card.element.setAttribute('data-zone', equipZone);
        this.trackFieldMonster(cardId, '');
        this.setPosition(card.element, equipZone);
    }

    detachEquip(cardId) {
        const parentId = this.equippedTo[cardId];
        if (!parentId) return;
        delete this.equippedTo[cardId];
        const card = this.cards[cardId];
        if (card) {
            card.element.classList.remove('equipped-card');
            card.element.removeAttribute('data-equipped-to');
            card.element.title = '';
            card.element.style.borderColor = '';
            card.element.style.boxShadow = '';
            card.element.style.width = '';
            card.element.style.height = '';
            card.element.style.zIndex = '';
        }
    }

    positionEquippedCard(cardId) {
        const card = this.cards[cardId];
        if (!this.equippedTo[cardId] || !card) return;

        const zoneId = card.element.getAttribute('data-zone');
        if (/^zone-s[1-5]$/.test(zoneId || '')) this.setPosition(card.element, zoneId);
    }

    moveCard(cardId, targetZoneId) {
        const c = this.cards[cardId];
        if (!c) return;

        // Handle Material Attachment (Logical)
        if (targetZoneId.startsWith('material:')) {
            const parentId = targetZoneId.split(':')[1];
            this.attachMaterial(cardId, parentId);
            return;
        }

        if (targetZoneId.startsWith('equip:')) {
            const [, parentId, equipZone] = targetZoneId.split(':');
            this.attachEquip(cardId, parentId, equipZone || null);
            return;
        }

        // If the card is already in the target zone, do nothing
        if (c.element.getAttribute('data-zone') === targetZoneId && !this.equippedTo[cardId]) return;

        this.detachEquip(cardId);

        // A card that moves on its own (detached as a cost, revived, etc.) is no
        // longer material, so it must not follow its old Xyz Monster around.
        if (this.materials) {
            Object.values(this.materials).forEach(list => {
                const idx = list.indexOf(cardId);
                if (idx !== -1) list.splice(idx, 1);
            });
        }

        // Auto-resolve Spell/Trap zone collisions to prevent stacking
        const stZones = ['zone-s1', 'zone-s2', 'zone-s3', 'zone-s4', 'zone-s5'];
        if (stZones.includes(targetZoneId)) {
            const isOccupied = Object.values(this.cards).some(other =>
                other.id !== cardId &&
                other.element.getAttribute('data-zone') === targetZoneId &&
                other.element.style.display !== 'none' &&
                other.element.style.opacity !== '0'
            );

            if (isOccupied) {
                // Find first empty ST zone
                const emptyZone = stZones.find(zId =>
                    !Object.values(this.cards).some(other =>
                        other.id !== cardId &&
                        other.element.getAttribute('data-zone') === zId &&
                        other.element.style.display !== 'none' &&
                        other.element.style.opacity !== '0'
                    )
                );

                if (emptyZone) {
                    this.log(`Zone ${targetZoneId} occupied, redirecting ${c.data.name} to ${emptyZone}`);
                    targetZoneId = emptyZone;
                }
            }
        }

        const isToken = c.data.isToken === true || (c.data.type || '').toLowerCase().includes('token') || (c.data.name || '').toLowerCase().includes('token');
        const isLeaving = ['zone-gy', 'zone-deck', 'zone-hand', 'zone-banish', 'zone-extra'].includes(targetZoneId);
        // "zone-vanish" is not a real board zone — it's a signal that a Token ceases to
        // exist (e.g. tributed/used as material) instead of physically going to the GY.
        const isVanishTarget = targetZoneId === 'zone-vanish';
        // "zone-offside" (v2 replays): the card went to the opponent's half of the
        // board, which this one-sided board doesn't draw.
        const isOffside = targetZoneId === 'zone-offside';

        if (c.vanishTimeout) {
            clearTimeout(c.vanishTimeout);
            c.vanishTimeout = null;
        }

        if (isVanishTarget || isOffside || (isToken && isLeaving)) {
            this.log(isOffside ? `(${c.data.name} goes to the opponent's side)`
                : isVanishTarget ? `(${c.data.name} vanishes)` : `(Token removed)`);
            c.element.style.opacity = "0";
            c.element.style.setProperty('--tk-fx', 'scale(0.5)');
            // Note: data-zone is deliberately left untouched (rather than set to the vanish
            // target) so the GY/Banish viewer panels, which filter by data-zone, never list
            // a vanished Token — it never actually occupied that zone. An offside card did
            // leave its zone, so it must not linger in that zone's pile either.
            if (isOffside) {
                c.element.setAttribute('data-zone', 'zone-offside');
                this.trackFieldMonster(cardId, '');
            }
            c.vanishTimeout = setTimeout(() => c.element.style.display = 'none', 500);
            return;
        }

        // Check for attached materials and move them if parent is leaving field
        if (this.materials && this.materials[cardId] && this.materials[cardId].length > 0) {
            if (isLeaving) {
                // Move all materials to GY
                const mats = [...this.materials[cardId]];
                this.log(`Materials for ${c.data.name} sent to GY`);
                mats.forEach(matId => {
                    this.moveCard(matId, 'zone-gy');
                });
                this.materials[cardId] = []; // Clear attachments
            } else {
                // If parent moves to another field zone, materials should follow (visually)
                setTimeout(() => {
                    this.materials[cardId].forEach(matId => {
                        const mat = this.cards[matId];
                        if (mat) {
                            mat.element.setAttribute('data-zone', targetZoneId);
                            this.setPosition(mat.element, targetZoneId);
                        }
                    });
                }, 50);
            }
        }

        const equippedCards = Object.keys(this.equippedTo).filter(equippedId => this.equippedTo[equippedId] === cardId);
        if (equippedCards.length) {
            if (isLeaving) {
                equippedCards.forEach(equippedId => this.moveCard(equippedId, 'zone-gy'));
            } else {
                setTimeout(() => equippedCards.forEach(equippedId => this.positionEquippedCard(equippedId)), 50);
            }
        }

        c.element.style.display = 'block';
        c.element.style.opacity = '1';
        c.element.style.removeProperty('--tk-fx');
        c.element.style.pointerEvents = 'auto';

        // Ensure high Z-Index during movement so it flies OVER other cards
        c.element.style.zIndex = '100';

        const currentZone = c.element.getAttribute('data-zone') || c.data.zone;
        // Cards materializing out of "zone-vanish" (e.g. a Token being Special Summoned)
        // or "zone-offside" were never actually positioned anywhere — skip the
        // snap-to-current-position step so we don't call setPosition on them, which
        // would just re-hide them.
        if (!c.element.style.left && currentZone !== 'zone-vanish' && currentZone !== 'zone-offside') {
            // Temporarily disable transition for initial placement if it was missing
            const originalTransition = c.element.style.transition;
            c.element.style.transition = 'none';
            this.setPosition(c.element, currentZone);
            void c.element.offsetWidth; // Force Browser Reflow
            c.element.style.transition = originalTransition;
        }

        // When a real card is drawn from deck to hand, consume one dummy placeholder
        if (!c.data.isDummy && targetZoneId === 'zone-hand' && c.element.getAttribute('data-zone') === 'zone-deck') {
            const dummy = Object.values(this.cards).find(d =>
                d.data.isDummy &&
                d.element.getAttribute('data-zone') === 'zone-hand' &&
                d.element.style.display !== 'none'
            );
            if (dummy) {
                dummy.element.setAttribute('data-zone', 'zone-removing');
                dummy.element.style.opacity = '0';
                dummy.element.style.setProperty('--tk-fx', 'scale(0)');
                setTimeout(() => { dummy.element.style.display = 'none'; }, 350);
            }
        }

        c.element.setAttribute('data-zone', targetZoneId);
        this.trackFieldMonster(cardId, targetZoneId);

        this.setPosition(c.element, targetZoneId);
        equippedCards.forEach(equippedId => this.positionEquippedCard(equippedId));
        if (targetZoneId === 'zone-hand' || c.data.zone === 'zone-hand') this.repositionCards();

        c.element.classList.add('active-card');

        // Remove Z-Index boost and active class after animation completes
        setTimeout(() => {
            c.element.classList.remove('active-card');
            c.element.style.zIndex = '';
        }, 600);
    }

    attachMaterial(cardId, parentId) {
        this.detachEquip(cardId);
        if (!this.materials) this.materials = {};
        if (!this.materials[parentId]) this.materials[parentId] = [];

        // Avoid duplicates
        if (!this.materials[parentId].includes(cardId)) {
            this.materials[parentId].push(cardId);
        }

        const parent = this.cards[parentId];
        const child = this.cards[cardId];

        if (parent && child) {
            const parentZone = parent.element.getAttribute('data-zone');
            this.trackFieldMonster(cardId, '');

            // Move child to parent's zone visually
            child.element.setAttribute('data-zone', parentZone);
            this.setPosition(child.element, parentZone);
        }
    }

    nextStep() {
        const combo = this.combos[this.currentComboId];
        if (combo._v2) {
            this.nextStepV2(combo.steps);
            return;
        }
        const steps = combo.steps;
        if (this.currentStep < steps.length) {
            const s = steps[this.currentStep];
            this.log(`> ${s.text}`);

            // Check if this step is an effect activation
            const isEffectActivation = s.text && s.text.toLowerCase().includes('activate effect');

            // Check for Extra Deck summon types. Only a card that enters the Monster Zone is being summoned:
            // "Add Instant Fusion to your hand" and "X was Xyz Summoned, so…" only mention one.
            const moves = (Array.isArray(s.actions) && s.actions.length ? s.actions : [{ card: s.card, to: s.to }])
                .filter(m => m.card && m.to)
                .map(m => ({ to: m.to, from: this.cards[m.card]?.element.getAttribute('data-zone') || '' }));
            const onField = zone => /^zone-(?:m\d|em-)/.test(zone);
            const enters = moves.some(m => onField(m.to) && !onField(m.from));
            let summonType = enters ? this.detectSummonType(s.text) : null;
            // "Special Summon X from your GY. Instant Fusion summoned it properly" isn't a Fusion Summon either
            if (summonType === 'fusion' && !/fusion summon(?!ed)/i.test(s.text) && !moves.some(m => m.from === 'zone-extra')) summonType = null;

            if (s.actions && Array.isArray(s.actions) && s.actions.length > 0) {
                // For summons, find the summoned card (usually the last action or the one going to a monster zone)
                let summonedCardId = null;
                if (summonType) {
                    // Find the card being summoned (typically goes to a monster zone, not to GY)
                    for (const action of s.actions) {
                        if (action.to && !action.to.includes('gy') && !action.isOverlay) {
                            summonedCardId = action.card;
                        }
                    }
                }

                if (isEffectActivation) {
                    this.showLastEffectForCard(s.actions[0].card, s.text);
                }

                s.actions.forEach(action => {
                    if (isEffectActivation) {
                        this.playEffectAnimation(action.card);
                    }
                    // Play summon animation on the summoned card
                    if (summonType && action.card === summonedCardId) {
                        this.playSummonAnimation(action.card, summonType);
                    }
                    this.moveStepCard(s, action.card, action.to);
                });
            } else if (s.card && s.to) {
                if (isEffectActivation) {
                    this.playEffectAnimation(s.card);
                    this.showLastEffectForCard(s.card, s.text);
                }
                if (summonType) {
                    this.playSummonAnimation(s.card, summonType);
                }
                this.moveStepCard(s, s.card, s.to);
            } else if (isEffectActivation && s.card) {
                this.playEffectAnimation(s.card);
                this.showLastEffectForCard(s.card, s.text);
            }

            this.currentStep++;
            this.notifyStepChange();

            // Sound effects — fires if combo-sounds.js is loaded on the page
            if (typeof ComboSounds !== 'undefined') {
                const lowerText = s.text ? s.text.toLowerCase() : '';
                let soundEvent;
                if (summonType) {
                    soundEvent = summonType;
                } else if (lowerText.includes('equip')) {
                    soundEvent = 'equip';
                } else if (isEffectActivation) {
                    soundEvent = 'effect';
                } else if (enters && lowerText.includes('normal summon')) {
                    soundEvent = 'normal-summon';
                } else if (enters && /special summon|\bss\b/.test(lowerText)) {
                    soundEvent = 'special-summon';
                } else if (!s.actions && s.to === 'zone-gy') {
                    soundEvent = 'to-gy';
                } else if (!s.actions && s.to === 'zone-banish') {
                    soundEvent = 'to-banish';
                } else if (!s.actions && s.to === 'zone-vanish') {
                    soundEvent = 'to-banish';
                } else if (!s.actions && s.to === 'zone-hand') {
                    soundEvent = /\bdraws?\b/.test(lowerText) ? 'draw' : 'to-hand';
                } else if (moves.length && moves.every(m => /^zone-(?:deck|extra)/.test(m.to))) {
                    soundEvent = 'to-hand';
                } else if (moves.some(m => m.to.startsWith('material:'))) {
                    soundEvent = 'attach';
                } else if (moves.some(m => m.to !== m.from && /^zone-(?:[ms]\d|em-|field)/.test(m.to))) {
                    soundEvent = 'place';
                } else if (/^(?:end|result)\b/.test(lowerText)) {
                    soundEvent = 'step'; // a summary of the board: nothing happens in it
                } else if (/^battle phase\b.*\battack|\battacks (?:directly|twice|a |for )/.test(lowerText)) {
                    soundEvent = 'attack';
                } else if (/\bactivate\b/.test(lowerText)) {
                    soundEvent = 'effect'; // a card already on the field, such as one that was Set
                } else {
                    soundEvent = 'step';
                }
                ComboSounds.play(soundEvent);
            }
        } else {
            this.log("Combo Complete!");
            this.togglePlay(false);
            if (typeof ComboSounds !== 'undefined') ComboSounds.play('combo-complete');
        }
    }

    // v2 replay steps carry their own type and side (see ReplayV2.prepareForSimulator),
    // so nothing here reads the step text. Turn and phase markers move no cards:
    // they're logged on the way to the next real step instead of costing a click
    // or a tick of autoplay.
    nextStepV2(steps) {
        while (this.currentStep < steps.length && steps[this.currentStep]._v2.kind === 'marker') {
            const marker = steps[this.currentStep];
            if (!marker._v2.empty) this.log(v2MarkerText(marker), 'log-marker');
            this.currentStep++;
        }
        if (this.currentStep >= steps.length) {
            if (this.chain) this.chain.show(null);
            this.notifyStepChange();
            this.log("Combo Complete!");
            this.togglePlay(false);
            if (typeof ComboSounds !== 'undefined') ComboSounds.play('combo-complete');
            return;
        }

        const s = steps[this.currentStep];
        const v = s._v2;
        const text = this.chain && v.frame ? window.ChainDisplay.prefix(v.frame) + v.plainText : s.text;
        this.log(`> ${text}`, v.kind === 'opponent' ? 'log-opponent' : '');
        if (s.type === 'activate') {
            this.playEffectAnimation(s.card);
            this.showLastEffectForCard(s.card, s.text);
        }
        if (v.anim) this.playSummonAnimation(s.card, v.anim);
        s.actions.forEach(a => this.moveStepCard(s, a.card, a.to));

        this.currentStep++;
        this.notifyStepChange();
        if (typeof ComboSounds !== 'undefined') ComboSounds.play(v.sound, { link: v.chainLink });
        if (this.chain) this.chain.show(v.frame, { speed: this.isPlaying ? this.speed : undefined });
    }

    /**
     * Detect the type of Extra Deck summon from step text
     * @param {string} text - The step text
     * @returns {string|null} The summon type or null if not a summon
     */
    detectSummonType(text) {
        if (!text) return null;
        const lowerText = text.toLowerCase();

        if (lowerText.includes('xyz summon')) return 'xyz';
        if (lowerText.includes('synchro summon')) return 'synchro';
        if (lowerText.includes('contact fusion')) return 'contact-fusion';
        if (lowerText.includes('fusion summon') || lowerText.includes('fusion')) return 'fusion';
        if (lowerText.includes('link summon')) return 'link';
        if (lowerText.includes('ritual summon')) return 'ritual';
        if (lowerText.includes('pendulum summon')) return 'pendulum';
        if (lowerText.includes('tribute summon') || lowerText.includes('advance summon')) return 'tribute';

        return null;
    }

    /**
     * Play a visual summon animation on a card
     * @param {string} cardId - The ID of the card being summoned
     * @param {string} summonType - The type of summon (xyz, synchro, fusion, link, contact-fusion)
     */
    playSummonAnimation(cardId, summonType) {
        const c = this.cards[cardId];
        if (!c || !c.element) return;

        const token = c.element;
        const animationClass = `${summonType}-summoning`;

        // Remove any existing summon animation classes
        token.classList.remove('xyz-summoning', 'synchro-summoning', 'fusion-summoning', 'link-summoning', 'contact-fusion-summoning');

        // Force a reflow to restart animation
        void token.offsetWidth;

        // Add the animation class
        token.classList.add(animationClass);

        // Determine animation duration based on type
        const durations = {
            'xyz': 1250,
            'synchro': 1150,
            'fusion': 1350,
            'link': 1050,
            'contact-fusion': 1250
        };

        // Remove the class after animation completes
        setTimeout(() => {
            token.classList.remove(animationClass);
        }, durations[summonType] || 1200);
    }

    /**
     * Play a visual effect animation on a card when it activates its effect
     * @param {string} cardId - The ID of the card activating its effect
     */
    playEffectAnimation(cardId) {
        const c = this.cards[cardId];
        if (!c || !c.element) return;

        const token = c.element;

        // Remove any existing animation class
        token.classList.remove('activating-effect');

        // Force a reflow to restart animation
        void token.offsetWidth;

        // Add the animation class
        token.classList.add('activating-effect');

        // Remove the class after animation completes
        setTimeout(() => {
            token.classList.remove('activating-effect');
        }, 850);
    }

    prevStep() {
        if (this.currentStep > 0) {
            this.jumpToStep(this.currentStep - 1);
        }
    }

    jumpToStep(target, snapshot = null) {
        const steps = this.combos[this.currentComboId]?.steps || [];
        const targetStep = Math.max(0, Math.min(target, steps.length));
        const oldLog = this.log;
        this.log = () => { };
        this.loadCombo(this.currentComboId);
        for (let i = 0; i < targetStep; i++) {
            const s = steps[i];
            this.currentStep = i;
            if (s.actions && Array.isArray(s.actions) && s.actions.length > 0) {
                s.actions.forEach(a => this.moveStepCard(s, a.card, a.to));
            } else if (s.card && s.to) {
                this.moveStepCard(s, s.card, s.to);
            }
        }
        if (snapshot) {
            this.applyFieldSnapshot(snapshot);
        }
        this.log = oldLog;
        this.currentStep = targetStep;
        this.log(`< Positioned at Step ${targetStep}`);
        this.notifyStepChange();
        if (this.chain) this.chain.show(steps[targetStep - 1]?._v2?.frame, { instant: true });

        // Restore the Last Effect panel to match the target step
        for (let i = targetStep - 1; i >= 0; i--) {
            const s = steps[i];
            if (s.type === 'activate' || (s.text && s.text.toLowerCase().includes('activate effect'))) {
                const cardId = s.card || (s.actions && s.actions[0] && s.actions[0].card);
                if (cardId) this.showLastEffectForCard(cardId, s.text);
                break;
            }
        }
    }

    /**
     * Snaps board cards directly to match an OCGCore field snapshot (ground truth).
     */
    applyFieldSnapshot(snapshot) {
        if (!snapshot) return;
        this.lastSnapshot = snapshot;
        const assignedIds = new Set();
        const cardEntries = Object.values(this.cards);

        const assignCard = (code, targetZone) => {
            const numCode = Number(code);
            let matched = cardEntries.find(c =>
                !assignedIds.has(c.id) &&
                (c.data.code === numCode || String(c.id).includes(String(numCode)))
            );
            if (!matched && code) {
                matched = cardEntries.find(c => !assignedIds.has(c.id) && c.data.isDummy);
            }
            if (matched) {
                assignedIds.add(matched.id);
                matched.element.setAttribute('data-zone', targetZone);
                this.setPosition(matched.element, targetZone);
            }
        };

        // 1. Monsters on field
        (snapshot.monsters || []).forEach(m => {
            if (m && m.code) assignCard(m.code, m.zone);
        });

        // 2. Spells/Traps/Field on field
        (snapshot.spells || []).forEach(s => {
            if (s && s.code) assignCard(s.code, s.zone);
        });

        // 3. Hand cards
        (snapshot.hand || []).forEach(h => {
            if (h && h.code) assignCard(h.code, 'zone-hand');
        });

        // 4. Graveyard cards
        (snapshot.gy || []).forEach(g => {
            if (g && g.code) assignCard(g.code, 'zone-gy');
        });

        // 5. Banished cards
        (snapshot.banish || []).forEach(b => {
            if (b && b.code) assignCard(b.code, 'zone-banish');
        });

        // 6. Extra Deck cards
        (snapshot.extra || []).forEach(e => {
            if (e && e.code) assignCard(e.code, 'zone-extra');
        });

        this.repositionCards();
    }

    reset() {
        this.isPlaying = false;
        clearInterval(this.interval);
        this.updatePlayButton();
        this.currentStep = 0;
        if (this.chain) this.chain.clear();
        this.tokenLayer.innerHTML = '';
        this.cards = {};
        // Clear Xyz attachments too, or a replayed combo drags stale materials along
        this.materials = {};
        this.equippedTo = {};
        this.fieldMonsterOrder = [];
        this.logEl.innerHTML = '';
        this.clearLastEffect();
        if (typeof window.CardLoader !== 'undefined') window.CardLoader.hideCardPreview();
    }

    /**
     * Resolve the card's display name from an in-play card ID and show it in
     * the Last Effect panel, preferring the full effect text from CardLoader's
     * cache (populated by preloadAllImages) over the short combo step text.
     */
    showLastEffectForCard(cardId, stepText) {
        const cardEntry = this.cards[cardId];
        // v2: an opponent's card has no token, only a name.
        const cardName = (cardEntry && cardEntry.data ? cardEntry.data.name : null)
            || this.combos[this.currentComboId]?._v2?.names?.[cardId] || null;
        if (!cardName) return;
        const effectText = this.getEffectTextForCard(cardName) || stepText;
        this.showLastEffect(cardName, effectText);
    }

    getEffectTextForCard(cardName) {
        if (typeof window.CardLoader === 'undefined' || typeof window.CardLoader.getCachedCard !== 'function') return null;
        const cached = window.CardLoader.getCachedCard(cardName);
        return cached && cached.desc ? cached.desc : null;
    }

    showLastEffect(cardName, effectText) {
        this.lastEffectCard = cardName;
        this.lastEffectDesc = effectText;
        if (!this.lastEffectPanel || !this.lastEffectNameEl || !this.lastEffectTextEl) return;
        this.lastEffectNameEl.textContent = cardName;
        this.lastEffectTextEl.textContent = effectText;
        this.lastEffectPanel.style.display = '';
    }

    clearLastEffect() {
        this.lastEffectCard = null;
        this.lastEffectDesc = null;
        if (this.lastEffectPanel) this.lastEffectPanel.style.display = 'none';
    }

    togglePlay(force) {
        this.isPlaying = typeof force !== 'undefined' ? force : !this.isPlaying;
        this.updatePlayButton();
        if (this.isPlaying) this.interval = setInterval(() => this.autoStep(), this.speed);
        else clearInterval(this.interval);
    }

    // A tick of autoplay. A chain whose last links are still resolving on the board gets to finish first.
    autoStep() {
        if (this.chain && performance.now() < this.chain.busyUntil) return;
        this.nextStep();
    }

    updatePlayButton() {
        this.playBtn.innerHTML = this.isPlaying ? '<i class="fas fa-pause"></i> Pause' : '<i class="fas fa-play"></i> Play';
        this.playBtn.classList.toggle('paused', this.isPlaying);
    }

    log(msg, cls = '') {
        const d = document.createElement('div');
        d.className = cls ? `log-entry ${cls}` : 'log-entry';
        d.textContent = msg;
        this.logEl.appendChild(d);
        this.logEl.scrollTop = this.logEl.scrollHeight;
    }
    showPileContents(zoneId, titleText, themeColor = '#38bdf8', iconClass = 'fas fa-clone') {
        // 1. Gather all cards matching zoneId from this.cards
        let cardsInZone = Object.values(this.cards).filter(c => c.element.getAttribute('data-zone') === zoneId);

        // 2. If this.lastSnapshot has cards for this zone, ensure any cards in snapshot are included
        if (this.lastSnapshot) {
            const snapList = (zoneId === 'zone-gy') ? this.lastSnapshot.gy
                : (zoneId === 'zone-extra') ? this.lastSnapshot.extra
                : (zoneId === 'zone-banish') ? this.lastSnapshot.banish
                : (zoneId === 'zone-hand') ? this.lastSnapshot.hand
                : [];

            if (snapList && snapList.length > 0) {
                const existingCodes = new Set(cardsInZone.map(c => Number(c.data.code)));
                snapList.forEach((item, idx) => {
                    if (item && item.code && !existingCodes.has(Number(item.code))) {
                        existingCodes.add(Number(item.code));
                        const matchedComboCard = this.combos[this.currentComboId]?.cards?.find(c => Number(c.code) === Number(item.code));
                        cardsInZone.push({
                            id: `snap_${item.code}_${idx}`,
                            data: {
                                code: item.code,
                                name: matchedComboCard?.name || `Passcode: ${item.code}`,
                                isDummy: false
                            },
                            element: {
                                style: {
                                    backgroundImage: `url('https://images.ygoprodeck.com/images/cards/${item.code}.jpg')`
                                }
                            }
                        });
                    }
                });
            }
        }

        // Close any open side panel
        ['gy-side-panel', 'banish-side-panel', 'extra-side-panel', 'sim-side-panel'].forEach(id => {
            const el = document.getElementById(id);
            if (el && el.parentNode) el.parentNode.removeChild(el);
        });

        // Create side panel overlay
        const overlay = document.createElement('div');
        overlay.id = 'sim-side-panel';
        overlay.style.cssText = `position:fixed; top:0; right:0; width:${window.innerWidth <= 768 ? '100%' : '420px'}; height:100%; background:rgba(15,23,42,0.98); z-index:9999; box-shadow:-4px 0 24px rgba(0,0,0,0.6); border-left:2px solid ${themeColor}; display:flex; flex-direction:column; animation:slideIn 0.25s ease-out;`;

        if (!document.getElementById('sim-panel-slide-style')) {
            const style = document.createElement('style');
            style.id = 'sim-panel-slide-style';
            style.textContent = '@keyframes slideIn { from { transform: translateX(100%); } to { transform: translateX(0); } }';
            document.head.appendChild(style);
        }

        // Header
        const header = document.createElement('div');
        header.style.cssText = `padding:18px 20px; border-bottom:2px solid ${themeColor}; display:flex; justify-content:space-between; align-items:center; background:#0b1120;`;

        const title = document.createElement('h3');
        title.innerHTML = `<i class="${iconClass}" style="margin-right:0.6rem;color:${themeColor};"></i>${titleText} (${cardsInZone.length})`;
        title.style.cssText = `color:${themeColor}; margin:0; font-size:18px; font-weight:bold; display:flex; align-items:center;`;

        const closeBtn = document.createElement('button');
        closeBtn.innerHTML = '<i class="fas fa-times"></i>';
        closeBtn.style.cssText = `background:transparent; border:none; color:${themeColor}; font-size:22px; cursor:pointer; padding:0; width:32px; height:32px; display:flex; align-items:center; justify-content:center; border-radius:4px;`;
        closeBtn.onclick = () => { if (overlay.parentNode) document.body.removeChild(overlay); };

        header.appendChild(title);
        header.appendChild(closeBtn);

        // Container
        const cardContainer = document.createElement('div');
        cardContainer.style.cssText = 'flex:1; overflow-y:auto; padding:20px;';

        if (cardsInZone.length === 0) {
            cardContainer.innerHTML = `
                <div style="text-align:center; padding:4rem 1rem; color:#64748b;">
                    <i class="${iconClass}" style="font-size:3rem; margin-bottom:1rem; display:block; opacity:0.35;"></i>
                    <p style="font-size:1rem; font-weight:600; margin:0;">${titleText} is empty</p>
                    <p style="font-size:0.8rem; margin-top:0.35rem; color:#475569;">No cards present in this zone at the current step.</p>
                </div>
            `;
        } else {
            const cardGrid = document.createElement('div');
            cardGrid.style.cssText = 'display:grid; grid-template-columns:repeat(2, 1fr); gap:16px;';

            cardsInZone.forEach(c => {
                const cardWrapper = document.createElement('div');
                cardWrapper.style.cssText = 'cursor:pointer; transition:transform 0.18s ease; position:relative; display:flex; flex-direction:column; align-items:center; gap:6px; background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:8px; padding:8px;';
                cardWrapper.onmouseenter = () => cardWrapper.style.transform = 'translateY(-3px)';
                cardWrapper.onmouseleave = () => cardWrapper.style.transform = 'translateY(0)';

                const cardImg = document.createElement('div');
                let bg = c.element?.style?.backgroundImage;
                if (!bg || bg === 'none') {
                    if (c.data?.code) bg = `url('https://images.ygoprodeck.com/images/cards/${c.data.code}.jpg')`;
                    else bg = `url('https://images.ygoprodeck.com/images/cards/back_high.jpg')`;
                }
                cardImg.style.cssText = `width:100%; aspect-ratio:59/86; background-size:cover; background-position:center; border-radius:6px; box-shadow:0 4px 10px rgba(0,0,0,0.5); border:1px solid ${themeColor}; background-image:${bg};`;

                const label = document.createElement('div');
                label.textContent = c.data?.name || (c.data?.code ? `Card ${c.data.code}` : 'Card');
                label.title = label.textContent;
                label.style.cssText = 'font-size:11px; color:#e2e8f0; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; width:100%; font-weight:600; margin-top:2px;';

                cardWrapper.onclick = (e) => {
                    if (typeof window.CardLoader !== 'undefined' && !c.data?.isDummy && c.data?.name) {
                        window.CardLoader.showPopup(e, c.data.name);
                    }
                };

                cardWrapper.appendChild(cardImg);
                cardWrapper.appendChild(label);
                cardGrid.appendChild(cardWrapper);
            });

            cardContainer.appendChild(cardGrid);
        }

        const footer = document.createElement('div');
        footer.style.cssText = 'padding:12px 20px; border-top:1px solid rgba(255,255,255,0.08); background:#0b1120; color:#64748b; font-size:11px; text-align:center;';
        footer.textContent = 'Click any card to inspect full card text & details';

        overlay.appendChild(header);
        overlay.appendChild(cardContainer);
        overlay.appendChild(footer);

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay && overlay.parentNode) document.body.removeChild(overlay);
        });

        document.body.appendChild(overlay);
    }

    showGraveyardContents() {
        this.showPileContents('zone-gy', 'Graveyard', '#38bdf8', 'fas fa-skull');
    }

    showExtraDeckContents() {
        this.showPileContents('zone-extra', 'Extra Deck', '#c084fc', 'fas fa-layer-group');
    }

    showBanishedContents() {
        this.showPileContents('zone-banish', 'Banished', '#fb923c', 'fas fa-fire');
    }

    showHandContents() {
        this.showPileContents('zone-hand', 'Hand', '#d8b4fe', 'fas fa-hand-holding');
    }

}

// ============================================================================
// STATIC COMBO VOTING
// ============================================================================
// Casts/toggles/switches a vote on a legacy (JSON-authored) combo, keyed by
// its derived comboId ("${archetypeSlug}-${comboKey}"). Mirrors the
// combovotes toggle pattern in community-combos.js's castVote, but against
// the staticcombovotes table since these combos have no row in `combos`.
window.castStaticVote = async function (comboId, value) {
    const client = window.Auth?._getClient?.();
    const session = await window.Auth?.getSession?.();
    if (!client || !session) return;

    const userId = session.user.id;
    const upBtn = document.getElementById(`static-vote-up-${comboId}`);
    const downBtn = document.getElementById(`static-vote-down-${comboId}`);
    if (!upBtn || !downBtn) return;

    const currentVote = upBtn.dataset.active === '1' ? 1 : (downBtn.dataset.active === '1' ? -1 : 0);
    const newVote = currentVote === value ? 0 : value;

    try {
        if (newVote === 0) {
            await client.from('staticcombovotes').delete().eq('comboid', comboId).eq('userid', userId);
        } else {
            await client.from('staticcombovotes').upsert({ userid: userId, comboid: comboId, value: newVote });
        }
        let up = parseInt(upBtn.dataset.count, 10) || 0;
        let down = parseInt(downBtn.dataset.count, 10) || 0;
        if (currentVote === 1) up--;
        if (currentVote === -1) down--;
        if (newVote === 1) up++;
        if (newVote === -1) down++;
        ComboGuide._applyVoteState(comboId, up, down, newVote, true);
        document.dispatchEvent(new CustomEvent('combo-voted', { detail: { comboId, up, down } }));
    } catch (e) {
        console.error('Static combo vote failed:', e.message);
    }
};

// ============================================================================
// AUTO-INITIALIZATION
// ============================================================================
// Automatically initialize combo systems on page load for elements with data-combo-system attribute
// Usage: <div data-combo-system="Blue-Eyes"></div>

document.addEventListener('DOMContentLoaded', () => {
    const comboContainers = document.querySelectorAll('[data-combo-system]');

    if (comboContainers.length > 0) {
        console.log(`[ComboLoader] Found ${comboContainers.length} combo system(s) to auto-initialize`);
    }

    comboContainers.forEach(async (container) => {
        const archetypeName = container.dataset.comboSystem;

        if (!archetypeName) {
            console.warn('[ComboLoader] Found data-combo-system attribute with no value, skipping');
            return;
        }

        // Auto-generate ID if not provided
        if (!container.id) {
            const generatedId = `combo-system-${archetypeName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
            container.id = generatedId;
            console.log(`[ComboLoader] Auto-generated ID: ${generatedId}`);
        }

        try {
            await ComboLoader.renderComboSystem(container.id, archetypeName, {});
        } catch (error) {
            console.error(`[ComboLoader] Failed to auto-initialize combo system for ${archetypeName}:`, error);
        }
    });
});

// Explicit window exports for cross-script module interoperability
window.ComboLoader = ComboLoader;
window.ComboSelector = ComboSelector;
window.ComboGuide = ComboGuide;
window.DuelSimulator = DuelSimulator;
window.ComboHubs = window.ComboHubs || {};
ComboLoader.activeHubs = window.ComboHubs;

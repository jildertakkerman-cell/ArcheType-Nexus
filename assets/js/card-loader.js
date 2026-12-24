// card-loader.js - Enhanced with Banlist Functionality & Dummy Card Support
// Place this file in: /js/card-loader.js

/**
 * YuGiOh Card Loader Module with Banlist Integration
 * Handles fetching card data from API, displaying images, and checking banlist status
 */
window.CardLoader = (function () {
    console.log('[CardLoader] IIFE started');

    // Configuration
    const CONFIG = {
        IMAGE_BASE_URL: 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards',
        CROPPED_IMAGE_BASE_URL: 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards_cropped',
        API_URL: 'https://db.ygoprodeck.com/api/v7/cardinfo.php',
        BANLIST_API_URLS: {
            tcg: 'https://db.ygoprodeck.com/api/v7/cardinfo.php?banlist=tcg',
            ocg: 'https://db.ygoprodeck.com/api/v7/cardinfo.php?banlist=ocg',
            masterduel: 'https://db.ygoprodeck.com/api/v7/cardinfo.php?banlist=masterduel'
        },
        BANLIST_API_URL: 'https://db.ygoprodeck.com/api/v7/cardinfo.php?banlist=tcg', // Legacy support
        IMAGE_EXTENSIONS: ['.png', '.jpg'],
        CARD_BACK_URL: 'https://images.ygoprodeck.com/images/cards/back_high.jpg',
        // TCGplayer affiliate tag for price links (leave empty if not using affiliate program)
        TCGPLAYER_AFFILIATE_TAG: '',
        // Supabase configuration for gameplay tags (optional)
        // Set these values to enable tag display in card popups
        // Get your credentials from: https://supabase.com/dashboard/project/_/settings/api
        SUPABASE_URL: window.SUPABASE_CONFIG?.url || '',
        SUPABASE_ANON_KEY: window.SUPABASE_CONFIG?.anonKey || ''
    };

    // Data files live next to this script under /assets, so their URLs are resolved
    // from the script's own src. Page-relative paths used to be hard-coded for a
    // /pages/*.html depth, which silently 404'd (and fell back to the slower API)
    // anywhere else, e.g. the root index.html.
    const SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';

    function resolveAssetUrl(relativeToScript, fallback) {
        if (SCRIPT_URL) {
            try {
                return new URL(relativeToScript, SCRIPT_URL).href;
            } catch (error) {
                // Malformed script src — fall through to the hard-coded path.
            }
        }
        return fallback;
    }

    const BANLIST_JSON_URL = resolveAssetUrl('../data/banlist.json', '../assets/data/banlist.json');
    const GENESYS_JSON_URL = resolveAssetUrl('../data/genesys_points.json', '../assets/data/genesys_points.json');
    const DISCORD_LINKS_URL = resolveAssetUrl('../data/discord_links.json', '/assets/data/discord_links.json');
    const DECKLIST_INDEX_URL = resolveAssetUrl('../data/decklists/index.json', '../assets/data/decklists/index.json');
    const TCG_NAMES_URL = resolveAssetUrl('../data/tcg-card-names.json', '../assets/data/tcg-card-names.json');
    const DECKLIST_SCRIPT_URL = resolveAssetUrl('decklist.js', '../assets/js/decklist.js');
    const COUNTERS_SCRIPT_URL = resolveAssetUrl('side-counters.js', '../assets/js/side-counters.js');
    const TOPS_SCRIPT_URL = resolveAssetUrl('tournament-tops.js', '../assets/js/tournament-tops.js');

    // Banlist format display names and icons
    // NOTE: Full class names must be spelled out for Tailwind to detect them at build time
    const BANLIST_FORMATS = {
        tcg: {
            name: 'TCG',
            icon: 'fa-globe-americas',
            color: 'blue',
            activeClasses: 'bg-blue-600 text-white shadow-lg shadow-blue-500/30 border-2 border-blue-400',
            inactiveClasses: 'bg-gray-800 text-gray-400 border-2 border-gray-700 hover:border-gray-500 hover:text-gray-200'
        },
        ocg: {
            name: 'OCG',
            icon: 'fa-globe-asia',
            color: 'red',
            activeClasses: 'bg-red-600 text-white shadow-lg shadow-red-500/30 border-2 border-red-400',
            inactiveClasses: 'bg-gray-800 text-gray-400 border-2 border-gray-700 hover:border-gray-500 hover:text-gray-200'
        },
        masterduel: {
            name: 'Master Duel',
            icon: 'fa-gamepad',
            color: 'purple',
            activeClasses: 'bg-purple-600 text-white shadow-lg shadow-purple-500/30 border-2 border-purple-400',
            inactiveClasses: 'bg-gray-800 text-gray-400 border-2 border-gray-700 hover:border-gray-500 hover:text-gray-200'
        }
    };

    // Internal state
    const cardDataCache = {};
    const banlistCache = {
        tcg: {},
        ocg: {},
        masterduel: {}
    };
    const genesysCache = {
        tcg: {},
        ocg: {}
    };
    const genesysLowerIndex = {
        tcg: {},
        ocg: {}
    };
    let genesysPromise = null;
    const discordLinksCache = {};
    const cardTagsCache = {}; // Cache for gameplay tags by passcode
    let supabaseClient = null; // Lazy-initialized Supabase client
    let banlistData = null;
    let currentBanlistFormat = 'tcg'; // Default format
    let popup = null;
    let activePopup = null;
    let hideTimeout = null;
    let lastShown = 0;
    let currentCard = null;
    // Debug toggle for development — when true, material extraction steps are logged
    let debugMaterials = false;
    let initialized = false;

    // In-flight request registries, keyed the same way as their caches.
    // Card data and banlists are requested from many entry points at once
    // (loadCards fans out one call per card, popups, ambient backdrops), and every
    // cache here is only written *after* an await — so without these a 100-card
    // page fired 100 identical banlist.json requests and re-fetched the same card
    // once per caller that raced the cache write.
    const cardDataPromises = {};
    const cardIdPromises = {};
    const banlistPromises = {};
    // format -> { lowercased card name: status }. Card names on pages don't always
    // match the banlist's casing, and the fallback used to be a full scan of the
    // banlist per card — O(cards x banlist) on every render.
    const banlistLowerIndex = {};

    // Tag category color mapping for visual styling
    // Categories: Combat, Consistency, Disruption, Mechanics, Protection, Removal
    //
    // `fg` is the same colour as `text` but as a literal hex. The card popup needs
    // it because twelve pages load card-loader.js without output.css, where a
    // Tailwind class resolves to nothing. Do not remove `bg`/`text`/`border` —
    // card-browser.js reads them through _getUtils().
    const TAG_CATEGORY_COLORS = {
        // Combat (Red/Orange)
        combat: { bg: 'bg-red-500/10', text: 'text-red-400', border: 'border-red-500/20', fg: '#f87171' },
        // Consistency (Blue)
        consistency: { bg: 'bg-blue-500/10', text: 'text-blue-400', border: 'border-blue-500/20', fg: '#60a5fa' },
        // Disruption (Rose/Pink)
        disruption: { bg: 'bg-rose-500/10', text: 'text-rose-400', border: 'border-rose-500/20', fg: '#fb7185' },
        // Mechanics (Indigo)
        mechanics: { bg: 'bg-indigo-500/10', text: 'text-indigo-400', border: 'border-indigo-500/20', fg: '#818cf8' },
        // Protection (Teal)
        protection: { bg: 'bg-teal-500/10', text: 'text-teal-400', border: 'border-teal-500/20', fg: '#2dd4bf' },
        // Removal (Amber)
        removal: { bg: 'bg-amber-500/10', text: 'text-amber-400', border: 'border-amber-500/20', fg: '#fbbf24' },
        // Timing (Purple) - For Quick Effect, etc.
        timing: { bg: 'bg-purple-500/10', text: 'text-purple-400', border: 'border-purple-500/20', fg: '#c084fc' },
        // Cost (Cyan) - For discard/send costs
        cost: { bg: 'bg-cyan-500/10', text: 'text-cyan-400', border: 'border-cyan-500/20', fg: '#22d3ee' },
        // Economy (Emerald)
        economy: { bg: 'bg-emerald-500/10', text: 'text-emerald-400', border: 'border-emerald-500/20', fg: '#34d399' },
        // Interaction (Fuchsia)
        interaction: { bg: 'bg-fuchsia-500/10', text: 'text-fuchsia-400', border: 'border-fuchsia-500/20', fg: '#e879f9' },
        // Default
        default: { bg: 'bg-slate-700/50', text: 'text-slate-400', border: 'border-slate-600/30', fg: '#94a3b8' }
    };

    /**
     * Category of every gameplay tag: a copy of the Supabase `tags` table
     * (all 67 tags, see docs/supabase-tags.md). Wherever the database category
     * comes with the tag, that wins; this map is the fallback for callers that
     * only have a tag name. A tag that is
     * missing here lands under "Default" in those places, so add new tags too.
     */
    const KNOWN_TAG_CATEGORIES = {
        // Combat
        'ATK/DEF Modification': 'combat',
        'Battle Phase Control': 'combat',
        'Burn': 'combat',
        'Control Change': 'combat',
        'Direct Attack': 'combat',
        'Flip Control': 'combat',
        'LP Gain': 'combat',
        'Multiple Attacks': 'combat',
        'Self-Burn': 'combat',

        // Consistency
        'Draw Power': 'consistency',
        'Extender': 'consistency',
        'Miller': 'consistency',
        'Recur': 'consistency',
        'Searcher': 'consistency',

        // Cost
        'Discard for Cost': 'cost',
        'LP for Cost': 'cost',

        // Disruption
        'Discard': 'disruption',
        'Floodgate': 'disruption',
        'Hand Activation': 'disruption',
        'Hand Trap': 'disruption',
        'Negate': 'disruption',
        'Prevent Draw': 'disruption',
        'Prevent Search': 'disruption',

        // Economy
        'Foolish': 'economy',

        // Interaction
        'Removal': 'interaction',

        // Mechanics
        'Activation Condition': 'mechanics',
        'Activation Requirement': 'mechanics',
        'Activation Trigger': 'mechanics',
        'Banishment Cost': 'mechanics',
        'Battle Trigger': 'mechanics',
        'Copy Effect': 'mechanics',
        'Counter': 'mechanics',
        'Effect Trigger': 'mechanics',
        'Equip': 'mechanics',
        'Fusion Support': 'mechanics',
        'Graveyard Trigger': 'mechanics',
        'Hand Trigger': 'mechanics',
        'Level Modulation': 'mechanics',
        'Link Support': 'mechanics',
        'Material Trigger': 'mechanics',
        'Non-Respondable': 'mechanics',
        'Pendulum Support': 'mechanics',
        'Position Change': 'mechanics',
        'Quick Effect': 'mechanics',
        'Special Summon': 'mechanics',
        'Stacking': 'mechanics',
        'Summoning Restriction': 'mechanics',
        'Synchro Support': 'mechanics',
        'Trap interaction': 'mechanics',
        'Tribute': 'mechanics',
        'Tribute Effects': 'mechanics',
        'Xyz Support': 'mechanics',

        // Protection
        'Battle Protection': 'protection',
        'Cannot Be Banished': 'protection',
        'Cannot Be Tributed': 'protection',
        'Damage Protection': 'protection',
        'Destruction Protection': 'protection',
        'Effect Protection': 'protection',
        'Targeting Protection': 'protection',

        // Removal
        'Banishment': 'removal',
        'Bounce': 'removal',
        'Destruction': 'removal',
        'Monster Destruction': 'removal',
        'Send to GY': 'removal',
        'Spell Destruction': 'removal',
        'Spin': 'removal',
        'Trap Destruction': 'removal'
    };

    /**
     * Category key for a tag: the database category when the caller has it,
     * else the copy above, else 'default'.
     */
    function tagCategoryKey(tagName, dbCategory) {
        const key = dbCategory || KNOWN_TAG_CATEGORIES[tagName] || 'default';
        return String(key).toLowerCase();
    }

    /**
     * A few action names still carry Yugipedia's URL escapes ("face-2Ddown",
     * "S-2FT Zone"): -2D is "-" and -2F is "/".
     */
    function decodeActionName(name) {
        return String(name == null ? '' : name).replace(/-2D/g, '-').replace(/-2F/g, '/');
    }

    /**
     * Priority order for sorting categories
     */
    const CATEGORY_PRIORITY = {
        combat: 1,
        disruption: 2,
        removal: 3,
        interaction: 4,
        protection: 5,
        consistency: 6,
        economy: 7,
        mechanics: 8,
        timing: 9,
        cost: 10,
        default: 99
    };

    /**
     * Escape a string for interpolation into innerHTML. Defers to the shared
     * window.escapeHtml (text-utils.js) when present, with an identical inline
     * fallback for the handful of pages that don't load it.
     */
    function esc(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Render card text as real paragraphs rather than one run of <br>s, so the
     * separate effects on a card get vertical rhythm instead of running together.
     * Lines beginning with a bullet glyph get a hanging indent.
     *
     * Splits on CRLF and bare LF alike: card text arrives with CRLF from the
     * YGOProDeck API but bare LF from Supabase.
     */
    function formatCardText(str) {
        const lines = String(str == null ? '' : str).split(/\r?\n/);
        const paras = [];
        lines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed) return;
            const isBullet = /^[●•‣▪]/.test(trimmed);
            paras.push(`<p class="cp-p${isBullet ? ' cp-p-bullet' : ''}">${esc(trimmed)}</p>`);
        });
        return paras.join('') || `<p class="cp-p">${esc(str)}</p>`;
    }

    /**
     * A description section: muted uppercase heading plus a coloured rule beside
     * the text. The rule is what distinguishes Pendulum from Monster from
     * Materials — the heading itself stays neutral, so the panel doesn't carry
     * three differently-coloured headlines.
     */
    function cpSection(icon, heading, bodyHtml, ruleColor) {
        return `
            <div class="cp-section">
                <div class="cp-head"><span class="cp-head-icon">${icon}</span>${esc(heading)}</div>
                <div class="cp-body-text cp-ruled" style="--cp-rule:${ruleColor};">${bodyHtml}</div>
            </div>`;
    }

    /**
     * Helper to group tags by their category
     * @param {Array} tags - Array of tag objects
     * @returns {Object} Grouped tags { CategoryName: [TagName, ...], ... }
     */
    function groupTagsByCategory(tags) {
        const groups = {};

        tags.forEach(tag => {
            const categoryKey = tagCategoryKey(tag.tag_name, tag.tag_category);

            // Normalize category name for display (capitalize first letter)
            const displayCategory = categoryKey.charAt(0).toUpperCase() + categoryKey.slice(1);

            if (!groups[categoryKey]) {
                groups[categoryKey] = {
                    key: categoryKey,
                    display: displayCategory,
                    tags: []
                };
            }
            groups[categoryKey].tags.push(tag.tag_name);
        });

        return groups;
    }

    /**
     * Initialize Supabase client (lazy initialization)
     * @returns {Object|null} Supabase client or null if not configured
     */
    function getSupabaseClient() {
        if (supabaseClient) return supabaseClient;

        if (!CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_ANON_KEY) {
            return null; // Supabase not configured, silently skip
        }

        if (typeof supabase === 'undefined' || !supabase.createClient) {
            console.warn('[CardLoader] Supabase CDN not loaded. Tags feature unavailable.');
            return null;
        }

        try {
            supabaseClient = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
            console.log('[CardLoader] Supabase client initialized');
            return supabaseClient;
        } catch (error) {
            console.error('[CardLoader] Failed to initialize Supabase:', error);
            return null;
        }
    }

    /**
     * Fetch gameplay tags for a card by passcode
     * @param {number} passcode - Card passcode (ID)
     * @returns {Promise<Array>} Array of {tag_name, tag_category} objects
     */
    async function fetchCardTags(passcode) {
        if (!passcode) return [];

        // Check cache first
        if (cardTagsCache[passcode]) {
            return cardTagsCache[passcode];
        }

        const client = getSupabaseClient();
        if (!client) return []; // Supabase not configured

        try {
            const { data, error } = await client.rpc('get_tags_by_passcode', {
                card_passcode: parseInt(passcode)
            });

            if (error) {
                console.error('[CardLoader] Error fetching tags:', error);
                return [];
            }

            // Cache the results
            cardTagsCache[passcode] = data || [];
            return cardTagsCache[passcode];
        } catch (error) {
            console.error('[CardLoader] Failed to fetch card tags:', error);
            return [];
        }
    }

    /**
     * Fetch actions for a specific card+tag combination
     * @param {number} passcode - Card passcode (ID)
     * @param {string} tagName - Tag name to get actions for
     * @returns {Promise<Array>} Array of action names
     */
    async function fetchActionsForTag(passcode, tagName) {
        const client = getSupabaseClient();
        if (!client) return [];

        try {
            const { data, error } = await client.rpc('get_actions_for_card_tag', {
                p_passcode: parseInt(passcode),
                p_tag_name: tagName
            });

            if (error) {
                console.error('[CardLoader] Error fetching tag actions:', error);
                return [];
            }

            return (data || []).map(row => decodeActionName(row.action_name));
        } catch (error) {
            console.error('[CardLoader] Failed to fetch tag actions:', error);
            return [];
        }
    }

    // Tag action popup element and state
    let tagActionsPopup = null;

    /**
     * Show popup with actions for a clicked tag
     * @param {Event} event - Click event
     * @param {number} passcode - Card passcode
     * @param {string} tagName - Tag name
     * @param {Element} [anchor] - Element to position against; defaults to event.target
     * @param {string} [category] - The tag's category key, for the header colour
     */
    async function showTagActionsPopup(event, passcode, tagName, anchor, category) {
        event.stopPropagation();
        const anchorEl = anchor || event.target;

        // Create popup if not exists
        if (!tagActionsPopup) {
            tagActionsPopup = document.createElement('div');
            tagActionsPopup.id = 'tag-actions-popup';
            tagActionsPopup.style.cssText = `
                position: fixed;
                z-index: 10001;
                background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
                border: 1px solid #3b82f6;
                border-radius: 8px;
                padding: 10px 14px;
                max-width: 260px;
                min-width: 160px;
                box-shadow: 0 10px 40px rgba(0,0,0,0.5), 0 0 20px rgba(59, 130, 246, 0.2);
                display: none;
                font-size: 11px;
                color: #e2e8f0;
                line-height: 1.4;
            `;
            document.body.appendChild(tagActionsPopup);
        }

        // Show loading state
        tagActionsPopup.innerHTML = `
            <div class="flex items-center gap-2 text-slate-400 text-[11px]">
                <i class="fas fa-spinner fa-spin"></i>
                <span>Loading actions...</span>
            </div>
        `;
        tagActionsPopup.style.display = 'block';

        // Position near clicked element
        const rect = anchorEl.getBoundingClientRect();
        const popupX = Math.min(rect.left, window.innerWidth - 300);
        const popupY = rect.bottom + 8;
        tagActionsPopup.style.left = `${Math.max(10, popupX)}px`;
        tagActionsPopup.style.top = `${popupY}px`;

        // Fetch actions
        const actions = await fetchActionsForTag(passcode, tagName);

        // Same colour as the pill that was clicked
        const colors = TAG_CATEGORY_COLORS[tagCategoryKey(tagName, category)] || TAG_CATEGORY_COLORS.default;

        if (actions.length === 0) {
            tagActionsPopup.innerHTML = `
                <div class="text-slate-400 italic text-[10px]">No actions found for this tag.</div>
            `;
        } else {
            tagActionsPopup.innerHTML = `
                <div class="mb-1.5 pb-1.5 border-b border-slate-600/30">
                    <span style="font-size: 9px;" class="uppercase font-bold ${colors.text} tracking-wider opacity-80">${esc(tagName)}</span>
                </div>
                <ul class="space-y-1.5">
                    ${actions.map(action => `
                        <li class="flex items-start gap-2.5">
                            <div class="w-1 h-1 rounded-full bg-blue-500/50 mt-[6px] shrink-0"></div>
                            <span class="text-slate-300 leading-tight">${esc(action)}</span>
                        </li>
                    `).join('')}
                </ul>
            `;
        }

        // Reposition if goes off-screen
        const popupRect = tagActionsPopup.getBoundingClientRect();
        if (popupRect.bottom > window.innerHeight - 10) {
            tagActionsPopup.style.top = `${rect.top - popupRect.height - 8}px`;
        }
        if (popupRect.right > window.innerWidth - 10) {
            tagActionsPopup.style.left = `${window.innerWidth - popupRect.width - 10}px`;
        }
    }

    /**
     * Hide the tag actions popup
     */
    function hideTagActionsPopup() {
        if (tagActionsPopup) {
            tagActionsPopup.style.display = 'none';
        }
    }

    // Monotonic counter behind the tag-group element ids. Date.now() collided
    // whenever two tag sections rendered in the same millisecond, which produced
    // duplicate element ids and made the wrong group expand.
    let tagSectionInstanceCounter = 0;

    // One delegated listener drives the whole tags section: category toggles, tag
    // action popups, and dismissing the popup on an outside click.
    document.addEventListener('click', (e) => {
        const target = e.target instanceof Element ? e.target : null;

        const toggle = target && target.closest('[data-tag-group-toggle]');
        if (toggle) {
            const content = document.getElementById(toggle.dataset.tagGroupToggle);
            const icon = toggle.querySelector('.toggle-icon');
            if (content) {
                const collapsed = content.classList.toggle('cp-hidden');
                if (icon) {
                    icon.classList.toggle('fa-chevron-down', !collapsed);
                    icon.classList.toggle('fa-chevron-right', collapsed);
                }
            }
            return;
        }

        const trigger = target && target.closest('.tag-action-trigger');
        if (trigger) {
            showTagActionsPopup(e, trigger.dataset.tagPasscode, trigger.dataset.tagName, trigger, trigger.dataset.tagCategory);
            return;
        }

        if (tagActionsPopup && !tagActionsPopup.contains(e.target)) {
            hideTagActionsPopup();
        }
    });

    // Still exposed for any page-level markup that calls it directly.
    window.showTagActionsPopup = showTagActionsPopup;

    /**
     * Format tags section HTML for card popup
     * @param {Array} tags - Array of {tag_name, tag_category} objects
     * @param {number} passcode - Optional card passcode for action lookups
     * @param {Object} [options]
     * @param {boolean} [options.bare=false] - true omits the divider and heading,
     *        for callers that already render their own (the popup's Details tab).
     * @returns {string} HTML string for tags section
     */
    function formatTagsSection(tags, passcode = null, options = {}) {
        if (!tags || tags.length === 0) return '';
        const bare = options.bare === true;

        // The database's own "Hand Trap" tag. Monster hand traps carry it as a
        // card-level tag (cardtags), trap hand traps through their actions;
        // get_tags_by_passcode returns both.
        const isHandTrap = tags.some(t => t.tag_name === 'Hand Trap');

        // Group tags by category
        const groups = groupTagsByCategory(tags);
        const sortedKeys = Object.keys(groups).sort((a, b) => {
            const prioA = CATEGORY_PRIORITY[groups[a].key] || 99;
            const prioB = CATEGORY_PRIORITY[groups[b].key] || 99;
            return prioA - prioB;
        });

        // Generate unique IDs for this popup instance
        const instanceId = ++tagSectionInstanceCounter;

        const tagGroupsHtml = sortedKeys.map((key, index) => {
            const group = groups[key];
            const colors = TAG_CATEGORY_COLORS[group.key] || TAG_CATEGORY_COLORS.default;
            const groupId = `tag-group-${instanceId}-${index}`;

            // Category colour rides in as a custom property so the pill still
            // colours correctly on the pages that don't load output.css.
            const tagsList = group.tags.map(t => {
                const tagHtml = esc(t);

                if (passcode) {
                    // Clickable pill — the delegated listener reads the passcode and
                    // tag name back off the dataset.
                    return `
                        <button
                            type="button"
                            class="tag-action-trigger cp-tag"
                            style="--tag-fg:${colors.fg};"
                            data-tag-passcode="${esc(passcode)}"
                            data-tag-name="${tagHtml}"
                            data-tag-category="${esc(group.key)}"
                            title="Click to view actions for ${tagHtml}"
                        >${tagHtml}<i class="fas fa-search"></i></button>`;
                }
                // Non-clickable pill
                return `<span class="cp-tag" style="--tag-fg:${colors.fg};">${tagHtml}</span>`;
            }).join('');

            return `
                <div class="cp-taggroup">
                    <button
                        type="button"
                        class="cp-tagtoggle"
                        style="--tag-fg:${colors.fg};"
                        data-tag-group-toggle="${groupId}"
                        title="Click to expand ${esc(group.display)}"
                    >
                        <i class="fas fa-chevron-right toggle-icon"></i>
                        ${esc(group.display)}
                        <span class="cp-count">(${group.tags.length})</span>
                    </button>
                    <div id="${groupId}" class="cp-taglist cp-hidden">
                        ${tagsList}
                    </div>
                </div>`;
        }).join('');

        // Add special Hand Trap indicator if detected
        const handTrapBadge = isHandTrap
            ? '<div><span class="cp-handtrap">✋ Hand Trap</span></div>'
            : '';

        if (!tagGroupsHtml && !handTrapBadge) return '';

        const inner = `${handTrapBadge}<div>${tagGroupsHtml}</div>`;
        if (bare) return inner;

        return `
            <div class="cp-divider">
                <div class="cp-head">🏷️ Gameplay Tags</div>
                ${inner}
            </div>
        `;
    }

    /**
     * Initialize the card loader system
     * Call this once when the page loads
     */
    function init() {
        if (initialized) {
            console.log('CardLoader already initialized, skipping');
            return;
        }
        initialized = true;
        fetchGenesysData();
        createPopup();
        setupGlobalClickListener();
        console.log('CardLoader initialized');
        loadSuggestionForm();
    }

    /**
     * Pull in the popup's stylesheet. Resolved from this script's own URL so it
     * works at any page depth, unlike ensureBackdropStylesheet's hardcoded
     * '../assets/css/' path.
     */
    function ensurePopupStylesheet() {
        if (document.querySelector('link[data-card-popup-styles]')) return;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = resolveAssetUrl('../css/card-popup.css', '../assets/css/card-popup.css');
        link.dataset.cardPopupStyles = 'true';
        document.head.appendChild(link);
    }

    /**
     * Creates the popup element if it doesn't exist
     */
    function createPopup() {
        ensurePopupStylesheet();
        popup = document.getElementById('shared-card-popup');

        // Helper to apply responsive constraints
        const applyConstraints = (el) => {
            // Mobile: 90vw width (almost full screen), Desktop: 420px max
            // Check if mobile (< 768px)
            const isMobile = window.innerWidth < 768;
            if (isMobile) {
                el.style.maxWidth = '90vw';
                el.style.width = '90vw';
            } else {
                el.style.maxWidth = '420px';
                el.style.width = '100%';
            }
            // Max height with some margin for viewport
            el.style.maxHeight = 'calc(100vh - 40px)';
            // Allow text to wrap and handle overflow
            el.style.wordWrap = 'break-word';
            el.style.overflowWrap = 'break-word';
        };

        if (popup) {
            applyConstraints(popup);
            return;
        }

        popup = document.createElement('div');
        popup.id = 'shared-card-popup';
        // Surface, type, colour and the fade transition all come from
        // card-popup.css. In particular the old 'text-white' class here was what
        // made every description render in pure #fff — the one element brighter
        // than anything around it. Nothing Tailwind-dependent is left, so the
        // popup also renders correctly on the pages that don't load output.css.
        popup.style.position = 'fixed';
        popup.style.zIndex = '10000';
        popup.style.display = 'none';
        applyConstraints(popup);

        // Re-apply constraints on resize
        window.addEventListener('resize', () => {
            if (popup) applyConstraints(popup);
        });

        // Keep popup open when hovering over it (Desktop)
        popup.addEventListener('mouseenter', () => {
            if (hideTimeout) clearTimeout(hideTimeout);
        });
        popup.addEventListener('mouseleave', () => {
            hidePopup();
        });

        document.body.appendChild(popup);
    }

    /**
     * Large Image Modal (Lightbox)
     */
    let largeImageModal = null;
    // Handle for the fade-out timer, so reopening the modal within the 300ms
    // transition doesn't get hidden again by the previous close's pending timeout.
    let largeImageHideTimer = null;

    function createLargeImageModal() {
        if (largeImageModal) return;

        largeImageModal = document.createElement('div');
        largeImageModal.id = 'large-image-modal';
        largeImageModal.className = 'fixed inset-0 bg-black/85 flex items-center justify-center p-4 opacity-0 pointer-events-none transition-opacity duration-300 backdrop-blur-sm';
        largeImageModal.style.zIndex = '99999';

        // Close on ANY click
        largeImageModal.onclick = () => hideLargeImageModal();

        largeImageModal.innerHTML = `
            <div class="relative flex flex-col items-center justify-center w-full h-full">
                <!-- Reduced size: max-h-[80vh], max-w-[80vw] -->
                <img id="large-card-image" src="" alt="Card Art" class="object-contain rounded-lg shadow-[0_0_50px_rgba(0,0,0,0.5)] border border-slate-700 transform scale-95 transition-transform duration-300 cursor-zoom-out" style="max-height: 85vh; max-width: 85vw; width: auto;" title="Click to close">
                <button class="mt-6 px-6 py-2 bg-slate-800/80 hover:bg-slate-700 text-white rounded-full border border-slate-600 transition-all font-semibold shadow-lg backdrop-blur-md flex items-center gap-2 group">
                    <i class="fas fa-times text-slate-400 group-hover:text-white transition-colors"></i> Close
                </button>
            </div>
        `;
        document.body.appendChild(largeImageModal);
    }

    function displayLargeImage(imgUrl) {
        if (!largeImageModal) createLargeImageModal();

        if (largeImageHideTimer) {
            clearTimeout(largeImageHideTimer);
            largeImageHideTimer = null;
        }

        const img = largeImageModal.querySelector('img');
        img.src = imgUrl;

        // Apply desktop constraints via JS to ensure they happen regardless of CSS build
        if (window.innerWidth >= 768) {
            img.style.maxWidth = '360px';
        } else {
            img.style.maxWidth = '85vw';
        }

        largeImageModal.style.display = 'flex';
        // Trigger reflow
        requestAnimationFrame(() => {
            largeImageModal.classList.remove('opacity-0', 'pointer-events-none');
            img.classList.remove('scale-95');
            img.classList.add('scale-100');
        });
    }

    async function showLargeImageModal(cardName, event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        // Hide any active popup immediately
        hidePopup();
        if (activePopup) activePopup.style.display = 'none'; // Force hide if animation/delay issues

        // Fetch image URL
        const imgUrl = await getCardImageUrl(cardName);
        if (!imgUrl) {
            console.error('Could not find image for', cardName);
            return;
        }

        displayLargeImage(imgUrl);
    }

    function showLargeImageByUrl(imgUrl, event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        hidePopup();
        if (activePopup) activePopup.style.display = 'none';

        displayLargeImage(imgUrl);
    }

    function hideLargeImageModal() {
        if (!largeImageModal) return;

        largeImageModal.classList.add('opacity-0', 'pointer-events-none');
        const img = largeImageModal.querySelector('img');
        if (img) {
            img.classList.remove('scale-100');
            img.classList.add('scale-95');
        }

        if (largeImageHideTimer) clearTimeout(largeImageHideTimer);
        largeImageHideTimer = setTimeout(() => {
            largeImageModal.style.display = 'none';
            largeImageHideTimer = null;
        }, 300);
    }

    // Export internal functions to global CardLoader object immediately if it exists (for inline HTML handlers)
    window.CardLoader = window.CardLoader || {};
    window.CardLoader.showLargeImageByName = showLargeImageModal;
    window.CardLoader.showLargeImageByUrl = showLargeImageByUrl;
    window.CardLoader.hideLargeImageModal = hideLargeImageModal;
    window.CardLoader.showPopupByName = showPopupByName;

    /**
     * Setup global click listener to close popup
     */
    function setupGlobalClickListener() {
        document.addEventListener('click', (event) => {
            // Don't hide popup if clicking inside it
            if (popup && popup.contains(event.target)) {
                return;
            }
            hidePopup();

            // Close Large Image Modal if clicking outside image (redundant check but safe)
            if (largeImageModal && largeImageModal.style.display !== 'none' && event.target === largeImageModal) {
                hideLargeImageModal();
            }
        });

        // Close on Escape key
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                hidePopup();
                hideLargeImageModal();
            }
        });
    }

    // The injected form's <section>; set once loadSuggestionForm has run.
    let suggestionSection = null;
    let suggestionFormLoad = null;

    /**
     * Fetches and injects the suggestion form into the page (once; later calls
     * share the first load).
     */
    function loadSuggestionForm() {
        if (!suggestionFormLoad) suggestionFormLoad = injectSuggestionForm();
        return suggestionFormLoad;
    }

    function pageSuggestionTitle() {
        const h1 = document.querySelector('h1');
        return h1 ? h1.innerText : document.title;
    }

    function setSuggestionFormOpen(open) {
        const toggleBtn = document.getElementById('toggle-form-btn');
        const formContainer = document.getElementById('suggestion-form-container');
        formContainer.style.display = open ? 'block' : 'none';
        toggleBtn.innerHTML = open
            ? '<i class="fas fa-times mr-2"></i> Hide Suggestion Form'
            : '<i class="fas fa-edit mr-2"></i> Suggest an Improvement';
    }

    /**
     * Opens the page's suggestion form right after `anchor` (instead of at the
     * bottom of the page), with `context` naming the block in page_context so
     * the suggestion arrives saying what it's about. Hiding the form sends it
     * back to the bottom with the plain page title again. Used by the
     * [data-suggest] links on blocks that can't be edited in place: checkers,
     * combo labs, cross-engine panels.
     */
    async function openSuggestionForm(context, anchor) {
        await loadSuggestionForm();
        if (!suggestionSection) return;
        if (anchor) anchor.after(suggestionSection);

        const title = pageSuggestionTitle();
        document.getElementById('form-page-context').value = context ? `${title} — ${context}` : title;
        const textarea = document.getElementById('suggestion-text');
        textarea.placeholder = context
            ? `What would you improve in "${context}"?`
            : "e.g., 'The combo section is missing a key line...'";
        setSuggestionFormOpen(true);
        textarea.focus({ preventScroll: true });
        suggestionSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    // Delegated, so links rendered after load (combo guides, cross-engine
    // panels) work without wiring. [data-suggest-anchor] marks the block the
    // form should open after; otherwise it opens right after the link's parent.
    document.addEventListener('click', (event) => {
        const link = event.target.closest('[data-suggest]');
        if (!link) return;
        event.preventDefault();
        openSuggestionForm(link.dataset.suggest, link.closest('[data-suggest-anchor]') || link.parentElement);
    });

    async function injectSuggestionForm() {
        // Non-content utility pages ("suggest an edit to THIS page" doesn't
        // make sense on a directory listing, the moderator-only admin panel,
        // a user's own replay library, or a dev/testing mockup) — same opt-out
        // convention as the pre-existing index skip, extended to admin.html,
        // My-Replays.html and data-page="dev".
        if (['index', 'admin', 'my-replays', 'dev'].includes(document.body.dataset.page)) {
            console.log(`Skipping suggestion form on ${document.body.dataset.page} page`);
            return;
        }

        // Check if form already exists to prevent duplicates
        const existingToggle = document.getElementById('toggle-form-btn');
        if (existingToggle) {
            console.log('Suggestion form already loaded, skipping injection.');
            suggestionSection = existingToggle.closest('section') || existingToggle.parentElement;
            return;
        }

        try {
            const injectionPoint = document.body;
            if (!injectionPoint) {
                console.log('Form injection point not found.');
                return;
            }

            const response = await fetch('suggestion-form.html');
            if (!response.ok) {
                throw new Error('suggestion-form.html not found. Status: ' + response.status);
            }

            const formHTML = await response.text();
            const formSection = document.createElement('section');
            formSection.innerHTML = formHTML;
            // The Ko-fi row (site-footer.js) stays the last thing on the page.
            const placeAtBottom = () =>
                injectionPoint.insertBefore(formSection, injectionPoint.querySelector(':scope > .site-support'));
            placeAtBottom();

            const toggleBtn = document.getElementById('toggle-form-btn');
            const formContainer = document.getElementById('suggestion-form-container');
            const contextField = document.getElementById("form-page-context");

            if (!toggleBtn || !formContainer || !contextField) {
                console.error('Form toggle elements not found after injection.');
                return;
            }

            suggestionSection = formSection;

            toggleBtn.addEventListener('click', () => {
                const isHidden = formContainer.style.display === 'none';
                setSuggestionFormOpen(isHidden);
                // Opened under a block by openSuggestionForm: hiding it sends
                // it back to the bottom as the plain page-wide form.
                if (!isHidden && formSection.parentElement !== injectionPoint) {
                    placeAtBottom();
                    contextField.value = pageSuggestionTitle();
                    document.getElementById('suggestion-text').placeholder = "e.g., 'The combo section is missing a key line...'";
                }
            });

            contextField.value = pageSuggestionTitle();

        } catch (error) {
            console.error('Failed to load suggestion form:', error);
        }
    }

    /**
     * Fetch banlist data from YGOProDeck API
     * @param {string} format - The format to fetch ('tcg', 'ocg', or 'masterduel')
     * @returns {Promise<Object>} Object mapping card names to their banlist status
     */
    async function fetchBanlistData(format = 'tcg') {
        // Validate format
        if (!CONFIG.BANLIST_API_URLS[format]) {
            console.warn(`[CardLoader] Invalid banlist format: ${format}, defaulting to tcg`);
            format = 'tcg';
        }

        // Return cached data if available
        if (banlistCache[format] && Object.keys(banlistCache[format]).length > 0) {
            return banlistCache[format];
        }

        // Share one request across every concurrent caller for this format.
        if (!banlistPromises[format]) {
            banlistPromises[format] = loadBanlistData(format)
                .then(banlistMap => {
                    // Don't pin a transient failure (empty map) for the page's life.
                    if (Object.keys(banlistMap).length > 0) cacheBanlist(format, banlistMap);
                    return banlistMap;
                })
                .finally(() => { delete banlistPromises[format]; });
        }

        return banlistPromises[format];
    }

    /**
     * Store a resolved banlist plus its lowercase lookup index.
     */
    function cacheBanlist(format, banlistMap) {
        banlistCache[format] = banlistMap;
        const index = {};
        for (const [name, status] of Object.entries(banlistMap)) {
            index[name.toLowerCase()] = status;
        }
        banlistLowerIndex[format] = index;
    }

    /**
     * Case-insensitive banlist lookup against the cached index.
     * @param {string} cardName
     * @param {string} format - Banlist format the map came from
     * @param {Object} banlistMap - The map returned by fetchBanlistData
     * @returns {string|null} 'Forbidden' | 'Limited' | 'Semi-Limited' | null
     */
    function lookupBanlistStatus(cardName, format, banlistMap) {
        if (!cardName || !banlistMap) return null;
        if (banlistMap[cardName]) return banlistMap[cardName];
        const index = banlistLowerIndex[format];
        if (index) return index[cardName.toLowerCase()] || null;
        // Map was passed in without having been cached (shouldn't happen) — scan.
        const lowerName = cardName.toLowerCase();
        for (const [key, status] of Object.entries(banlistMap)) {
            if (key.toLowerCase() === lowerName) return status;
        }
        return null;
    }

    /**
     * Load a format's banlist from the local JSON file, falling back to the API.
     * Callers should go through fetchBanlistData, which caches and dedupes.
     * @returns {Promise<Object>} name -> status map; empty object on failure
     */
    async function loadBanlistData(format) {
        try {
            // First, try to load from local banlist.json (primary source - manually maintained)
            console.log(`[CardLoader] Fetching ${format.toUpperCase()} banlist from local JSON...`);
            const localResponse = await fetch(BANLIST_JSON_URL);

            if (localResponse.ok) {
                const localData = await localResponse.json();

                // Check if there's a scheduled next banlist and if its effective date has passed
                let activeBanlistData = localData[format];
                let banlistVersion = 'current';

                if (localData.nextBanlist && localData.nextBanlist.effectiveDate && localData.nextBanlist[format]) {
                    const effectiveDate = new Date(localData.nextBanlist.effectiveDate);
                    const now = new Date();

                    // Use next banlist if we've reached or passed the effective date
                    if (now >= effectiveDate) {
                        activeBanlistData = localData.nextBanlist[format];
                        banlistVersion = `scheduled (effective ${localData.nextBanlist.effectiveDate})`;
                        console.log(`[CardLoader] Using scheduled ${format.toUpperCase()} banlist effective from ${localData.nextBanlist.effectiveDate}`);
                    } else {
                        // Calculate days until the new banlist takes effect
                        const daysUntil = Math.ceil((effectiveDate - now) / (1000 * 60 * 60 * 24));
                        console.log(`[CardLoader] New ${format.toUpperCase()} banlist scheduled in ${daysUntil} day(s) (${localData.nextBanlist.effectiveDate})`);
                    }
                }

                if (activeBanlistData) {
                    const banlistMap = {};

                    // Process forbidden cards
                    if (activeBanlistData.forbidden && Array.isArray(activeBanlistData.forbidden)) {
                        activeBanlistData.forbidden.forEach(cardName => {
                            banlistMap[cardName] = 'Forbidden';
                        });
                    }

                    // Process limited cards
                    if (activeBanlistData.limited && Array.isArray(activeBanlistData.limited)) {
                        activeBanlistData.limited.forEach(cardName => {
                            banlistMap[cardName] = 'Limited';
                        });
                    }

                    // Process semi-limited cards
                    if (activeBanlistData.semiLimited && Array.isArray(activeBanlistData.semiLimited)) {
                        activeBanlistData.semiLimited.forEach(cardName => {
                            banlistMap[cardName] = 'Semi-Limited';
                        });
                    }

                    console.log(`[CardLoader] ${format.toUpperCase()} banlist loaded (${banlistVersion}). Total restricted cards:`, Object.keys(banlistMap).length);
                    return banlistMap;
                }
            }

            // Fallback to API if local file fails or is missing
            console.log(`[CardLoader] Local banlist not found, falling back to API for ${format.toUpperCase()}...`);
            const response = await fetch(CONFIG.BANLIST_API_URLS[format]);

            if (!response.ok) {
                throw new Error(`Banlist API returned status ${response.status}`);
            }

            const data = await response.json();

            if (!data.data || !Array.isArray(data.data)) {
                throw new Error('Invalid banlist API response format');
            }

            // Determine which banlist_info key to use based on format
            const banlistKey = format === 'tcg' ? 'ban_tcg' :
                format === 'ocg' ? 'ban_ocg' :
                    'ban_masterduel';

            // Create a map of card name -> banlist status
            const banlistMap = {};
            data.data.forEach(card => {
                if (card.banlist_info && card.banlist_info[banlistKey]) {
                    const status = card.banlist_info[banlistKey];
                    // Map API status to our format
                    if (status === 'Banned') {
                        banlistMap[card.name] = 'Forbidden';
                    } else if (status === 'Limited') {
                        banlistMap[card.name] = 'Limited';
                    } else if (status === 'Semi-Limited') {
                        banlistMap[card.name] = 'Semi-Limited';
                    }
                }
            });

            console.log(`[CardLoader] ${format.toUpperCase()} banlist loaded from API. Total restricted cards:`, Object.keys(banlistMap).length);
            return banlistMap;
        } catch (error) {
            console.error(`Failed to fetch ${format} banlist data:`, error);
            // Return empty object on error
            return {};
        }
    }

    /**
     * Fetch Genesys format points from local JSON, falling back gracefully
     */
    async function fetchGenesysData() {
        if (genesysCache.tcg && Object.keys(genesysCache.tcg).length > 0) {
            return genesysCache;
        }

        if (!genesysPromise) {
            genesysPromise = fetch(GENESYS_JSON_URL)
                .then(response => {
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    return response.json();
                })
                .then(data => {
                    if (data && data.tcg) {
                        genesysCache.tcg = data.tcg || {};
                        genesysCache.ocg = data.ocg || {};
                        const lowerTcg = {};
                        for (const [name, pts] of Object.entries(genesysCache.tcg)) {
                            lowerTcg[name.toLowerCase()] = pts;
                        }
                        genesysLowerIndex.tcg = lowerTcg;
                        const lowerOcg = {};
                        for (const [name, pts] of Object.entries(genesysCache.ocg)) {
                            lowerOcg[name.toLowerCase()] = pts;
                        }
                        genesysLowerIndex.ocg = lowerOcg;
                        console.log(`[CardLoader] Genesys points loaded. TCG: ${Object.keys(genesysCache.tcg).length}, OCG: ${Object.keys(genesysCache.ocg).length}`);
                    }
                    return genesysCache;
                })
                .catch(error => {
                    console.warn('[CardLoader] Failed to fetch Genesys points JSON:', error);
                    return genesysCache;
                })
                .finally(() => {
                    genesysPromise = null;
                });
        }

        return genesysPromise;
    }

    /**
     * Get Genesys points for a card name
     * @param {string} cardName
     * @param {string} format - 'tcg' or 'ocg' (defaults to currentBanlistFormat)
     * @returns {number} Point cost (0 if legal with 0 cost or unknown)
     */
    function getGenesysPoints(cardName, format = currentBanlistFormat) {
        if (!cardName) return 0;
        const region = (format === 'ocg') ? 'ocg' : 'tcg';
        const map = genesysCache[region];
        if (map && map[cardName] !== undefined) return map[cardName];
        const lowerIdx = genesysLowerIndex[region];
        if (lowerIdx && lowerIdx[cardName.toLowerCase()] !== undefined) return lowerIdx[cardName.toLowerCase()];
        // Check cardDataCache misc_info if populated from live API
        const cardInfo = cardDataCache[cardName];
        if (cardInfo && cardInfo.misc_info && cardInfo.misc_info[0]) {
            const misc = cardInfo.misc_info[0];
            const pts = (region === 'ocg') ? misc.genesys_ocg_points : misc.genesys_points;
            if (typeof pts === 'number') return pts;
        }
        return 0;
    }

    /**
     * Formats the Genesys Points chip HTML
     * @param {number} points
     * @returns {string} HTML markup
     */
    function formatGenesysBadge(points) {
        let tierClass = 'cp-genesys-zero';
        if (points >= 50) {
            tierClass = 'cp-genesys-high';
        } else if (points >= 20) {
            tierClass = 'cp-genesys-mid';
        } else if (points > 0) {
            tierClass = 'cp-genesys-low';
        }

        const title = points === 0
            ? 'Genesys Format: 0 points'
            : `Genesys Format: ${points} points (100 pts deck cap)`;

        return `<span id="popup-genesys-points" class="cp-chip cp-chip-genesys ${tierClass}" title="${title}"><i class="fas fa-cube"></i>${points} pts</span>`;
    }

    /**
     * Attach the popup click handler once per container. Containers are re-rendered
     * on format/tab switches; without the guard the handlers stack and showPopup's
     * toggle behaviour makes the popup open and immediately close again.
     * @param {Element} container
     * @param {string} cardName - Kept on the container, not captured in the closure,
     *        so a container reused for a different card opens the right popup.
     * @param {boolean} preventDefault - Desktop suppresses link navigation.
     */
    function attachPopupHandler(container, cardName, preventDefault) {
        container.dataset.clCardName = cardName;
        if (container.dataset.clPopupBound === 'true') return;
        container.dataset.clPopupBound = 'true';
        container.addEventListener('click', (event) => {
            if (preventDefault) event.preventDefault();
            event.stopPropagation();
            showPopup(event, container.dataset.clCardName);
        });
    }

    /**
     * Load a single card into a container
     */
    async function loadCard(cardName, containerId) {
        console.log('[CardLoader] loadCard called for:', cardName, 'container:', containerId);
        const container = document.getElementById(containerId);
        if (!container) {
            console.warn(`Container not found: ${containerId}`);
            return;
        }

        // Handle dummy cards (e.g. "dummy-0", "Any Water Card", "Any Card")
        // Checks if name starts with 'dummy-' or 'any ' (case insensitive)
        const lowerName = cardName.toLowerCase();
        if (lowerName.startsWith('dummy-') || lowerName.startsWith('any ')) {
            const dummyInfo = {
                id: cardName,
                name: cardName, // Keeps the capitalization passed in (e.g., "Any Water Card")
                desc: 'A generic placeholder card used to represent non-specific requirements.',
                type: 'Normal Monster', // Default type to ensure popup works
                race: 'Normal', // Default race
                is_dummy: true,
                hosted_image_url: CONFIG.CARD_BACK_URL
            };

            cardDataCache[cardName] = dummyInfo;

            // Allow popup on dummy cards so users can see the name they clicked
            attachPopupHandler(container, cardName, false);

            displayCardImage(dummyInfo, container);
            return;
        }

        // Mobile taps to show the popup; desktop clicks, and additionally suppresses
        // link navigation on the way.
        const isMobile = window.innerWidth <= 768 || 'ontouchstart' in window;
        attachPopupHandler(container, cardName, !isMobile);

        try {
            // fetchCardData() caches records without hosted_image_url (popups and
            // cropped-art lookups go through it too), so only short-circuit on a
            // record that already has one. Otherwise fetchCardData() returns the
            // cached record without a network call and the URL is added below.
            const cached = cardDataCache[cardName];
            if (cached && cached.hosted_image_url) {
                displayCardImage(cached, container);
                return;
            }

            const cardInfo = await fetchCardData(cardName);

            if (cardInfo) {
                cardInfo.hosted_image_url = `${CONFIG.IMAGE_BASE_URL}/${encodeURIComponent(cardInfo.id)}.png`;
                cardDataCache[cardName] = cardInfo;
                displayCardImage(cardInfo, container);
            } else {
                throw new Error('Card data not found');
            }
        } catch (error) {
            console.error(`Failed to load card "${cardName}":`, error);
            container.innerHTML = `<div class="card-placeholder">${esc(cardName)}</div>`;
        }
    }

    /**
     * Load multiple cards at once
     */
    async function loadCards(cardMap) {
        console.log('[CardLoader] loadCards called with:', cardMap);
        const promises = Object.entries(cardMap).map(([containerId, cardName]) =>
            loadCard(cardName, containerId)
        );
        await Promise.all(promises);
    }

    /**
     * Get card image URL by name
     * @param {string} cardName
     * @param {boolean} [urgent] - fetch the image ahead of the page's other pictures
     */
    async function getCardImageUrl(cardName, urgent = false) {
        try {
            const cardInfo = await fetchCardData(cardName);
            if (!cardInfo) return null;
            const gcsUrl = `${CONFIG.IMAGE_BASE_URL}/${encodeURIComponent(cardInfo.id)}.png`;
            const fallbackUrl = `https://images.ygoprodeck.com/images/cards/${cardInfo.id}.jpg`;
            // Test GCS URL; resolve with ygoprodeck CDN if the bucket image is missing
            return new Promise(resolve => {
                const img = new Image();
                if (urgent) img.fetchPriority = 'high';
                img.onload = () => resolve(gcsUrl);
                img.onerror = () => resolve(fallbackUrl);
                img.src = gcsUrl;
            });
        } catch (error) {
            console.error(`Failed to get image URL for "${cardName}":`, error);
            return null;
        }
    }

    /**
     * Resolve the cropped (art-only, no frame/text) image URL for a card ID.
     * Same GCS-first-then-CDN-fallback dance as getCardImageUrl, since our own
     * cards_cropped mirror is still being backfilled card-by-card. ygoprodeck's
     * own cards_cropped mirror is also incomplete for some cards, so as a last
     * resort fall back to the full (uncropped) image, which is reliably present
     * on both hosts — better a framed card than no art at all.
     */
    function resolveCroppedImageUrl(cardId) {
        const gcsCroppedUrl = `${CONFIG.CROPPED_IMAGE_BASE_URL}/${encodeURIComponent(cardId)}.png`;
        const cdnCroppedUrl = `https://images.ygoprodeck.com/images/cards_cropped/${cardId}.jpg`;
        const fullFallbackUrl = `https://images.ygoprodeck.com/images/cards/${cardId}.jpg`;
        return new Promise(resolve => {
            const gcsImg = new Image();
            gcsImg.onload = () => resolve(gcsCroppedUrl);
            gcsImg.onerror = () => {
                const cdnImg = new Image();
                cdnImg.onload = () => resolve(cdnCroppedUrl);
                cdnImg.onerror = () => resolve(fullFallbackUrl);
                cdnImg.src = cdnCroppedUrl;
            };
            gcsImg.src = gcsCroppedUrl;
        });
    }

    /**
     * Get cropped (art-only) card image URL by name — used for background/backdrop styling.
     */
    async function getCardCroppedImageUrl(cardName) {
        try {
            const cardInfo = await fetchCardData(cardName);
            if (!cardInfo) return null;
            return resolveCroppedImageUrl(cardInfo.id);
        } catch (error) {
            console.error(`Failed to get cropped image URL for "${cardName}":`, error);
            return null;
        }
    }

    // Tracks which archetype the ambient backdrop has already been initialized for,
    // so repeated calls (e.g. from multiple sections on the same page) are no-ops.
    let ambientBackdropInitializedFor = null;

    // Card art is immutable once uploaded, so a resolved ambient pair is cached
    // (by archetype name / page key) far longer than typical HTTP caching would
    // allow — this is what makes repeat visits show the backdrop instantly,
    // synchronously, with zero network round trips.
    const AMBIENT_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

    function readAmbientCache(key) {
        try {
            const raw = localStorage.getItem(`cl-ambient:${key}`);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !Array.isArray(parsed.urls) || !parsed.urls.length) return null;
            if (Date.now() - parsed.ts > AMBIENT_CACHE_TTL_MS) return null;
            return parsed.urls;
        } catch (error) {
            return null;
        }
    }

    function writeAmbientCache(key, urls) {
        try {
            localStorage.setItem(`cl-ambient:${key}`, JSON.stringify({ urls, ts: Date.now() }));
        } catch (error) {
            // Quota exceeded or storage disabled (e.g. private browsing) — the
            // backdrop still works, it just re-fetches every visit.
        }
    }

    function applyAmbientUrls(urls) {
        document.documentElement.style.setProperty('--art-ambient-1', `url("${urls[0]}")`);
        document.documentElement.style.setProperty('--art-ambient-2', `url("${urls[1] || urls[0]}")`);
    }

    /**
     * Injects a subtle two-corner card-art glow fixed behind the whole page for the
     * given archetype. Self-contained: creates its own DOM nodes and pulls in the
     * shared stylesheet if missing, so pages don't need any markup changes to opt in.
     */
    async function initAmbientBackdrop(archetypeName) {
        if (!archetypeName || ambientBackdropInitializedFor === archetypeName) return;
        ambientBackdropInitializedFor = archetypeName;

        ensureBackdropStylesheet();
        ensureBackdropElements();
        applyBackdropThemeTint();

        // Cache hit: apply synchronously, no network round trip at all — this is
        // the common case for anyone who has visited this archetype's pages before.
        const cacheKey = `archetype:${archetypeName}`;
        const cached = readAmbientCache(cacheKey);
        if (cached) {
            applyAmbientUrls(cached);
            return;
        }

        try {
            // Prefer Supabase (same source as the archetype cards browser) so the
            // backdrop stays consistent with the rest of the site; fall back to the
            // YGOProDeck API if Supabase isn't configured or has no rows yet.
            let cards = null;
            const supabaseCards = await fetchArchetypeCardsFromSupabase(archetypeName);
            if (supabaseCards && supabaseCards.length > 0) {
                cards = supabaseCards.map(mapSupabaseCardToApiFormat);
            } else if (await isApiArchetype(archetypeName) === false) {
                cards = [];
            } else {
                const apiUrl = `${CONFIG.API_URL}?archetype=${encodeURIComponent(archetypeName)}`;
                const res = await fetch(apiUrl);
                if (!res.ok) throw new Error(`Archetype API status ${res.status}`);
                const json = await res.json();
                cards = json.data || [];
            }

            const EXTRA_DECK_TYPES = ['Fusion Monster', 'Synchro Monster', 'XYZ Monster', 'Link Monster'];
            const isMonster = c => /Monster/.test(c.type || '');

            // De-dupe by card ID before picking — Yu-Gi-Oh card databases (Supabase
            // and YGOProDeck alike) commonly carry multiple rows for the same card
            // (reprints, errata). Two such rows landing in the top two sorted slots
            // would otherwise resolve to the same image on both sides.
            const uniqueById = (arr) => {
                const seen = new Set();
                return arr.filter(c => {
                    if (!c || c.id == null || seen.has(c.id)) return false;
                    seen.add(c.id);
                    return true;
                });
            };

            let candidates = uniqueById(cards.filter(c => isMonster(c) && EXTRA_DECK_TYPES.includes(c.type)));
            if (candidates.length < 2) candidates = uniqueById(cards.filter(isMonster));
            // Last resort: broaden to every card in the archetype (including
            // Spells/Traps) so two distinct images are still shown whenever the
            // archetype has at least 2 distinct cards at all.
            if (candidates.length < 2) candidates = uniqueById(cards);
            if (candidates.length < 1) {
                console.warn(`[CardLoader] No card art available for "${archetypeName}"; skipping ambient backdrop.`);
                return;
            }

            // Favor higher level/rank/link and ATK — bigger, more dramatic art reads
            // better blurred and faded than small/simple monsters.
            candidates.sort((a, b) =>
                (b.level || b.linkval || 0) - (a.level || a.linkval || 0) ||
                (b.atk || 0) - (a.atk || 0)
            );

            const picks = [candidates[0], candidates.length > 1 ? candidates[1] : candidates[0]];
            const urls = await Promise.all(picks.map(c => resolveCroppedImageUrl(c.id)));

            applyAmbientUrls(urls);
            writeAmbientCache(cacheKey, urls);
        } catch (error) {
            console.error(`[CardLoader] Failed to init ambient backdrop for "${archetypeName}":`, error);
        }
    }

    // Curated pool of instantly-recognizable cards for pages that aren't scoped to a
    // single archetype (My Replays, Admin) — initAmbientBackdrop needs an archetype
    // to pull card art from, and these pages have none, so they draw from a fixed
    // pool instead. IDs are hardcoded (rather than looked up by name through
    // fetchCardData) so the backdrop needs zero metadata round trips before it can
    // start resolving images — the whole point of this pool is to be fast.
    const ICONIC_CARD_POOL = [
        { name: 'Blue-Eyes White Dragon', id: 89631139 },
        { name: 'Dark Magician', id: 46986414 },
        { name: 'Red-Eyes Black Dragon', id: 74677422 },
        { name: 'Dark Magician Girl', id: 38033121 },
        { name: 'Exodia the Forbidden One', id: 33396948 },
        { name: 'Slifer the Sky Dragon', id: 10000000 },
        { name: 'Obelisk the Tormentor', id: 10000020 },
        { name: 'Black Luster Soldier - Envoy of the Beginning', id: 72989439 },
        { name: 'Elemental Hero Neos', id: 89943723 },
        { name: 'Stardust Dragon', id: 44508094 },
        { name: 'Number 39: Utopia', id: 84013994 },
        { name: 'Ash Blossom & Joyous Spring', id: 14558127 },
        { name: 'Ancient Gear Golem', id: 83104731 },
        { name: 'Cyber Dragon', id: 70095154 },
    ];

    let ambientBackdropForCardsInitializedFor = null;

    /**
     * Same ambient two-corner card-art glow as initAmbientBackdrop, for pages that
     * aren't scoped to one archetype (My Replays, Admin). Picks 2 random cards from
     * the given pool (defaults to a curated "iconic cards" list, with IDs already
     * known) instead of querying an archetype's card list.
     */
    async function initAmbientBackdropForCards(pageKey, cardPool = ICONIC_CARD_POOL) {
        if (!pageKey || ambientBackdropForCardsInitializedFor === pageKey) return;
        ambientBackdropForCardsInitializedFor = pageKey;

        ensureBackdropStylesheet();
        ensureBackdropElements();
        applyBackdropThemeTint();

        const cacheKey = `cards:${pageKey}`;
        const cached = readAmbientCache(cacheKey);
        if (cached) {
            applyAmbientUrls(cached);
            return;
        }

        try {
            const pool = [...cardPool];
            const picks = [];
            for (let i = 0; i < 2 && pool.length; i++) {
                picks.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
            }
            const urls = await Promise.all(picks.map(c => resolveCroppedImageUrl(c.id)));
            if (!urls.length) return;

            applyAmbientUrls(urls);
            writeAmbientCache(cacheKey, urls);
        } catch (error) {
            console.error('[CardLoader] Failed to init ambient backdrop for cards:', error);
        }
    }

    function ensureBackdropStylesheet() {
        if (document.querySelector('link[data-archetype-backdrop]')) return;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '../assets/css/archetype-backdrop.css';
        link.dataset.archetypeBackdrop = 'true';
        document.head.appendChild(link);
    }

    function ensureBackdropElements() {
        if (document.querySelector('.ambient-art.a')) return;
        const a = document.createElement('div');
        a.className = 'ambient-art a';
        const b = document.createElement('div');
        b.className = 'ambient-art b';
        const scrim = document.createElement('div');
        scrim.className = 'ambient-scrim';
        // Insert in order [a, b, scrim] as body's first children so the scrim
        // (last of the three) paints above both glows for contrast.
        document.body.insertBefore(scrim, document.body.firstChild);
        document.body.insertBefore(b, document.body.firstChild);
        document.body.insertBefore(a, document.body.firstChild);
    }

    /**
     * Every archetype page picks its own theme (Toon's bright goldenrod, Blackwing's
     * dark navy, etc.) — the backdrop should always defer to that, never fight it.
     * Reads the page's own resolved background color and: (1) tints the scrim to
     * match it exactly, so dimming the art blends with the page instead of muddying
     * it with a foreign dark color, and (2) turns the art down further on light
     * pages, where dark card art reads as a smudge rather than a glow.
     */
    function applyBackdropThemeTint() {
        let bg = getComputedStyle(document.body).backgroundColor;
        if (!bg || /rgba?\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)/.test(bg) || bg === 'transparent') {
            bg = getComputedStyle(document.documentElement).backgroundColor || 'rgb(12, 21, 36)';
        }

        const match = bg.match(/rgba?\(([^)]+)\)/);
        const [r, g, b] = match ? match[1].split(',').map(n => parseFloat(n)) : [12, 21, 36];

        // WCAG relative luminance
        const srgb = [r, g, b].map(c => {
            c /= 255;
            return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        });
        const luminance = 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
        const isLight = luminance > 0.5;

        const root = document.documentElement.style;
        root.setProperty('--backdrop-scrim-color', bg);
        root.setProperty('--backdrop-scrim-opacity', isLight ? '0.40' : '0.35');
        root.setProperty('--ambient-opacity', isLight ? '0.22' : '0.16');
    }

    /**
     * Load a single card by ID into a container
     */
    async function loadCardById(cardId, containerId) {
        console.log('[CardLoader] loadCardById called for:', cardId, 'container:', containerId);
        const container = document.getElementById(containerId);
        if (!container) return;

        try {
            // Check cache first (by ID if possible, or we might need a separate id cache)
            // But cardDataCache is keyed by name.
            // Let's optimize: fetch data, then cache by Name AND ID?
            // For now, just fetch.

            const cardInfo = await fetchCardDataById(cardId);

            if (cardInfo) {
                cardInfo.hosted_image_url = `${CONFIG.IMAGE_BASE_URL}/${encodeURIComponent(cardInfo.id)}.png`;
                // Cache by name for future lookups
                cardDataCache[cardInfo.name] = cardInfo;

                // Add click listener for popup (uses name)
                attachPopupHandler(container, cardInfo.name, false);

                displayCardImage(cardInfo, container);
            } else {
                throw new Error('Card data not found');
            }
        } catch (error) {
            console.error(`Failed to load card ID "${cardId}":`, error);
            container.innerHTML = `<div class="card-placeholder">ID: ${esc(cardId)}</div>`;
        }
    }

    /**
     * Map Supabase card row to YGOProDeck-compatible format
     * @param {Object} card - Raw card data from Supabase
     * @returns {Object} Card data in YGOProDeck API format
     */
    function mapSupabaseCardToApiFormat(card) {
        const mappedCard = {
            id: card.passcode,
            name: card.cardname,
            type: card.cardtype || 'Unknown',
            desc: card.description || '',
            atk: card.atk,
            def: card.def,
            level: card.level,
            race: card.types ? card.types.split(' / ')[0] : 'Unknown',
            attribute: card.attribute,
            linkval: card.link,
            scale: card.pendulumscale,
            _fromSupabase: true,
            format: card.format
        };

        // Handle Link monsters (no DEF, use link value)
        if (card.link) {
            delete mappedCard.def;
            mappedCard.linkval = card.link;
        }

        // For spell/trap property (Normal, Quick-Play, Continuous, etc.)
        if (card.property) {
            mappedCard.race = card.property;
        }

        return mappedCard;
    }

    /**
     * Fetch card data from Supabase using direct table query
     * @param {string} cardName - Card name to search for
     * @returns {Object|null} Card data in YGOProDeck-compatible format or null if not found
     */
    async function fetchCardDataFromSupabase(cardName) {
        const client = getSupabaseClient();
        if (!client) {
            console.log('[CardLoader] Supabase not configured, skipping database lookup');
            return null;
        }

        try {
            console.log('[CardLoader] Fetching card from Supabase:', cardName);
            const { data, error } = await client
                .from('cards')
                .select('cardid, cardname, passcode, cardtype, attribute, property, types, level, atk, def, link, pendulumscale, description, format')
                .ilike('cardname', cardName)
                .limit(1);

            if (error) {
                console.warn('[CardLoader] Supabase query error:', error);
                return null;
            }

            if (!data || data.length === 0) {
                console.log('[CardLoader] Card not found in Supabase:', cardName);
                return null;
            }

            const card = data[0];

            // Some rows are incomplete stubs (e.g. anime-exclusive placeholders with no
            // real print data - passcode/cardtype null). Treat those as "not found" so
            // we fall back to the YGOProDeck API instead of rendering a blank card.
            if (!card.passcode || !card.cardtype) {
                console.warn(`[CardLoader] Supabase row for "${card.cardname}" is incomplete (passcode/cardtype missing); falling back to API.`);
                return null;
            }

            console.log('[CardLoader] Card found in Supabase:', card.cardname);

            return mapSupabaseCardToApiFormat(card);
        } catch (err) {
            console.warn('[CardLoader] Error fetching from Supabase:', err);
            return null;
        }
    }

    /**
     * Fetch card data from API
     * Tries Supabase first, falls back to YGOProDeck API
     */
    /**
     * Fetch card data from API
     * Tries Supabase first, falls back to YGOProDeck API
     */
    // Card records are kept in localStorage for a week, so a returning reader's cards skip the
    // lookup. Sets, prices and release dates are left out (they're large, and enrichCardData()
    // fetches them when a popup opens). Every access is guarded: storage can be full, blocked
    // or missing, and then this is simply skipped.
    const STORED_CARD_PREFIX = 'cl-card:v1:';
    const STORED_CARD_TTL = 7 * 24 * 60 * 60 * 1000;
    const UNSTORED_FIELDS = new Set(['card_sets', 'card_prices', 'misc_info', 'printings', 'hosted_image_url']);

    function readStoredCard(cardName) {
        try {
            const raw = localStorage.getItem(STORED_CARD_PREFIX + cardName.toLowerCase());
            if (!raw) return null;
            const { t, d } = JSON.parse(raw);
            if (Date.now() - t < STORED_CARD_TTL && d && d.name) return d;
            localStorage.removeItem(STORED_CARD_PREFIX + cardName.toLowerCase());
        } catch (error) { /* storage unavailable */ }
        return null;
    }

    function storeCard(cardName, record) {
        try {
            const data = {};
            Object.entries(record).forEach(([field, value]) => {
                if (!UNSTORED_FIELDS.has(field) && !field.startsWith('_')) data[field] = value;
            });
            const key = STORED_CARD_PREFIX + cardName.toLowerCase(), value = JSON.stringify({ t: Date.now(), d: data });
            try {
                localStorage.setItem(key, value);
            } catch (full) {   // over quota: drop the stored cards and start again
                Object.keys(localStorage).filter(k => k.startsWith(STORED_CARD_PREFIX)).forEach(k => localStorage.removeItem(k));
                localStorage.setItem(key, value);
            }
        } catch (error) { /* storage unavailable */ }
    }

    async function fetchCardData(cardName) {
        if (!cardName) throw new Error('fetchCardData requires a card name');

        // Serve straight from the shared cache — loadCard, popups, preloads and the
        // backdrop all used to re-request cards another path had already fetched.
        const cached = cardDataCache[cardName];
        if (cached && cached._complete) return cached;

        const stored = readStoredCard(cardName);
        if (stored) {
            const record = Object.assign(cardDataCache[cardName] || {}, stored, { _complete: true });
            cardDataCache[cardName] = record;
            cardDataCache[stored.name] = record;
            return record;
        }

        const key = cardName.toLowerCase();
        if (!cardDataPromises[key]) {
            cardDataPromises[key] = fetchCardDataUncached(cardName)
                .then(result => {
                    if (!result || !result.name) return result;
                    // Cache under both the requested name and the canonical one, so a
                    // fallback-name hit doesn't re-fetch under the alias.
                    const record = Object.assign(cardDataCache[cardName] || {}, result, { _complete: true });
                    cardDataCache[cardName] = record;
                    cardDataCache[result.name] = record;
                    storeCard(cardName, record);
                    return record;
                })
                .finally(() => { delete cardDataPromises[key]; });
        }

        return cardDataPromises[key];
    }

    /**
     * Every printing of a card in every region, from the Supabase cards → cardsets → sets
     * tables (Yugipedia's print lists, which YGOProDeck's English-only card_sets misses
     * prints from). Plain REST rather than the client, so it works on the pages that load
     * supabase-config.js without the supabase-js CDN.
     * @param {number|string} passcode - Card passcode (ID)
     * @returns {Promise<Array|null>} [{ region, set_name, set_code, rarity }], or null when
     *          Supabase has no prints for the card, so the popup falls back to card_sets.
     */
    async function fetchPrintings(passcode) {
        if (!passcode || !CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_ANON_KEY) return null;
        try {
            const select = 'cardsets(setcode,rarity,sets(setname,region))';
            const response = await fetch(
                `${CONFIG.SUPABASE_URL}/rest/v1/cards?select=${select}&passcode=eq.${encodeURIComponent(passcode)}`,
                { headers: { apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}` } }
            );
            if (!response.ok) return null;
            // A passcode can have more than one card row; their prints are pooled.
            const printings = [];
            (await response.json()).forEach(card => (card.cardsets || []).forEach(print => {
                if (!print.sets) return;
                printings.push({
                    region: (print.sets.region || '').toLowerCase(),
                    set_name: print.sets.setname || '',
                    set_code: print.setcode || '',
                    rarity: print.rarity || ''
                });
            }));
            return printings.length ? printings : null;
        } catch (error) {
            console.warn('[CardLoader] Failed to fetch printings from Supabase:', error);
            return null;
        }
    }

    // Fills in card_sets, card_prices and misc_info (the release date) from the YGOProDeck API
    // for a record that came from Supabase or storage without them, and the printings in every
    // region from Supabase (fetchPrintings). Once per card; the popup calls it when it opens.
    const enrichPromises = {};
    function enrichCardData(record) {
        if (!record || record.is_dummy || record._enriched) {
            return Promise.resolve(record);
        }
        const key = String(record.id || record.name);
        if (!enrichPromises[key]) {
            const lookup = async query => {
                const response = await fetch(`${CONFIG.API_URL}?${query}&misc=yes`);
                return response.ok ? (await response.json())?.data?.[0] : null;
            };
            const fromApi = record.card_sets && record.card_prices && record.misc_info
                ? Promise.resolve()
                : lookup(`name=${encodeURIComponent(record.name)}`)
                    .then(apiData => apiData || (record.id ? lookup(`id=${encodeURIComponent(record.id)}`) : null))
                    .then(apiData => {
                        if (apiData) {
                            if (!record.card_sets) record.card_sets = apiData.card_sets;
                            if (!record.card_prices) record.card_prices = apiData.card_prices;
                            if (!record.misc_info) record.misc_info = apiData.misc_info;
                        }
                    })
                    .catch(error => console.warn('[CardLoader] Failed to fetch sets and prices:', error));
            const fromSupabase = fetchPrintings(record.id).then(printings => {
                if (printings) record.printings = printings;
            });
            enrichPromises[key] = Promise.all([fromApi, fromSupabase]).then(() => {
                record._enriched = true;
                return record;
            });
        }
        return enrichPromises[key];
    }

    // assets/data/tcg-card-names.json: TCG names of cards the API and Supabase still list under another name
    // ({ name, ocgName, passcode, prerelease }). Fetched once, and only when a card name isn't found anywhere.
    let tcgNamesPromise = null;
    function loadTcgNames() {
        if (!tcgNamesPromise) {
            tcgNamesPromise = fetch(TCG_NAMES_URL)
                .then(response => (response.ok ? response.json() : null))
                .then(data => (data && Array.isArray(data.cards) ? data.cards.filter(e => e && e.name) : []))
                .catch(() => []);
        }
        return tcgNamesPromise;
    }

    async function findTcgNameEntry(cardName) {
        const key = String(cardName || '').trim().toLowerCase();
        if (!key) return null;
        const entries = await loadTcgNames();
        return entries.find(e => [e.name, e.ocgName].some(n => n && n.toLowerCase() === key)) || null;
    }

    // The record under the TCG name, with the OCG names quoted in its text swapped for TCG names too
    async function withTcgName(record, entry) {
        let desc = record.desc || '';
        (await loadTcgNames())
            .filter(e => e.ocgName && e.ocgName !== e.name)
            .sort((a, b) => b.ocgName.length - a.ocgName.length)
            .forEach(e => { desc = desc.split(e.ocgName).join(e.name); });
        return Object.assign({}, record, { name: entry.name, desc });
    }

    async function fetchCardDataUncached(cardName) {
        // Fallback name mapping to handle YGO API discrepancies seamlessly
        const nameFallbacks = {
            'Thorns of Violet Poison': 'Thorn Fangs of Violet Poison',
            'Thorn Fangs of Violet Poison': 'Thorns of Violet Poison',
            'Gagaga Girl — Zero Zero Call': 'Gagaga Girl - Cell Phone Subtraction',
            'Gagaga Girl - Zero Zero Call': 'Gagaga Girl - Cell Phone Subtraction',
            'Gagaga Girl - Cell Phone Subtraction': 'Gagaga Girl - Zero Zero Call',
            'The Endymion Empire': 'Endymion Empire',
            'Endymion Empire': 'The Endymion Empire',
            // Endymion: official TCG names (Konami) vs. the pre-release translations the API still uses
            'Empire of Endymion': 'Endymion Empire',
            'Arrow of Regulus': "Regulus' Arrow",
            "Regulus' Arrow": 'Arrow of Regulus',
            'Magia Magic - Thunder of Judgment': 'Magia Magic – Thunder of Judgment',
            'Magia Magic – Thunder of Judgment': 'Magia Magic - Thunder of Judgment',
            'Stellarnova Binding': 'Stellarnova Bonds',
            'Stellarnova Bonds': 'Stellarnova Binding',
            // Ashtra: official TCG names (Konami) vs. the pre-release translations the API still uses
            'Mikumari the Barrier Ashtra': 'Mikumari the Banisher Ashtra',
            'Mikumari the Banisher Ashtra': 'Mikumari the Barrier Ashtra',
            'Ashtrashen - Gate to the Worlds Beyond': 'Ashtrashen - Gateway to the Worlds Beyond',
            'Ashtrashen - Gateway to the Worlds Beyond': 'Ashtrashen - Gate to the Worlds Beyond',
            // Number: the Supabase row still carries the pre-release name (same passcode 16908882)
            'Number 104: Masquerade V': 'Number 104: Masquerade Vain',
            'Number 104: Masquerade Vain': 'Number 104: Masquerade V',
            // Light and Darkness Ritual: pre-release translations several pages still use -> official TCG names
            'Ritual of Light and Darkness': 'Light and Darkness Ritual',
            'Black Chaos the Dark Chaos Magician': 'Magician of Dark Chaos - Black Chaos',
            'Black Chaos the Ultimate Magical Swordsman': 'Black Chaos',
            'Mystic Box of Chaos': 'Chaos Mystic Box',
            'Corrupted Ritual Records': 'Ragged Records of Rites',
            'Mystical Celtic Sage': 'Celtic Mystic'
        };

        async function attemptFetch(name) {
            // First, try to fetch from Supabase database
            const supabaseData = await fetchCardDataFromSupabase(name);

            // Sets, prices and release dates aren't in the Supabase row. Only the popup shows
            // them, so enrichCardData() fetches them when one opens: fetching them here cost an
            // extra API call per card on the page before its image could start loading.
            if (supabaseData) return supabaseData;

            // Fallback to YGOProDeck API
            try {
                const apiUrl = `${CONFIG.API_URL}?name=${encodeURIComponent(name)}&misc=yes`;
                console.log("[CardLoader] fetchCardData called for:", name, "URL:", apiUrl);
                const response = await fetch(apiUrl);

                if (response.ok) {
                    const data = await response.json();
                    return data?.data?.[0];
                }
            } catch (e) {
                console.warn('[CardLoader] API request failed:', e);
            }

            return null;
        }

        let result = await attemptFetch(cardName);

        // If the primary fetch failed and we have a fallback name, try the fallback
        if (!result && nameFallbacks[cardName]) {
            console.log(`[CardLoader] Card "${cardName}" not found. Trying fallback name: "${nameFallbacks[cardName]}"`);
            result = await attemptFetch(nameFallbacks[cardName]);
        }

        // A new set's TCG name that the API and the Supabase table still list under the OCG translation:
        // tcg-card-names.json gives the other name and the passcode. The passcode keeps working after the
        // API renames the card, and once it does, the first lookup above finds it and this never runs.
        if (!result) {
            const entry = await findTcgNameEntry(cardName);
            if (entry) {
                const otherName = entry.name.toLowerCase() === cardName.toLowerCase() ? entry.ocgName : entry.name;
                if (otherName && otherName.toLowerCase() !== cardName.toLowerCase()) result = await attemptFetch(otherName);
                if (!result && entry.passcode) {
                    result = await fetchCardDataByIdUncached(entry.passcode).catch(() => null);
                }
                if (result) result = await withTcgName(result, entry);
            }
        }

        if (!result) {
            throw new Error(`Card data not found for "${cardName}"`);
        }

        return result;
    }

    /**
     * Fetch card data from Supabase by passcode using direct table query
     * @param {number} passcode - Card passcode (ID)
     * @returns {Object|null} Card data in YGOProDeck-compatible format or null
     */
    async function fetchCardDataByIdFromSupabase(passcode) {
        const client = getSupabaseClient();
        if (!client) {
            return null;
        }

        try {
            console.log('[CardLoader] Fetching card by ID from Supabase:', passcode);
            const { data, error } = await client
                .from('cards')
                .select('cardid, cardname, passcode, cardtype, attribute, property, types, level, atk, def, link, pendulumscale, description, format')
                .eq('passcode', passcode)
                .limit(1);

            if (error || !data || data.length === 0) {
                return null;
            }

            const card = data[0];
            console.log('[CardLoader] Card found in Supabase by ID:', card.cardname);

            return mapSupabaseCardToApiFormat(card);
        } catch (err) {
            console.warn('[CardLoader] Error fetching by ID from Supabase:', err);
            return null;
        }
    }

    /**
     * Fetch card data from API by ID
     * Tries Supabase first, falls back to YGOProDeck API
     */
    async function fetchCardDataById(cardId) {
        const key = String(cardId);
        if (!cardIdPromises[key]) {
            cardIdPromises[key] = fetchCardDataByIdUncached(cardId)
                .then(result => {
                    if (!result || !result.name) return result;
                    const record = Object.assign(cardDataCache[result.name] || {}, result, { _complete: true });
                    cardDataCache[result.name] = record;
                    return record;
                })
                .finally(() => { delete cardIdPromises[key]; });
        }
        return cardIdPromises[key];
    }

    async function fetchCardDataByIdUncached(cardId) {
        // Try Supabase first
        const supabaseData = await fetchCardDataByIdFromSupabase(cardId);

        // Sets and prices come later, from enrichCardData() when a popup opens.
        if (supabaseData) return supabaseData;

        // Fallback to YGOProDeck API
        const apiUrl = `${CONFIG.API_URL}?id=${cardId}&misc=yes`;
        console.log("[CardLoader] fetchCardDataById called for:", cardId, "URL:", apiUrl);
        const response = await fetch(apiUrl);

        if (!response.ok) {
            throw new Error(`API error: ${response.status}`);
        }

        const data = await response.json();
        return data?.data?.[0]; // API returns array even for single ID
    }

    /**
     * Display card image in container
     */
    async function displayCardImage(cardInfo, container) {
        const imageUrl = cardInfo.hosted_image_url;
        if (!imageUrl) {
            container.innerHTML = `<div class="card-placeholder">${esc(cardInfo.name)}</div>`;
            return;
        }

        // Check banlist status using the currently selected format (TCG, OCG, or Master Duel)
        let banStatus = null;
        if (!cardInfo.is_dummy && typeof fetchBanlistData === 'function') {
            // Fetch banlist for the current format (uses cache if available)
            const currentBanlist = await fetchBanlistData(currentBanlistFormat);
            banStatus = lookupBanlistStatus(cardInfo.name, currentBanlistFormat, currentBanlist);
        }

        // Clear container before rendering
        container.innerHTML = '';

        // Create wrapper for image and badge
        const cardWrapper = document.createElement('div');
        cardWrapper.style.position = 'relative';
        cardWrapper.style.display = 'flex';
        cardWrapper.style.flexDirection = 'column';
        cardWrapper.style.alignItems = 'center';
        cardWrapper.style.width = '100%';

        // Create image element. Cards below the screen or in a hidden tab wait until they're
        // scrolled near (loading must be set before src), so they don't take bandwidth from
        // what's on screen at page load: a page with 35 cards used to fetch them all at once.
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = imageUrl;
        img.alt = cardInfo.name;
        img.className = 'w-full h-auto rounded-lg shadow-md cursor-pointer';
        img.title = 'Double-click to view full art';

        // Add double-click listener for large art
        img.addEventListener('dblclick', (event) => {
            event.stopPropagation();
            if (typeof showLargeImageModal === 'function') {
                showLargeImageModal(cardInfo.name, event);
            }
        });

        // --- Anti-Aliasing & Image Quality Restoration ---
        // These properties ensure large images look smooth when squished down
        img.style.imageRendering = 'high-quality'; // Modern standard
        img.style.imageRendering = '-webkit-optimize-contrast'; // Legacy chrome fix
        img.style.transform = 'translateZ(0)'; // Force GPU compositing/smoothing
        img.style.backfaceVisibility = 'hidden'; // Prevents jagged edges during transforms
        // -------------------------------------------------

        img.onerror = function () {
            // If it's a dummy card (card back), we don't need to try alternative APIs
            if (cardInfo.is_dummy) return;

            const publicApiUrl = `https://images.ygoprodeck.com/images/cards/${cardInfo.id}.jpg`;

            // If we haven't tried the public API yet
            if (img.src !== publicApiUrl) {
                console.warn(`Custom bucket image failed for ${cardInfo.name}, trying public API: ${publicApiUrl}`);
                img.src = publicApiUrl;
            } else {
                // Both custom and public failed
                console.error(`Image not found in both custom bucket and public API: ${cardInfo.name} (ID: ${cardInfo.id})`);
                container.innerHTML = `<div class="card-placeholder">${esc(cardInfo.name)}<br><small>Missing: ${esc(cardInfo.id)}</small></div>`;
            }
        };

        cardWrapper.appendChild(img);

        // Add Release Date Badge
        let dateDisplay = '';
        if (cardInfo.misc_info && cardInfo.misc_info[0]) {
            dateDisplay = cardInfo.misc_info[0].tcg_date || cardInfo.misc_info[0].ocg_date || '';
        } else if (cardInfo.tcg_date || cardInfo.ocg_date) {
            dateDisplay = cardInfo.tcg_date || cardInfo.ocg_date;
        }

        // Date badge is now handled in the card template (renderBrowserCardSection)
        // to allow for better positioning and styling control

        // If banned, add visual indication
        if (banStatus === 'Forbidden') {
            container.classList.add('banned-card');
            const badge = document.createElement('div');
            badge.className = 'banned-badge';
            badge.innerHTML = '<i class="fas fa-ban" style="margin-right:4px;font-size:0.8em;vertical-align:-0.1em;"></i>FORBIDDEN';
            badge.style.position = 'absolute';
            badge.style.top = '6px';
            badge.style.right = '6px';
            badge.style.background = 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)';
            badge.style.color = 'white';
            badge.style.fontWeight = '700';
            badge.style.padding = '3px 10px';
            badge.style.borderRadius = '20px';
            badge.style.fontSize = '0.65rem';
            badge.style.zIndex = '10';
            badge.style.pointerEvents = 'none';
            badge.style.textTransform = 'uppercase';
            badge.style.letterSpacing = '0.05em';
            badge.style.boxShadow = '0 4px 12px rgba(220,38,38,0.3), 0 2px 4px rgba(0,0,0,0.2)';
            badge.style.border = '1px solid rgba(255,255,255,0.2)';
            badge.style.backdropFilter = 'blur(4px)';
            cardWrapper.appendChild(badge);
            img.style.border = '2px solid #dc2626';
            img.style.opacity = '0.6'; // faded effect
            container.innerHTML = '';
            container.appendChild(cardWrapper);
        } else if (banStatus === 'Limited') {
            container.classList.remove('banned-card');
            img.style.border = '';
            img.style.opacity = '0.95'; // slightly faded
            // Position badge in bottom left corner of card image
            const badge = document.createElement('div');
            badge.className = 'limited-badge';
            badge.innerHTML = '<span style="font-weight:900;font-size:0.85em;color:#92400e;margin-right:5px;vertical-align:-0.1em;">1</span>LIMITED';
            badge.style.background = 'linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%)';
            badge.style.color = '#92400e';
            badge.style.fontWeight = '700';
            badge.style.padding = '3px 10px';
            badge.style.borderRadius = '16px';
            badge.style.fontSize = '0.55rem';
            badge.style.position = 'absolute';
            badge.style.bottom = '6px';
            badge.style.left = '6px';
            badge.style.textAlign = 'center';
            badge.style.textTransform = 'uppercase';
            badge.style.letterSpacing = '0.06em';
            badge.style.boxShadow = '0 2px 6px rgba(251,191,36,0.3), 0 1px 2px rgba(0,0,0,0.1)';
            badge.style.border = '1px solid rgba(251,191,36,0.5)';
            badge.style.pointerEvents = 'none';
            badge.style.transition = 'transform 0.2s ease';
            badge.style.transform = 'scale(0.95)';
            badge.style.zIndex = '10';
            badge.style.backdropFilter = 'blur(2px)';
            badge.style.boxShadow = '0 2px 8px rgba(0,0,0,0.18), 0 1px 2px rgba(0,0,0,0.10)';
            cardWrapper.appendChild(badge);
            container.innerHTML = '';
            container.appendChild(cardWrapper);
        } else if (banStatus === 'Semi-Limited') {
            container.classList.remove('banned-card');
            img.style.border = '';
            img.style.opacity = '0.98'; // barely faded
            // Position badge in bottom left corner of card image
            const badge = document.createElement('div');
            badge.className = 'semilimited-badge';
            badge.innerHTML = '<span style="font-weight:900;font-size:0.85em;color:#9a3412;margin-right:5px;vertical-align:-0.1em;">2</span>SEMI-LIMITED';
            badge.style.background = 'linear-gradient(135deg, #fb923c 0%, #ea580c 100%)';
            badge.style.color = '#9a3412';
            badge.style.fontWeight = '700';
            badge.style.padding = '3px 10px';
            badge.style.borderRadius = '16px';
            badge.style.fontSize = '0.55rem';
            badge.style.position = 'absolute';
            badge.style.bottom = '6px';
            badge.style.left = '6px';
            badge.style.textAlign = 'center';
            badge.style.textTransform = 'uppercase';
            badge.style.letterSpacing = '0.06em';
            badge.style.boxShadow = '0 2px 6px rgba(251,146,60,0.3), 0 1px 2px rgba(0,0,0,0.1)';
            badge.style.border = '1px solid rgba(251,146,60,0.5)';
            badge.style.pointerEvents = 'none';
            badge.style.transition = 'transform 0.2s ease';
            badge.style.transform = 'scale(0.95)';
            badge.style.zIndex = '10';
            badge.style.backdropFilter = 'blur(2px)';
            badge.style.boxShadow = '0 2px 8px rgba(0,0,0,0.18), 0 1px 2px rgba(0,0,0,0.10)';
            cardWrapper.appendChild(badge);
            container.innerHTML = '';
            container.appendChild(cardWrapper);
        } else {
            container.classList.remove('banned-card');
            img.style.border = '';
            img.style.opacity = '1';
            container.innerHTML = '';
            container.appendChild(cardWrapper);
        }
    }

    /**
     * Extract summoning materials from Extra Deck monster descriptions
     */
    function extractSummoningMaterials(description, cardType, cardName) {
        // Only process Extra Deck monsters (Fusion, Synchro, Xyz, Link). Matched
        // case-insensitively: the YGOProDeck API spells it "XYZ Monster" while
        // Supabase rows spell it "Xyz Monster".
        if (!cardType || !/\b(?:Fusion|Synchro|Xyz|Link)\b/i.test(cardType)) {
            return null;
        }

        // Common patterns for summoning materials
        const patterns = [
            // Special summoning condition pattern (e.g., "Must be Special Summoned by \"Mask Change\"")
            /^(Must (?:first )?be (?:Fusion |Synchro |Xyz |Link |Special )?Summoned (?:with|by|using) [^.]+\.?)/i,

            // Specific pattern for materials with "except" clause (Must be first to avoid partial matches)
            /^(\d+(?:\s*\+\s*\d+)?\s*[\w\s"]+monsters?,\s*except\s*[^\r\n]*)/i,

            // Pattern for materials with "or" between quoted card names (e.g., 1 LIGHT Machine monster + "Y-Yare Head" or "Z-Zillion Tank")
            // Must come early to avoid being shadowed by generic patterns that stop at "monster"
            /^(\d+\s+[\w\s]+monster\s*\+\s*"[^"]+"\s+or\s+"[^"]+")/i,

            // Specific Fusion patterns (Moved to top to avoid being shadowed by generic Link pattern)
            // Pattern for: "1 X Fusion Monster + 1 Y monster" or "1 X + 1 Y + 1 Z monsters"
            // Updated to include location qualifiers like "in your opponent's GY"
            /^(\d+\s*[\w\s"]+\s*\+\s*\d+\s*[\w\s"]+?monsters?(?:\s+in\s+your\s+(?:opponent's\s+)?GY)?(?:\s*\+\s*\d+\s*[\w\s"]+?monsters?(?:\s+in\s+your\s+(?:opponent's\s+)?GY)?)*)/i,
            // Pattern for: "2 monsters, including..." or "2+ Effect Monsters" or "2 \"Archetype\" monsters"
            // Updated to allow "1+ "Fluffal" and/or "Edge Imp" monsters" - allowing quoted names and conjunctions
            /^(\d+\+?\s*[\w\s",\/]+(?:monsters?|Fusion Monster)\s*(?:\+\s*(?:1\+|1 or more|\d+)\s*[\w\s",\/]+(?:monsters?|Fusion Monster))+(?:\s*\+\s*(?:1\+|1 or more|\d+)\s*[\w\s",\/]+(?:monsters?|Fusion Monster))*)/i,
            /^(\d+\+?\s*[\w\s",\/]+monsters?(?:\s*\+\s*(?:\d+\s*)?[\w\s"]+)*)/i,

            // Link patterns - more inclusive for complex specifications
            // Capture line breaks and subordinate clauses until the next sentence (capitalized) or end
            /^(\d+(?:\s*\+\s*)?\s*(?:[\w\s\-]+)?monsters?(?:\r?\n(?!\s*(?:Monsters|[A-Z])).*)*)/im,
            // Synchro patterns - more inclusive for attributes and 1+ notation
            /^(\d+\s+(?:[\w"]+\s+)?Tuner\s*\+\s*\d+(?:\s*\+\s*)?(?:\s+or\s+more|\+)?\s+non-Tuner(?:\s+(?!monsters).*?)?\s*monsters?)/i,
            /^(\d+\s+(?:[\w"]+\s+)?Tuner\s+Synchro\s+Monster\s*\+\s*\d+(?:\s*\+\s*)?(?:\s+or\s+more|\+)?\s+non-Tuner(?:\s+(?!monsters).*?)?\s*monsters?)/i,
            // XYZ patterns
            /^(\d+(?:\s*\+\s*)?\s*Level\s+\d+(?:\s+or\s+higher|\s+or\s+lower)?(?:.*?)monsters?(?:\r?\n(?!\s*(?:Monsters|[A-Z])).*)*)/im,
            /^(\d+(?:\s*\+\s*)?\s*[\w\s"]+monsters?\s*\([^)]*\))/i,

            // Fusion patterns - specific card names first
            // Capture situations like: 1 DARK monster + "Fallen of Albaz" (quoted card name after a +)
            /^(?!If|When|You|Once|During|For|Unless|While|Then|In the)(?=(?:\d+|"[^"]+"))([^\r\n]*?"[^"]+"(?:\s*\+\s*"[^"]+")*(?:\s*\+\s*(?:(?!(?:If|When|You|Once|During|For|Unless|While|Then|In the|Gains)\b)[^.\r\n])*)?)/im,

            /^("[^"]*"(?:\s*\+\s*"[^"]*")+(?:\s*\+\s*"[^"]*")*)/,
            /^(\d+(?:\s*\+\s*\d+)?\s*[\w \t"]+monsters?)/i,
            // Specific catch-all for "Tuners" (e.g. 2+ Tuners)
            /^(\d+\+?\s+Tuners(?:\r?\n(?!\s*(?:Monsters|[A-Z])).*)*)/im,
            // Generic catch-all for materials ending with "monsters" - include the following clause until next capitalized sentence
            // Updated to avoid matching sentence starts like "Other Tuners you control..." by requiring digit or quote start, OR unlikely starting words
            /^((?:\d+|"[^"]+")[^\r\n]*?monsters?(?:\r?\n(?!\s*(?:Monsters|[A-Z])).*)*)/im
        ];

        for (const pattern of patterns) {
            const match = description.match(pattern);
            if (match && match[1]) {
                if (debugMaterials) console.log(`[MaterialDebug] Pattern: ${pattern} matched: ${match[1]}`);
                let materials = match[1].trim();
                // Skip obvious non-material lines such as name override lines
                // (eg. This card's name becomes "Summoned Skull")
                if (/this card's name\b|name becomes\b|this card is named\b/i.test(materials)) {
                    continue;
                }
                // Trim inline effect starts even if the material match is long (e.g. 'If a ...')
                // More robust: find the earliest effect-start marker and cut off everything after it.
                const effectMarker = materials.search(/\s+(?:You|If|When|Once|During|For|Unless|While|Then|In the|If a|If an|If any|When a|When an|When you|While your|Any|Each|All|Must|This|Gains|Cannot)\b/i);
                if (effectMarker !== -1) {
                    materials = materials.substring(0, effectMarker).trim();
                }

                // Fallback cleanup: if materials ends with "Monsters" (case-insensitive) on a new line, trim it.
                // This handles cases where the regex accidentally captured the start of the effect text "Monsters..."
                if (/[\r\n]+\s*Monsters$/i.test(materials)) {
                    materials = materials.replace(/[\r\n]+\s*Monsters$/i, '').trim();
                }

                // Make sure it's not too long (probably not materials if > 100 chars)
                if (materials.length < 100) {
                    // If the materials accidentally included the start of effect text
                    // (e.g., "If a Battlin' Boxer monster ..."), drop that clause.
                    const inlineEffectStart = materials.match(/\s+(?:You|If|When|Once|During|For|Unless|While|Then|In the|If a|If an|If any|When a|When an|When you|While your|Any|Each|All|Must|This|Gains|Cannot)\b/i);
                    if (inlineEffectStart && inlineEffectStart.index > 0) {
                        // Trim off the effect start and continue with the shortened materials
                        materials = materials.slice(0, inlineEffectStart.index).trim();
                    }

                    // Determine where the main match ended to look ahead
                    let currentEndIndex = match.index + match[0].length;
                    let lookahead = description.slice(currentEndIndex);

                    // 1. Check for Trailing Noun types (e.g. 1 "Name" Tuner)
                    // This must be done BEFORE + checks because the + might follow the tuner type
                    const trailingMonster = lookahead.match(/^[ \t]*((?:(?!Monster|Tuner)[ \t\w"'\-])+?(?:Monster|Tuner)(?:s)?)/i);
                    if (trailingMonster && trailingMonster[0]) {
                        // Validate it's not a false positive
                        const currentEnd = materials.trim().match(/monsters?$/i);
                        const nextStart = trailingMonster[1].trim().match(/^monsters?$/i);
                        let validTrailing = true;

                        // Don't duplicate "monster"
                        if (currentEnd && nextStart) validTrailing = false;
                        // Only accept short phrases, avoid sentences
                        if (trailingMonster[0].length >= 50 || /^(?:A|The|Cannot)\b/i.test(trailingMonster[1])) validTrailing = false;

                        if (validTrailing) {
                            materials += trailingMonster[0];
                            // Advance the lookahead past this trailing noun
                            currentEndIndex += trailingMonster[0].length;
                            lookahead = description.slice(currentEndIndex);
                        }
                    }

                    // 2. Check for sentence starts - if the lookahead is effect text, stop here
                    if (/^\s*(?:You|If|When|Once|During|For|Unless|While|Then|In the|When your|If that|If this|If a|If an|If any|When a|When an|When you|While your|Any|Each|All|Must|This|Gains|Cannot)\b/i.test(lookahead)) {
                        return materials;
                    }

                    // 3. Check for quoted continuations (e.g. + "Card Name")
                    const plusQuoted = lookahead.match(/^\s*\+\s*"[^"]+"(?:\s*\+\s*"[^"]+")*/m);
                    if (plusQuoted && plusQuoted[0]) {
                        return materials + plusQuoted[0];
                    }

                    // 4. Check for unquoted generic continuations (e.g., "+ 1+ Tuners")
                    // Matches: + (qty) (optional adjectives) (type)
                    const plusGeneric = lookahead.match(/^\s*\+\s*(?:1\+|1 or more|\d+)\s+(?:[\w\s"-]*?)(?:Monsters?|Tuners?)(?:\s+or\s+more)?(?:\s+(?!If|When|You|Once|During|For|In the|Gains)[^.\r\n]*)?/im);
                    if (plusGeneric && plusGeneric[0]) {
                        // Ensure we don't accidentally grab a sentence start
                        if (!/^\s*\+\s*(?:If|When|You|Once|During|For|In the|Gains)\b/i.test(plusGeneric[0])) {
                            const combined = materials + plusGeneric[0];
                            if (combined.length < 200) return combined;
                        }
                    }

                    // 5. Check for comma continuations (e.g., ", including...")
                    const commaCont = lookahead.match(/^\s*(?:,|\u2013|\u2014|\*|\u2022|•|-)?\s*(?:including|including a|such as|or|and|excluding|except|with|without|but|among|specifically)\b[^\r\n]*/im);
                    if (commaCont && commaCont[0]) {
                        const combined = materials + commaCont[0];
                        if (combined.length < 200) return combined;
                    }

                    return materials;
                }
            }
        }

        return null;
    }

    /**
     * Format card description with better readability for pendulum cards
     */
    function formatCardDescription(description, cardType, cardName) {
        // Check if this is a pendulum card (has both Pendulum Effect and Monster Effect sections)
        if (description.includes('[ Pendulum Effect ]') && description.includes('[ Monster Effect ]')) {
            // Split the description into sections
            const pendulumMatch = description.match(/\[ Pendulum Effect \](.*?)(?=\[ Monster Effect \]|\[ Link Monster Effect \]|\[ Ritual Monster Effect \]|\[ Fusion Monster Effect \]|\[ Synchro Monster Effect \]|\[ XYZ Monster Effect \]|$)/s);
            const monsterMatch = description.match(/\[ Monster Effect \](.*)/s);

            if (pendulumMatch && monsterMatch) {
                const pendulumText = pendulumMatch[1].trim();
                const monsterText = monsterMatch[1].trim();

                return cpSection('⚖️', 'Pendulum Effect', formatCardText(pendulumText), '#3b82f6')
                    + cpSection('⚔️', 'Monster Effect', formatCardText(monsterText), '#22c55e');
            }
        }

        // Check for summoning materials in Extra Deck monsters
        const summoningMaterials = extractSummoningMaterials(description, cardType, cardName);
        if (summoningMaterials && debugMaterials) {
            console.groupCollapsed('[CardLoader] materials debug:', summoningMaterials);
            console.log('Original description:', description);
            console.log('summoningMaterials:', summoningMaterials);
            console.groupEnd();
        }
        // For even deeper debugging, show the intermediate materialsText and remainingDescription
        if (debugMaterials) {
            console.log('[CardLoader] debug materialsText (post-linkify):', linkifyMaterials(summoningMaterials || ''));
        }
        if (summoningMaterials) {
            // Remove materials from description and format specially
            let materialsText = linkifyMaterials(summoningMaterials);
            // If effect text was accidentally included inline after materials (e.g., "... monsters If a ..."),
            // trim it here. This is an extra safety net for APIs that flatten newlines.
            materialsText = materialsText.replace(/\s+(?:You|If|When|Once|During|For|Unless|While|Then|In the|If a|If an|If any|When a|When an|When you|While your)\b[\s\S]*$/i, '').trim();
            // Preserve line break display in the materials block
            materialsText = materialsText.replace(/(?:<br>|\r?\n)/g, ' ');
            // Remove the materials substring from the description, but be conservative:
            // only remove if it appears at the start of the description or on its own line
            // (prevents accidental removal of the same word used later in effect text).
            let remainingDescription = removeMaterialsFromDescription(description, summoningMaterials);
            // Final fuzzy safety: if the removed fails but the first sentence begins with
            // the same words (ignoring curly quotes/whitespace), remove that leading
            // instance. This prevents duplication when the captured materials are
            // present verbatim but differ only in quotes or spacing.
            const fuzzyMaterials = normalizeForCompare(summoningMaterials);
            const fuzzyRemainingStart = normalizeForCompare(remainingDescription).slice(0, fuzzyMaterials.length + 5);
            if (fuzzyMaterials && fuzzyRemainingStart.startsWith(fuzzyMaterials)) {
                // Build tolerant pattern anchored at start to remove the leading materials
                const anchored = new RegExp('^\\s*' + escapeRegExp(summoningMaterials).replace(/\r?\n/g, '\\s*').replace(/"/g, '["“”]?').replace(/\s+/g, '\\s+'), 'mi');
                if (anchored.test(remainingDescription)) {
                    if (debugMaterials) console.log('[CardLoader] Fuzzy removal of materials from beginning of remaining description');
                    remainingDescription = remainingDescription.replace(anchored, '').trim();
                }
            }
            if (debugMaterials && remainingDescription && summoningMaterials && remainingDescription.includes(summoningMaterials)) {
                console.warn('[CardLoader] duplication: materials found in remainingDescription after removal');
                console.log('summoningMaterials:', summoningMaterials);
                console.log('remainingDescription (start):', remainingDescription.slice(0, 200));
            }

            // Determine icon based on card type
            let materialIcon = '🧬';
            if (cardType) {
                // Case-insensitive for the same XYZ/Xyz reason as above.
                if (/\bFusion\b/i.test(cardType)) materialIcon = '🌀';
                else if (/\bSynchro\b/i.test(cardType)) materialIcon = '🌟';
                else if (/\bXyz\b/i.test(cardType)) materialIcon = '🌌';
                else if (/\bLink\b/i.test(cardType)) materialIcon = '🔗';
            }

            return cpSection(materialIcon, 'Materials', materialsText, '#a855f7')
                + `<div class="cp-section cp-body-text">${formatCardText(remainingDescription)}</div>`;
        }

        // Check for other effect types (Link, Ritual, Fusion, Synchro, XYZ). The
        // rule colour carries the distinction now, so these are plain hex values
        // rather than Tailwind classes that the build would have to know about.
        const effectTypes = [
            { pattern: /\[ Link Monster Effect \]/, icon: '🔗', label: 'Link Effect', rule: '#a855f7' },
            { pattern: /\[ Ritual Monster Effect \]/, icon: '📿', label: 'Ritual Effect', rule: '#f97316' },
            { pattern: /\[ Fusion Monster Effect \]/, icon: '🔥', label: 'Fusion Effect', rule: '#ef4444' },
            { pattern: /\[ Synchro Monster Effect \]/, icon: '⚡', label: 'Synchro Effect', rule: '#eab308' },
            { pattern: /\[ XYZ Monster Effect \]/, icon: '✨', label: 'Xyz Effect', rule: '#ec4899' }
        ];

        for (const effectType of effectTypes) {
            if (effectType.pattern.test(description)) {
                const match = description.match(new RegExp(`${effectType.pattern.source}(.*)`, 's'));
                if (match) {
                    const effectText = match[1].trim();
                    return cpSection(effectType.icon, effectType.label, formatCardText(effectText), effectType.rule);
                }
            }
        }

        // For regular cards, just the card text.
        return `<div class="cp-body-text">${formatCardText(description)}</div>`;
    }

    // Bold the quoted card names in a materials string. Returns escaped HTML: the
    // caller drops the result straight into innerHTML, and escaping upstream would
    // turn the very quotes this matches on into &quot; entities.
    // Matches straight double quotes "..." and curly quotes “...”; single quotes are
    // left alone because they are common inside card names.
    function linkifyMaterials(materials) {
        if (!materials) return materials;
        const text = String(materials);
        const re = /["“”]([^"“”]+)["“”]/g;
        let out = '';
        let last = 0;
        let match;
        while ((match = re.exec(text)) !== null) {
            out += esc(text.slice(last, match.index));
            out += `<strong class="font-bold">${esc(match[1])}</strong>`;
            last = match.index + match[0].length;
        }
        return out + esc(text.slice(last));
    }

    // Escape string for use in a regular expression
    function escapeRegExp(string) {
        return String(string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // Remove the given materials string from the description, but only if it appears
    // at the start of the string or on its own line; this prevents accidental removal
    // of similarly-named phrases that occur later in effect text.
    function removeMaterialsFromDescription(description, materials) {
        if (!materials) return description.trim();
        // Build a conservative pattern that matches the materials when it's alone
        // at the start of the string or immediately after a line break.
        // Replace actual newlines inside the captured materials with a permissive pattern
        // so we can match them even if the description uses different newline styles.
        const escaped = escapeRegExp(materials).replace(/\r?\n/g, '[\\r\\n\\s]+');
        // Allow the materials to appear after a line-start OR after list bullets/markers
        // such as '-', '•', '*' (sometimes API or pages include bullets). This keeps
        // the removal conservative while catching common formatting.
        const safePattern = new RegExp('(^|\\r?\\n)\\s*(?:[-•*\\u2022]\\s*)?' + escaped + '(?=\\s|$|\\r?\\n)', 'm');
        // Only perform the replacement when we can find it in the described safe location
        if (safePattern.test(description)) {
            return description.replace(safePattern, '$1').trim();
        }

        // Fallback: if the conservative match failed, try a more tolerant regex that
        // accepts optional quotes and flexible whitespace. This should remove the
        // materials line at the start of the description even if the API uses
        // curly quotes or slightly different spacing.
        const tolerant = escapeRegExp(materials)
            .replace(/\\"/g, '"')
            .replace(/"/g, '["“”]?')
            .replace(/\s+/g, '\\s+');
        const tolerantPattern = new RegExp('^\\s*' + tolerant + '(?=\\s|$|\\r?\\n)', 'mi');
        if (tolerantPattern.test(description)) {
            if (window && window.__CARDLOADER_DEBUG_MATERIALS__) {
                console.groupCollapsed('[CardLoader] Materials tolerant fallback');
                console.log('materials:', materials);
                console.log('description:', description);
                console.log('tolerantPattern:', tolerantPattern);
                console.groupEnd();
            }
            return description.replace(tolerantPattern, '').trim();
        }
        // Fallback: don't remove anything if it might only match effect text
        return description.trim();
    }

    // Normalize string to simplify comparisons (convert curly quotes to straight,
    // remove NBSPs, collapse whitespace, lowercase) — used for fuzzy matching.
    function normalizeForCompare(str) {
        if (!str) return '';
        return String(str)
            .replace(/[“”]/g, '"')
            .replace(/[’‘]/g, "'")
            .replace(/\u00A0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
    }

    // Monster attributes, in the game's own colours.
    const ATTRIBUTE_STYLES = {
        DARK:   { icon: 'fa-moon',     fg: '#c4b5fd', bg: 'rgba(124,58,237,0.18)',  border: 'rgba(167,139,250,0.45)' },
        LIGHT:  { icon: 'fa-sun',      fg: '#fde68a', bg: 'rgba(234,179,8,0.18)',   border: 'rgba(250,204,21,0.45)' },
        EARTH:  { icon: 'fa-mountain', fg: '#d6bfa4', bg: 'rgba(146,64,14,0.22)',   border: 'rgba(180,120,60,0.45)' },
        WATER:  { icon: 'fa-tint',     fg: '#93c5fd', bg: 'rgba(2,132,199,0.20)',   border: 'rgba(56,189,248,0.45)' },
        FIRE:   { icon: 'fa-fire',     fg: '#fca5a5', bg: 'rgba(220,38,38,0.20)',   border: 'rgba(248,113,113,0.45)' },
        WIND:   { icon: 'fa-wind',     fg: '#86efac', bg: 'rgba(22,163,74,0.20)',   border: 'rgba(74,222,128,0.45)' },
        DIVINE: { icon: 'fa-bolt',     fg: '#fcd34d', bg: 'rgba(180,83,9,0.25)',    border: 'rgba(251,191,36,0.55)' }
    };

    /**
     * Pill geometry lives in card-popup.css (.cp-pill); only the per-attribute
     * colours are passed in, as custom properties, so the palette stays here in JS
     * next to the data it describes.
     */
    function pillVars(fg, bg, border) {
        return `--pill-fg:${fg};--pill-bg:${bg};--pill-border:${border};`;
    }

    /**
     * The API uses -1 for the "?" ATK/DEF printed on cards like Slifer the Sky
     * Dragon; rendering it raw produced "ATK/-1".
     */
    function formatStatValue(value) {
        if (value === null || value === undefined || value === '') return null;
        const n = Number(value);
        if (Number.isNaN(n)) return esc(value);
        return n < 0 ? '?' : String(n);
    }

    /**
     * Attribute / Level / Rank / Pendulum Scale badges for the popup header.
     * Xyz monsters have a Rank rather than a Level, and Rank 0 exists (Number S0:
     * Utopic ZEXAL), so the level is tested against null rather than for truthiness.
     */
    function formatIdentityBar(cardInfo) {
        const type = cardInfo.type || '';
        if (!/Monster/i.test(type)) return '';

        const badges = [];

        const attribute = (cardInfo.attribute || '').toUpperCase();
        const attrStyle = ATTRIBUTE_STYLES[attribute];
        if (attrStyle) {
            badges.push(`
                <span class="cp-pill" style="${pillVars(attrStyle.fg, attrStyle.bg, attrStyle.border)}">
                    <i class="fas ${attrStyle.icon}"></i>${esc(attribute)}
                </span>`);
        }

        const level = cardInfo.level;
        if (level !== null && level !== undefined && level !== '') {
            const value = Number(level);
            if (!Number.isNaN(value) && value >= 0) {
                const isRank = /\bXyz\b/i.test(type);
                // Xyz frames are black with gold Rank stars; Level stars sit on a
                // warmer frame. Same glyph, different backing, as on the real cards.
                const bg = isRank ? 'rgba(15,23,42,0.9)' : 'rgba(217,119,6,0.16)';
                const border = isRank ? 'rgba(251,191,36,0.55)' : 'rgba(251,191,36,0.4)';
                const stars = '★'.repeat(Math.min(value, 13));
                badges.push(`
                    <span class="cp-pill" style="${pillVars('#fde68a', bg, border)}">
                        ${stars ? `<span class="cp-stars">${stars}</span>` : ''}
                        <span>${isRank ? 'Rank' : 'Lv'} ${value}</span>
                    </span>`);
            }
        }

        const scale = cardInfo.scale;
        if (scale !== null && scale !== undefined && scale !== '') {
            // Blue on the left, red on the right, as the scales are printed.
            const gradient = 'linear-gradient(90deg,rgba(37,99,235,0.28) 0%,rgba(220,38,38,0.28) 100%)';
            badges.push(`
                <span class="cp-pill" style="${pillVars('#e2e8f0', gradient, 'rgba(148,163,184,0.35)')}">
                    <i class="fas fa-arrows-alt-h"></i>Scale ${esc(scale)}
                </span>`);
        }

        if (!badges.length) return '';
        return `<div class="cp-pills">${badges.join('')}</div>`;
    }

    /**
     * ATK / DEF (or ATK / Link rating) as a pair of tiles, replacing the old
     * single "ATK/1500 DEF/1200" text line.
     */
    function formatStatTiles(cardInfo) {
        if (!/Monster/i.test(cardInfo.type || '')) return '';

        const tile = (label, value, color) => `
            <div class="cp-tile">
                <div class="cp-label">${label}</div>
                <div class="cp-tile-value" style="--tile-fg:${color};">${value}</div>
            </div>`;

        const tiles = [];
        const atk = formatStatValue(cardInfo.atk);
        if (atk !== null) tiles.push(tile('ATK', atk, '#fbbf24'));

        if (cardInfo.linkval !== null && cardInfo.linkval !== undefined && cardInfo.linkval !== '') {
            tiles.push(tile('Link', `LINK-${esc(cardInfo.linkval)}`, '#60a5fa'));
        } else {
            const def = formatStatValue(cardInfo.def);
            if (def !== null) tiles.push(tile('DEF', def, '#93c5fd'));
        }

        if (!tiles.length) return '';
        return `<div class="cp-tiles">${tiles.join('')}</div>`;
    }

    /**
     * Get the appropriate icon for a card type
     */
    function getCardTypeIcon(race, type) {
        const iconMap = {
            // Spell Cards
            'Field': '🏞️',
            'Quick-Play': '⚡',
            'Continuous': type.includes('Spell') ? '🔄' : '🔄', // Same icon for both spell and trap
            'Equip': '⚔️',
            'Ritual': '📿',
            'Normal': '✨',
            // Trap Cards
            'Counter': '🛡️'
        };

        return iconMap[race] || '✨'; // Default to sparkle if no specific icon
    }

    // The Sets tab's languages, in button order. Region codes are Yugipedia's (as stored in
    // the Supabase sets table); the English, French and Japanese sub-regions fold into their
    // language and get a tag on their rows instead (SET_SUBREGIONS).
    const SET_LANGUAGES = [
        { key: 'en', name: 'English', regions: ['en', 'na', 'eu', 'au', 'oc'] },
        { key: 'jp', name: 'Japanese', regions: ['jp', 'ja'] },
        { key: 'ae', name: 'Asian-English', regions: ['ae'] },
        { key: 'kr', name: 'Korean', regions: ['kr'] },
        { key: 'sc', name: 'Simplified Chinese', regions: ['sc'] },
        { key: 'tc', name: 'Traditional Chinese', regions: ['tc'] },
        { key: 'fr', name: 'French', regions: ['fr', 'fc'] },
        { key: 'de', name: 'German', regions: ['de'] },
        { key: 'it', name: 'Italian', regions: ['it'] },
        { key: 'pt', name: 'Portuguese', regions: ['pt'] },
        { key: 'sp', name: 'Spanish', regions: ['sp'] }
    ];
    const SET_SUBREGIONS = {
        na: 'North American', eu: 'European', au: 'Australian', oc: 'Oceanic',
        ja: 'Japanese-Asian', fc: 'French-Canadian'
    };

    // Rarity colour coding. Hex rather than Tailwind classes so the rows
    // still read correctly without output.css.
    function rarityColor(rarity) {
        if (rarity.includes('Secret')) return '#fde047';
        if (rarity.includes('Ultra')) return '#fbbf24';
        if (rarity.includes('Super')) return '#60a5fa';
        if (rarity.includes('Rare')) return '#22d3ee';
        return '#94a3b8';
    }

    // A set row's rarities run from the plain print to the collector prints, so the
    // ones a row shows before "+N" are the ones most readers will own.
    function rarityRank(rarity) {
        if (/short print/i.test(rarity)) return 0;
        if (/starlight|collector|quarter century|ghost|gold|platinum|prismatic|ultimate|10000|parallel|holographic|millennium|extra secret|\d+(st|nd|rd|th) secret/i.test(rarity)) return 5;
        if (/secret/i.test(rarity)) return 4;
        if (/ultra/i.test(rarity)) return 3;
        if (/super/i.test(rarity)) return 2;
        if (/rare/i.test(rarity)) return 1;
        return 0;
    }

    // Rows with more rarities than this show the first SET_RARITIES_SHOWN and a "+N" button.
    const SET_RARITIES_MAX = 3;
    const SET_RARITIES_SHOWN = 2;

    /**
     * The prints the Sets tab lists: Supabase's printings (every region), plus any
     * YGOProDeck print whose set code Supabase doesn't have yet. Without Supabase
     * printings it is YGOProDeck's English list alone, as before. YGOProDeck's per-print
     * prices are carried over by set code and rarity.
     */
    function collectPrintings(cardInfo) {
        const apiSets = cardInfo.card_sets || [];
        const printKey = (code, rarity) => `${code}|${rarity}`.toLowerCase();
        const prices = {};
        apiSets.forEach(set => {
            const price = parseFloat(set.set_price);
            if (price > 0) prices[printKey(set.set_code || '', set.set_rarity || '')] = price;
        });

        const printings = (cardInfo.printings || []).map(print => Object.assign({}, print));
        const knownCodes = new Set(printings.map(print => print.set_code.toLowerCase()));
        apiSets.forEach(set => {
            if (knownCodes.has((set.set_code || '').toLowerCase())) return;
            printings.push({ region: 'en', set_name: set.set_name || '', set_code: set.set_code || '', rarity: set.set_rarity || '' });
        });
        printings.forEach(print => { print.price = prices[printKey(print.set_code, print.rarity)] || 0; });
        return printings;
    }

    /**
     * Format sets section HTML for card popup
     * One button per language (when there is more than one), each showing that
     * language's sets with every rarity they were printed in.
     * @param {Object} cardInfo - Card data object
     * @returns {string} HTML string for sets section
     */
    function formatSetsSection(cardInfo) {
        const printings = cardInfo ? collectPrintings(cardInfo) : [];
        if (printings.length === 0) {
            return '<p class="cp-note">No set data available.</p>';
        }

        // Language -> one entry per set and code, holding every rarity it was printed in.
        const languages = new Map();
        printings.forEach(print => {
            const known = SET_LANGUAGES.find(language => language.regions.includes(print.region));
            const language = known || { key: print.region || '?', name: (print.region || 'Other').toUpperCase() };
            if (!languages.has(language.key)) languages.set(language.key, Object.assign({ entries: new Map() }, language));
            const entries = languages.get(language.key).entries;
            const entryKey = `${print.set_name}|${print.set_code}|${print.region}`;
            if (!entries.has(entryKey)) entries.set(entryKey, { ...print, rarities: [] });
            const rarities = entries.get(entryKey).rarities;
            if (!rarities.some(r => r.rarity === print.rarity)) rarities.push({ rarity: print.rarity, price: print.price });
        });
        const order = key => {
            const index = SET_LANGUAGES.findIndex(language => language.key === key);
            return index === -1 ? SET_LANGUAGES.length : index;
        };
        const groups = [...languages.values()].sort((a, b) => order(a.key) - order(b.key) || a.key.localeCompare(b.key));

        const formatEntry = entry => {
            const subregion = SET_SUBREGIONS[entry.region];
            const sorted = entry.rarities.filter(r => r.rarity)
                .sort((a, b) => rarityRank(a.rarity) - rarityRank(b.rarity));
            const shown = sorted.length > SET_RARITIES_MAX ? SET_RARITIES_SHOWN : sorted.length;
            const hidden = sorted.slice(shown);
            const rarities = sorted.map((r, index) => `
                <span class="cp-rarity${index < shown ? '' : ' cp-hidden'}">
                    <span class="cp-label" style="color:${rarityColor(r.rarity)};">${esc(r.rarity)}</span>
                    ${r.price > 0 ? `<span class="cp-price">$${r.price.toFixed(2)}</span>` : ''}
                </span>`).join('') + (hidden.length ? `
                <button type="button" class="cp-rarity-more" aria-label="Show ${hidden.length} more rarities"
                    title="${esc(hidden.map(r => r.rarity).join(', '))}">+${hidden.length}</button>` : '');
            return `
                <div class="cp-setrow">
                    <div style="flex:1;min-width:0;">
                        <div class="cp-setname" title="${esc(entry.set_name)}">${esc(entry.set_name)}</div>
                        <div class="cp-setmeta">
                            ${entry.set_code ? `<span class="cp-setcode">${esc(entry.set_code)}</span>` : ''}
                            ${subregion ? `<span class="cp-setregion" title="${esc(subregion)} print">${esc(entry.region.toUpperCase())}</span>` : ''}
                            ${rarities}
                        </div>
                    </div>
                </div>`;
        };

        const lists = groups.map((group, index) => {
            const entries = [...group.entries.values()].sort((a, b) =>
                a.set_name.localeCompare(b.set_name) || a.set_code.localeCompare(b.set_code));
            const count = `${entries.length} Set${entries.length > 1 ? 's' : ''}`;
            return `
                <div class="cp-region-list${index ? ' cp-hidden' : ''}" data-region="${esc(group.key)}">
                    <div class="cp-head">📦 ${count}${groups.length > 1 ? ` · ${esc(group.name)}` : ''}</div>
                    <div>${entries.map(formatEntry).join('')}</div>
                </div>`;
        }).join('');

        const buttons = groups.length > 1 ? `
            <div class="cp-regions" role="group" aria-label="Printing language">
                ${groups.map((group, index) => `
                    <button type="button" class="cp-region${index ? '' : ' is-active'}" data-region="${esc(group.key)}"
                        aria-pressed="${index ? 'false' : 'true'}"
                        title="${esc(group.name)} · ${group.entries.size} set${group.entries.size > 1 ? 's' : ''}">${esc(group.key.toUpperCase())}</button>`).join('')}
            </div>` : '';

        return buttons + lists;
    }

    /**
     * Sets tab clicks: a language button shows that language's list from the top,
     * and a row's "+N" button shows the rest of its rarities.
     */
    function bindSetsArea(setsArea) {
        setsArea.addEventListener('click', (e) => {
            const more = e.target.closest('.cp-rarity-more');
            if (more) {
                e.stopPropagation();
                more.parentElement.querySelectorAll('.cp-rarity.cp-hidden').forEach(r => r.classList.remove('cp-hidden'));
                more.remove();
                keepPopupInView();
                return;
            }
            const button = e.target.closest('.cp-region');
            if (!button) return;
            e.stopPropagation();
            setsArea.querySelectorAll('.cp-region').forEach(other => {
                const active = other === button;
                other.classList.toggle('is-active', active);
                other.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            setsArea.querySelectorAll('.cp-region-list').forEach(list => {
                list.classList.toggle('cp-hidden', list.dataset.region !== button.dataset.region);
            });
            const body = setsArea.closest('.cp-body-area');
            if (body) body.scrollTop = 0;
            keepPopupInView();
        });
    }

    /**
     * Switching tabs or languages changes the popup's height after movePopup() placed
     * it. The height is capped at the viewport (card-popup.css), so moving it back up
     * keeps the bottom on screen. Desktop only: on phones the popup is centred.
     */
    function keepPopupInView() {
        if (!popup || window.innerWidth <= 768) return;
        const cushion = 20;
        const rect = popup.getBoundingClientRect();
        if (rect.bottom > window.innerHeight - cushion) {
            popup.style.top = `${Math.max(cushion, window.innerHeight - cushion - rect.height)}px`;
        }
    }

    /**
     * Format price section HTML for card popup
     * Uses prices from YGOProDeck API (card_prices array)
     * @param {Object} cardInfo - Card data object from API
     * @param {Object} [options]
     * @param {boolean} [options.wrapper=true] - false omits the bordered container,
     *        for callers that already render one (the popup's Prices tab).
     * @returns {string} HTML string for price section
     */
    function formatPriceSection(cardInfo, options = {}) {
        const withWrapper = options.wrapper !== false;
        if (!cardInfo || !cardInfo.card_prices || !cardInfo.card_prices[0]) {
            return '';
        }

        const prices = cardInfo.card_prices[0];
        const tcgPrice = parseFloat(prices.tcgplayer_price);
        const cmPrice = parseFloat(prices.cardmarket_price);

        // If both prices are 0 or missing, don't show price section
        if ((!tcgPrice || tcgPrice === 0) && (!cmPrice || cmPrice === 0)) {
            return '';
        }

        const encodedName = encodeURIComponent(cardInfo.name);

        // Build TCGplayer URL with optional affiliate tag
        let tcgUrl = `https://www.tcgplayer.com/search/yugioh/product?q=${encodedName}`;
        if (CONFIG.TCGPLAYER_AFFILIATE_TAG) {
            tcgUrl += `&utm_campaign=affiliate&utm_medium=${CONFIG.TCGPLAYER_AFFILIATE_TAG}`;
        }

        // Cardmarket URL
        const cmUrl = `https://www.cardmarket.com/en/YuGiOh/Products/Search?searchString=${encodedName}`;

        let priceHtml = withWrapper ? '<div class="cp-divider">' : '';
        priceHtml += '<div class="cp-head">💰 Market Prices</div>';

        // Main price comparison bar
        const maxPrice = Math.max(tcgPrice || 0, cmPrice || 0);
        const bar = (href, label, amount, gradient, width) => `
            <a href="${href}" target="_blank" rel="noopener noreferrer" class="cp-bar-row">
                <div class="cp-bar-head">
                    <span>${label}</span>
                    <span class="cp-price">${amount}</span>
                </div>
                <div class="cp-bar-track">
                    <div class="cp-bar-fill" style="width:${width}%;--bar-bg:${gradient};"></div>
                </div>
            </a>`;

        if (maxPrice > 0) {
            priceHtml += '<div style="margin-bottom:12px;">';

            if (tcgPrice && tcgPrice > 0) {
                priceHtml += bar(tcgUrl, 'TCGplayer', `$${tcgPrice.toFixed(2)}`,
                    'linear-gradient(90deg,#3b82f6,#60a5fa)', (tcgPrice / maxPrice) * 100);
            }

            if (cmPrice && cmPrice > 0) {
                priceHtml += bar(cmUrl, 'Cardmarket', `€${cmPrice.toFixed(2)}`,
                    'linear-gradient(90deg,#f59e0b,#fbbf24)', (cmPrice / maxPrice) * 100);
            }

            priceHtml += '</div>';
        }

        // Price by printing chart (if card_sets available)
        if (cardInfo.card_sets && cardInfo.card_sets.length > 0) {
            const setsWithPrices = cardInfo.card_sets
                .filter(s => s.set_price && parseFloat(s.set_price) > 0)
                .map(s => ({ ...s, price: parseFloat(s.set_price) }))
                .sort((a, b) => b.price - a.price)
                .slice(0, 6); // Top 6 most expensive

            if (setsWithPrices.length > 0) {
                const maxSetPrice = setsWithPrices[0].price;

                priceHtml += '<div class="cp-divider">';
                priceHtml += '<div class="cp-head">📊 Price by Printing (Top 6)</div>';

                setsWithPrices.forEach(set => {
                    const width = (set.price / maxSetPrice) * 100;
                    const rarity = set.set_rarity || '';

                    // Colour by rarity, matching formatSetsSection's rarity colours.
                    let barBg = 'linear-gradient(90deg,#64748b,#94a3b8)'; // default slate
                    if (rarity.includes('Secret')) barBg = 'linear-gradient(90deg,#eab308,#fde047)';
                    else if (rarity.includes('Ultra')) barBg = 'linear-gradient(90deg,#f59e0b,#fbbf24)';
                    else if (rarity.includes('Super')) barBg = 'linear-gradient(90deg,#3b82f6,#60a5fa)';
                    else if (rarity.includes('Rare')) barBg = 'linear-gradient(90deg,#06b6d4,#22d3ee)';

                    priceHtml += `
                        <div class="cp-bar-row">
                            <div class="cp-bar-head">
                                <span class="cp-setname" style="max-width:180px;" title="${esc(set.set_name)}">${esc(set.set_code || set.set_name)}</span>
                                <span class="cp-price">$${set.price.toFixed(2)}</span>
                            </div>
                            <div class="cp-bar-track">
                                <div class="cp-bar-fill" style="width:${width}%;--bar-bg:${barBg};"></div>
                            </div>
                        </div>`;
                });

                priceHtml += '</div>';
            }
        }

        if (withWrapper) priceHtml += '</div>';
        return priceHtml;
    }

    /**
     * Show popup with card details
     */
    /**
     * Switch popup tab
     */
    window.switchPopupTab = function (tabName) {
        const popup = document.getElementById('shared-card-popup');
        if (!popup) return;

        // Update tab buttons
        popup.querySelectorAll('.popup-tab-btn').forEach(btn => {
            btn.classList.toggle('is-active', btn.dataset.tab === tabName);
        });

        // Update tab content
        popup.querySelectorAll('.popup-tab-content').forEach(content => {
            content.classList.toggle('cp-hidden', content.id !== `tab-${tabName}`);
        });

        // The tab body scrolls on its own, so each tab opens at its top.
        const body = popup.querySelector('.cp-body-area');
        if (body) body.scrollTop = 0;
        keepPopupInView();
    };

    /**
     * Show popup by card name - can be called directly without requiring card to be pre-loaded
     * Fetches card data first if needed, then shows the popup
     * @param {string} cardName - Name of the card to show
     * @param {Event} event - Optional click event for positioning
     */
    async function showPopupByName(cardName, event) {
        if (!cardName) return;

        // Stop propagation immediately to prevent document click from closing existing popup
        // before the new one opens (during the await fetch)
        if (event && event.stopPropagation) {
            event.stopPropagation();
        }

        // Create a synthetic event if none provided
        if (!event) {
            event = {
                stopPropagation: () => { },
                clientX: window.innerWidth / 2,
                clientY: window.innerHeight / 2
            };
        }

        // Check if card is already in cache
        if (!cardDataCache[cardName]) {
            try {
                // fetchCardData throws when the card can't be resolved anywhere.
                if (!await fetchCardData(cardName)) throw new Error('no data');
            } catch (error) {
                console.warn('[CardLoader] Could not fetch card:', cardName, error);
                return;
            }
        }

        // Now show the popup
        showPopup(event, cardName);
    }

    function showPopup(event, cardName) {
        // Cancel pending hide if any
        if (hideTimeout) {
            clearTimeout(hideTimeout);
            hideTimeout = null;
        }

        // Stop event propagation to prevent immediate hide
        event.stopPropagation();

        // If clicking the same card, toggle popup off
        if (currentCard === cardName && activePopup) {
            hidePopup();
            return;
        }

        // Force hide previous popup immediately without delay
        if (activePopup) {
            activePopup.style.opacity = 0;
            activePopup.style.display = 'none';
            activePopup = null;
            currentCard = null;
        }

        if (!popup) return;

        const cardInfo = cardDataCache[cardName];
        if (!cardInfo) return;

        // Lazy load the description if it's missing, and the sets, prices and release date,
        // which card lookups no longer fetch up front (see enrichCardData).
        const needsFetch = !cardInfo.desc || !cardInfo._enriched;

        if (needsFetch && !cardInfo.is_dummy && !cardInfo._fetching) {
            cardInfo._fetching = true;
            console.log('[CardLoader] Lazy loading details for:', cardName);
            fetchCardData(cardName).then(enrichCardData).then(data => {
                cardInfo._fetching = false;
                if (data) {
                    Object.assign(cardInfo, data);
                    if (activePopup && currentCard === cardName) {
                        const descArea = document.getElementById('popup-desc-area');
                        if (descArea) descArea.innerHTML = formatCardDescription(cardInfo.desc, cardInfo.type, cardInfo.name);

                        // Update price and sets
                        const priceArea = document.getElementById('popup-price-area');
                        if (priceArea) priceArea.innerHTML = formatPriceSection(cardInfo, { wrapper: false }) || '<p class="cp-note">No price data available.</p>';
                        const setsArea = document.getElementById('popup-sets-area');
                        if (setsArea) setsArea.innerHTML = formatSetsSection(cardInfo);

                        // Update release date
                        const misc = cardInfo.misc_info ? cardInfo.misc_info[0] : null;
                        if (misc && (misc.tcg_date || misc.ocg_date)) {
                            const dateStr = misc.tcg_date || misc.ocg_date;
                            const dateHeader = document.getElementById('popup-release-date');
                            if (dateHeader) {
                                dateHeader.textContent = `Release: ${dateStr}`;
                                dateHeader.classList.remove('hidden');
                            }
                        }

                        // Update Genesys points badge
                        const genesysBadge = document.getElementById('popup-genesys-points');
                        if (genesysBadge && !cardInfo.is_dummy) {
                            const pts = getGenesysPoints(cardName, currentBanlistFormat);
                            genesysBadge.outerHTML = formatGenesysBadge(pts);
                        }

                        // Re-position the popup after content update to prevent it from going off-screen
                        // We must wait for the DOM to update with the new content
                        requestAnimationFrame(() => {
                            if (activePopup && currentCard === cardName) {
                                movePopup(event);
                            }
                        });
                    }
                }
            }).catch(e => { console.warn(e); cardInfo._fetching = false; });
        }

        // ATK/DEF tiles, and the attribute / Level-or-Rank / Pendulum Scale badges.
        const stats = formatStatTiles(cardInfo);
        const identityBar = formatIdentityBar(cardInfo);

        let cardType;
        const race = cardInfo.race || 'Unknown';

        const infoType = cardInfo.type || '';
        if (infoType.includes('Monster')) {
            cardType = `[${race} / ${infoType.replace(' Monster', '')}]`;
        } else if (infoType.includes('Spell')) {
            const icon = getCardTypeIcon(race, infoType);
            cardType = `${icon} [${race} Spell]`;
        } else if (infoType.includes('Trap')) {
            const icon = getCardTypeIcon(race, infoType);
            cardType = `${icon} [${race} Trap]`;
        } else {
            cardType = `[${race} Card]`;
        }

        // Use card ID as passcode for tag lookup
        const cardPasscode = cardInfo.id;

        // Release Date extraction
        let releaseDateHtml = '';
        const misc = cardInfo.misc_info ? cardInfo.misc_info[0] : null;
        if (misc && (misc.tcg_date || misc.ocg_date)) {
            releaseDateHtml = `Release: ${misc.tcg_date || misc.ocg_date}`;
        }

        // Genesys points extraction
        const genesysPoints = cardInfo.is_dummy ? null : getGenesysPoints(cardInfo.name, currentBanlistFormat);
        const genesysBadgeHtml = (genesysPoints !== null) ? formatGenesysBadge(genesysPoints) : '';

        // The Prices tab supplies its own container.
        const priceHtml = formatPriceSection(cardInfo, { wrapper: false });

        popup.innerHTML = `
            <div class="cp-root">
                <div class="cp-head-area">
                    <div class="cp-titlebar">
                        <h3 class="cp-title">${esc(cardInfo.name)}</h3>
                        <div class="cp-title-meta">
                            ${genesysBadgeHtml}
                            <span id="popup-release-date" class="cp-chip ${releaseDateHtml ? '' : 'cp-hidden'}">${releaseDateHtml}</span>
                        </div>
                    </div>

                    ${identityBar}

                    <button type="button" id="popup-full-art-btn" class="cp-artbtn">
                        <i class="fas fa-image"></i><span>View Full Art</span>
                    </button>

                    <!-- Tab Navigation -->
                    <div class="cp-tabs">
                        <button type="button" data-tab="details" class="popup-tab-btn cp-tab is-active">Details</button>
                        <button type="button" data-tab="sets" class="popup-tab-btn cp-tab">Sets</button>
                        <button type="button" data-tab="prices" class="popup-tab-btn cp-tab">Prices</button>
                    </div>

                    <!-- Card Type (below tabs) -->
                    <div><span class="cp-typeline">${cardType}</span></div>
                </div>

                <div class="cp-body-area">
                    <!-- Details Tab -->
                    <div id="tab-details" class="popup-tab-content">
                        <div id="popup-desc-area">
                            ${cardInfo.desc ? formatCardDescription(cardInfo.desc, cardInfo.type, cardInfo.name) : '<p class="cp-note">Loading details…</p>'}
                        </div>
                        ${stats}
                        <!-- Tags Section (below details). Only rendered when Supabase
                             is configured; otherwise it sat on "Loading tags…" forever. -->
                        ${getSupabaseClient() ? `
                        <div class="cp-divider">
                            <div class="cp-head">🏷️ Gameplay Tags</div>
                            <div id="card-tags-container"><p class="cp-note">Loading tags…</p></div>
                        </div>` : ''}
                    </div>

                    <!-- Prices Tab -->
                    <div id="tab-prices" class="popup-tab-content cp-hidden">
                        <div id="popup-price-area">
                            ${priceHtml || (cardInfo._fetching ? '<p class="cp-note">Loading prices…</p>' : '<p class="cp-note">No price data available.</p>')}
                        </div>
                    </div>

                    <!-- Sets Tab -->
                    <div id="tab-sets" class="popup-tab-content cp-hidden">
                        <div id="popup-sets-area">
                            ${cardInfo._fetching && !cardInfo.printings ? '<p class="cp-note">Loading sets…</p>' : formatSetsSection(cardInfo)}
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Bound as listeners rather than inline onclick attributes, so card names
        // never have to survive a trip through HTML attribute parsing.
        const fullArtBtn = popup.querySelector('#popup-full-art-btn');
        if (fullArtBtn) {
            fullArtBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                showLargeImageModal(cardInfo.name, e);
            });
        }
        popup.querySelectorAll('.popup-tab-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                window.switchPopupTab(btn.dataset.tab);
            });
        });
        // On the container, so it keeps working when the lazy load replaces the list.
        const setsArea = popup.querySelector('#popup-sets-area');
        if (setsArea) bindSetsArea(setsArea);

        popup.style.display = 'block';
        popup.style.zIndex = '10000';
        // Ensure popup width is enforced
        if (window.innerWidth >= 768) {
            popup.style.maxWidth = '420px';
            popup.style.width = '420px';
        }
        movePopup(event);
        popup.style.pointerEvents = 'auto'; // Enable pointer events for clicks inside
        setTimeout(() => { popup.style.opacity = 1; }, 10);
        activePopup = popup;
        lastShown = Date.now();
        currentCard = cardName;

        // Asynchronously update Genesys badge if cache was not ready yet
        if (!cardInfo.is_dummy && (!genesysCache.tcg || Object.keys(genesysCache.tcg).length === 0)) {
            fetchGenesysData().then(() => {
                if (activePopup && currentCard === cardName) {
                    const badge = activePopup.querySelector('#popup-genesys-points');
                    if (badge) {
                        const pts = getGenesysPoints(cardName, currentBanlistFormat);
                        badge.outerHTML = formatGenesysBadge(pts);
                    }
                }
            });
        }

        // Fetch and display tags asynchronously
        if (cardPasscode && getSupabaseClient()) {
            fetchCardTags(cardPasscode).then(tags => {
                const tagsContainer = popup.querySelector('#card-tags-container');
                if (tagsContainer) {
                    if (tags.length > 0) {
                        // The container already supplies the divider and heading, so
                        // ask for the bare groups. This used to be done by regex-
                        // matching the helper's exact class strings, which broke
                        // silently whenever those classes changed.
                        tagsContainer.innerHTML = formatTagsSection(tags, cardPasscode, { bare: true });
                    } else {
                        tagsContainer.innerHTML = '<p class="cp-note">No tags found for this card.</p>';
                    }
                }
            });
        }
    }

    function hidePopup() {
        if (Date.now() - lastShown < 100) return;
        if (activePopup) {
            activePopup.style.opacity = 0;
            activePopup.style.pointerEvents = 'none'; // Disable pointer events

            if (hideTimeout) clearTimeout(hideTimeout);
            hideTimeout = setTimeout(() => {
                // Only hide if no active popup is set (meaning we haven't re-opened)
                if (!activePopup && popup) popup.style.display = 'none';
                hideTimeout = null;
            }, 200);

            activePopup = null;
            currentCard = null;
        }
    }

    /**
     * Position popup near cursor (using fixed positioning relative to viewport)
     */
    function movePopup(event) {
        if (!popup) return;

        const isMobile = window.innerWidth <= 768;

        if (isMobile) {
            // On mobile, use CSS centering to handle dynamic content resizing
            popup.style.position = 'fixed';
            popup.style.left = '50%';
            popup.style.top = '50%';
            popup.style.transform = 'translate(-50%, -50%)';
            popup.style.margin = '0';
            popup.style.maxHeight = 'calc(100vh - 40px)';
            popup.style.overflowY = 'auto';
        } else {
            // Desktop: position near cursor
            popup.style.transform = 'none';

            const cushion = 20;
            const viewportWidth = window.innerWidth;
            const viewportHeight = window.innerHeight;

            // Measure dimensions immediately (forces a reflow, which is consistent)
            const popupWidth = popup.offsetWidth || 400;
            const popupHeight = popup.offsetHeight || 500;

            // Calculate available space in each direction from cursor
            const spaceRight = viewportWidth - event.clientX - cushion;
            const spaceLeft = event.clientX - cushion;
            const spaceBelow = viewportHeight - event.clientY - cushion;
            const spaceAbove = event.clientY - cushion;

            let x, y;

            // Horizontal positioning: prefer right, fallback to left, then clamp
            if (spaceRight >= popupWidth) {
                x = event.clientX + cushion;
            } else if (spaceLeft >= popupWidth) {
                x = event.clientX - popupWidth - cushion;
            } else {
                // Not enough space on either side, center horizontally and clamp
                x = Math.max(cushion, Math.min(event.clientX - popupWidth / 2, viewportWidth - popupWidth - cushion));
            }

            // Vertical positioning: prefer below, fallback to above, then clamp
            if (spaceBelow >= popupHeight) {
                y = event.clientY + cushion;
            } else if (spaceAbove >= popupHeight) {
                y = event.clientY - popupHeight - cushion;
            } else {
                // Not enough space above or below, position to fit in viewport
                // Try to center it vertically if it fits, otherwise pin to top/bottom with scrolling
                if (viewportHeight > popupHeight) {
                    y = (viewportHeight - popupHeight) / 2;
                } else {
                    y = cushion;
                }
            }

            // Final bounds check to ensure popup is always fully visible
            if (x < cushion) x = cushion;
            if (x + popupWidth > viewportWidth - cushion) x = viewportWidth - popupWidth - cushion;

            // Vertical constraints
            if (y < cushion) y = cushion;
            if (y + popupHeight > viewportHeight - cushion) {
                // If it pushes off bottom, move it up
                y = Math.max(cushion, viewportHeight - popupHeight - cushion);
            }

            // Handle case where popup is taller than viewport
            if (popupHeight > viewportHeight - (cushion * 2)) {
                y = cushion;
                popup.style.maxHeight = `${viewportHeight - cushion * 2}px`;
                popup.style.overflowY = 'auto';
            } else {
                popup.style.maxHeight = '';
                popup.style.overflowY = '';
            }

            // Use fixed positioning (stays in viewport, doesn't scroll with page)
            popup.style.position = 'fixed';
            popup.style.left = `${x}px`;
            popup.style.top = `${y}px`;
        }
    }

    /**
     * Preload card data for faster display
     */
    async function preloadCards(cardNames) {
        const promises = cardNames.map(async (cardName) => {
            if (cardDataCache[cardName]) return;
            // Placeholders ("Any card your opponent controls", "dummy-0") aren't real
            // cards: loadCard shows them as a card back, so there's nothing to fetch.
            const lowerName = String(cardName).toLowerCase();
            if (lowerName.startsWith('dummy-') || lowerName.startsWith('any ')) return;

            try {
                const cardInfo = await fetchCardData(cardName);
                if (cardInfo) {
                    cardInfo.hosted_image_url = `${CONFIG.IMAGE_BASE_URL}/${encodeURIComponent(cardInfo.id)}.png`;
                }
            } catch (error) {
                console.warn(`Failed to preload card: ${cardName}`, error);
            }
        });

        await Promise.all(promises);
        console.log(`Preloaded ${cardNames.length} cards`);
    }

    // ========================================
    // BANLIST FUNCTIONALITY
    // ========================================

    // Note: fetchBanlistData is defined earlier in the file with multi-format support


    /**
     * Fetch Discord links from JSON file
     * @returns {Promise<Array>} Array of Discord link objects
     */
    async function fetchDiscordLinks() {
        if (Object.keys(discordLinksCache).length > 0) {
            return discordLinksCache;
        }

        try {
            const response = await fetch(DISCORD_LINKS_URL);
            if (!response.ok) {
                throw new Error(`Discord links fetch error: ${response.status}`);
            }

            const data = await response.json();

            // Convert array to object for faster lookup
            data.forEach(item => {
                discordLinksCache[item.archetype.toLowerCase()] = item.link;
            });

            console.log('[CardLoader] Discord links cached:', Object.keys(discordLinksCache).length, 'archetypes');
            return discordLinksCache;
        } catch (error) {
            console.error('[CardLoader] Failed to fetch Discord links:', error);
            return {};
        }
    }
    /**
     * Check banlist status for specific cards
     * @param {Array<string>} cardNames - Array of card names to check
     * @param {Object} options - Configuration options
     * @returns {Promise<Object>} Object with categorized banned cards
     */
    async function checkBanlistStatus(cardNames, options = {}) {
        const defaults = {
            includeRelated: true, // Include synergistic cards
            relatedCards: [], // Additional cards to check (e.g., generic staples)
        };

        const config = { ...defaults, ...options };
        const allCardsToCheck = [...cardNames];

        if (config.includeRelated && config.relatedCards.length > 0) {
            allCardsToCheck.push(...config.relatedCards);
        }

        const format = currentBanlistFormat;
        const banlist = await fetchBanlistData(format);

        const result = {
            forbidden: [],
            limited: [],
            semiLimited: [],
            unrestricted: [],
            hasRestrictions: false,
        };

        allCardsToCheck.forEach(cardName => {
            const status = lookupBanlistStatus(cardName, format, banlist);

            if (status === 'Forbidden') {
                result.forbidden.push(cardName);
                result.hasRestrictions = true;
            } else if (status === 'Limited') {
                result.limited.push(cardName);
                result.hasRestrictions = true;
            } else if (status === 'Semi-Limited') {
                result.semiLimited.push(cardName);
                result.hasRestrictions = true;
            } else {
                result.unrestricted.push(cardName);
            }
        });

        return result;
    }

    /**
     * Render banlist section in a container
     * @param {string} containerId - ID of container element
     * @param {Array<string>} archetypeCards - Array of archetype card names
     * @param {Object} options - Configuration options
     */
    async function renderBanlistSection(containerId, cards, options) {
        const container = document.getElementById(containerId);

        if (!container) {
            console.error(`[CardLoader] Container with ID "${containerId}" not found`);
            return;
        }

        // Store render params for format switching
        container._banlistParams = { cards, options };

        // Detect page color scheme from existing headers or accent classes
        const detectPageColors = () => {
            // Look for existing h2/h3 elements to detect text color
            const headers = document.querySelectorAll('h2, h3');
            let headerColor = 'text-white'; // default

            for (const header of headers) {
                const classes = Array.from(header.classList);
                const textColorClass = classes.find(c => c.startsWith('text-') && !c.includes('gray'));
                if (textColorClass) {
                    headerColor = textColorClass;
                    break;
                }
            }

            // Look for body/paragraph text color
            const paragraphs = document.querySelectorAll('p, li, .card p');
            let bodyTextColor = 'text-white'; // default

            for (const p of paragraphs) {
                const classes = Array.from(p.classList);
                const textColorClass = classes.find(c => c.startsWith('text-') && !c.includes('gray'));
                if (textColorClass) {
                    bodyTextColor = textColorClass;
                    break;
                }
            }

            // Look for accent color (often in strong/bold elements or specific class)
            const accentElements = document.querySelectorAll('.text-accent, strong[class*="text-"]');
            let accentColor = 'text-yellow-400'; // default

            for (const element of accentElements) {
                const classes = Array.from(element.classList);
                const colorClass = classes.find(c => c.startsWith('text-') && !c.includes('gray'));
                if (colorClass) {
                    accentColor = colorClass;
                    break;
                }
            }

            return { headerColor, bodyTextColor, accentColor };
        };

        const pageColors = detectPageColors();
        console.log('[CardLoader] Detected page colors:', pageColors);

        // Check if container has a parent section and if it needs a header
        const parentSection = container.closest('section');
        if (parentSection) {
            // Add proper spacing classes to the section
            if (!parentSection.classList.contains('mt-10')) {
                parentSection.classList.add('mt-10', 'md:mt-16', 'mb-10', 'md:mb-16');
            }

            // Inject the header if it doesn't exist
            if (!parentSection.querySelector('h2.banlist-header')) {
                const header = document.createElement('h2');
                header.className = `banlist-header text-xl md:text-3xl font-bold ${pageColors.headerColor} mb-6 text-center`;
                header.innerHTML = `<i class="fas fa-gavel mr-2"></i><span class="banlist-title-text">Banlist Impact</span>`;

                // Find the direct child of parentSection that contains (or is) the container
                let directChild = container;
                while (directChild.parentElement && directChild.parentElement !== parentSection) {
                    directChild = directChild.parentElement;
                }

                if (directChild.parentElement === parentSection) {
                    parentSection.insertBefore(header, directChild);
                } else {
                    // Fallback if structure is unexpected
                    parentSection.insertBefore(header, parentSection.firstChild);
                }
            }
        }

        // Create format toggle buttons HTML
        const formatToggleHtml = `
            <div class="banlist-format-toggle flex justify-center gap-2 mb-6 flex-wrap">
                ${Object.entries(BANLIST_FORMATS).map(([format, info]) => `
                    <button 
                        class="banlist-format-btn px-4 py-2 rounded-lg font-semibold text-sm transition-all duration-200 flex items-center gap-2
                            ${format === currentBanlistFormat ? info.activeClasses : info.inactiveClasses}"
                        data-format="${format}"
                        ${format === currentBanlistFormat ? 'disabled' : ''}
                    >
                        <i class="fas ${info.icon}"></i>
                        ${info.name}
                    </button>
                `).join('')}
            </div>
        `;

        // Show loading state with format toggle
        container.innerHTML = formatToggleHtml + '<div class="banlist-content"><div class="card p-6"><p class="text-center text-gray-400"><i class="fas fa-spinner fa-spin mr-2"></i>Loading banlist data...</p></div></div>';

        // Add click handlers for format buttons
        container.querySelectorAll('.banlist-format-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const newFormat = e.currentTarget.dataset.format;
                if (newFormat !== currentBanlistFormat) {
                    currentBanlistFormat = newFormat;
                    // Update header title
                    const titleSpan = parentSection?.querySelector('.banlist-title-text');
                    if (titleSpan) {
                        titleSpan.textContent = `${BANLIST_FORMATS[newFormat].name} Banlist Impact`;
                    }
                    // Update active popup if open
                    if (activePopup && currentCard) {
                        const badge = activePopup.querySelector('#popup-genesys-points');
                        if (badge) {
                            const pts = getGenesysPoints(currentCard, newFormat);
                            badge.outerHTML = formatGenesysBadge(pts);
                        }
                    }
                    // Re-render with new format
                    await renderBanlistContent(container, cards, options, newFormat, pageColors);
                }
            });
        });

        // Render content for current format
        await renderBanlistContent(container, cards, options, currentBanlistFormat, pageColors);
    }

    /**
     * Render the banlist content for a specific format
     * @private
     */
    async function renderBanlistContent(container, cards, options, format, pageColors) {
        const contentContainer = container.querySelector('.banlist-content');
        if (!contentContainer) return;

        // Update button states
        container.querySelectorAll('.banlist-format-btn').forEach(btn => {
            const btnFormat = btn.dataset.format;
            const info = BANLIST_FORMATS[btnFormat];
            if (btnFormat === format) {
                btn.className = `banlist-format-btn px-4 py-2 rounded-lg font-semibold text-sm transition-all duration-200 flex items-center gap-2 ${info.activeClasses}`;
                btn.disabled = true;
            } else {
                btn.className = `banlist-format-btn px-4 py-2 rounded-lg font-semibold text-sm transition-all duration-200 flex items-center gap-2 ${info.inactiveClasses}`;
                btn.disabled = false;
            }
        });

        // Show loading
        contentContainer.innerHTML = '<div class="card p-6"><p class="text-center text-gray-400"><i class="fas fa-spinner fa-spin mr-2"></i>Loading ' + BANLIST_FORMATS[format].name + ' banlist...</p></div>';

        const archetypeCardNames = new Set(cards.map(card => card.toLowerCase()));
        const legacyRelatedCards = (options.legacyCards || [])
            .filter(card => !archetypeCardNames.has(card.toLowerCase()));
        const relatedCards = [...new Map(
            [...(options.relatedCards || []), ...legacyRelatedCards]
                .map(card => [card.toLowerCase(), card])
        ).values()];

        // Wait a bit for loadCards to populate the cache
        await new Promise(resolve => setTimeout(resolve, 100));
        const autoExtracted = extractRelatedCardsFromCache(cards);

        // Merge manual and auto-extracted cards (avoid duplicates)
        const manualSet = new Set(relatedCards.map(c => c.toLowerCase()));
        const merged = [...relatedCards];

        for (const card of autoExtracted) {
            if (!manualSet.has(card.toLowerCase())) {
                merged.push(card);
            }
        }

        console.log(`[CardLoader] Final related cards: ${relatedCards.length} manual + ${merged.length - relatedCards.length} auto-extracted = ${merged.length} total`);

        // Fetch real banlist data from API for the selected format
        const banlist = await fetchBanlistData(format);

        const getBanlistStatus = (cardName) => lookupBanlistStatus(cardName, format, banlist);

        // Check which cards are banned. One pass per list instead of six filters,
        // each of which previously rescanned the whole banlist for every card.
        const bucket = (names) => {
            const out = { Forbidden: [], Limited: [], 'Semi-Limited': [] };
            names.forEach(name => {
                const status = getBanlistStatus(name);
                if (out[status]) out[status].push(name);
            });
            return out;
        };
        const own = bucket(cards);
        const related = bucket(merged);
        const forbidden = own.Forbidden;
        const limited = own.Limited;
        const semiLimited = own['Semi-Limited'];
        const relatedForbidden = related.Forbidden;
        const relatedLimited = related.Limited;
        const relatedSemiLimited = related['Semi-Limited'];

        const hasRestrictions = forbidden.length > 0 || limited.length > 0 || semiLimited.length > 0;
        const hasRelatedRestrictions = relatedForbidden.length > 0 || relatedLimited.length > 0 || relatedSemiLimited.length > 0;

        // Extract archetype traits for dynamic messaging
        const traits = options.archetypeTraits || {};
        const formatName = BANLIST_FORMATS[format].name;

        // Pages write their traits in every shape (a full sentence, "High (…)",
        // "Tier 1", a bare "low"), so a trait always follows a label and is never
        // spliced into a sentence.
        const traitLine = (label, value) => {
            let text = String(value || '').trim();
            if (!text) return '';
            // "Support reliance: Moderate support reliance, with…" says it twice
            text = text.replace(new RegExp(`^((?:\\w+ )?\\w+) ${label}(?=\\s*(?:$|[(,.]|- ))`, 'i'), '$1');
            text = text.charAt(0).toUpperCase() + text.slice(1);
            if (!/[.!?…]["')]*$/.test(text)) text += '.';
            return `<strong>${label}:</strong> ${text}`;
        };

        let html = '';

        if (!hasRestrictions && !hasRelatedRestrictions) {
            const unrestrictedMsg = `As of the current ${formatName} format, the ${options.archetypeName} archetype is entirely unrestricted, allowing it to operate at full capacity.`;
            const mechanicLine = traitLine('Core mechanic', traits.coreMechanic);

            html = `
                        <div class="card p-8 mb-10 md:mb-16">
                            <div class="flex justify-center mb-6">
                                <div class="inline-flex items-center px-6 py-3 bg-green-600 bg-opacity-10 border-2 border-green-500 rounded-full">
                                    <i class="fas fa-check-circle text-green-400 text-2xl mr-3"></i>
                                    <span class="text-green-700 font-bold text-lg uppercase tracking-wide">Fully Unrestricted</span>
                                </div>
                            </div>
                            
                            <p class="text-center text-lg mb-6 ${pageColors.bodyTextColor} leading-relaxed">
                                ${unrestrictedMsg}
                            </p>
                            ${mechanicLine ? `<p class="text-center text-sm mb-6 ${pageColors.bodyTextColor}">${mechanicLine}</p>` : ''}
                            
                            <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                                <div class="bg-gradient-to-br from-green-900 to-green-800 bg-opacity-30 p-4 rounded-lg border border-green-600 border-opacity-40">
                                    <div class="flex items-center mb-2">
                                        <i class="fas fa-layer-group text-green-400 text-xl mr-2"></i>
                                        <h4 class="text-green-300 font-bold text-sm">Maximum Consistency</h4>
                                    </div>
                                    <p class="text-gray-200 text-xs">Play any card at your preferred ratio without restrictions</p>
                                </div>
                                
                                <div class="bg-gradient-to-br from-blue-900 to-blue-800 bg-opacity-30 p-4 rounded-lg border border-blue-600 border-opacity-40">
                                    <div class="flex items-center mb-2">
                                        <i class="fas fa-bolt text-blue-400 text-xl mr-2"></i>
                                        <h4 class="text-blue-300 font-bold text-sm">Full Strength Plays</h4>
                                    </div>
                                    <p class="text-gray-200 text-xs">Access to all archetype synergies without limitations</p>
                                </div>
                                
                                <div class="bg-gradient-to-br from-purple-900 to-purple-800 bg-opacity-30 p-4 rounded-lg border border-purple-600 border-opacity-40">
                                    <div class="flex items-center mb-2">
                                        <i class="fas fa-chess text-purple-400 text-xl mr-2"></i>
                                        <h4 class="text-purple-300 font-bold text-sm">Strategic Freedom</h4>
                                    </div>
                                    <p class="text-gray-200 text-xs">No banlist constraints holding back your strategy</p>
                                </div>
                            </div>
                            
                            <div class="mt-8 bg-gray-900 bg-opacity-60 rounded border border-gray-700 p-3">
                                <div class="flex items-start">
                                    <i class="fas fa-info-circle text-gray-400 text-xs mr-2 mt-0.5"></i>
                                    <div class="flex-1">
                                        <p class="text-gray-300 font-semibold mb-1" style="font-size: 0.7rem;">Banlist Status Summary</p>
                                        <div class="text-gray-400" style="font-size: 0.65rem; line-height: 1.3;">
                                            <button type="button" class="text-blue-400 hover:text-blue-300 underline cursor-pointer transition-colors" onclick="this.nextElementSibling.classList.toggle('hidden')">
                                                ${cards.length} core cards
                                            </button>
                                            <div class="hidden mt-2 bg-gray-800 bg-opacity-70 p-2 rounded border border-gray-600 max-h-48 overflow-y-auto" style="font-size: 0.65rem;">
                                                <strong class="text-gray-200">Core cards checked:</strong><br>
                                                ${cards.sort().map(c => `• ${esc(c)}`).join('<br>')}
                                            </div>
                                            ${merged.length > 0 ? ` + <button type="button" class="text-blue-400 hover:text-blue-300 underline cursor-pointer transition-colors" onclick="this.nextElementSibling.classList.toggle('hidden')">${merged.length} related cards</button><div class="hidden mt-2 bg-gray-800 bg-opacity-70 p-2 rounded border border-gray-600 max-h-48 overflow-y-auto" style="font-size: 0.65rem;"><strong class="text-gray-200">Related cards checked:</strong><br>${merged.sort().map(c => `• ${esc(c)}`).join('<br>')}</div>` : ''} analyzed • 
                                            <strong class="text-gray-200">0 restrictions</strong> found • 
                                            All cards legal at <strong class="text-gray-200">3 copies</strong>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    `;
        } else if (!hasRestrictions && hasRelatedRestrictions) {
            // Archetype is fine, but related cards are hit
            const relatedImpactMsg = `The ${options.archetypeName} archetype itself is untouched by the ${formatName} banlist, but some cards it works with are restricted.`;
            const relianceLine = traitLine('Support reliance', traits.supportReliance);

            const totalRelatedRestricted = relatedForbidden.length + relatedLimited.length + relatedSemiLimited.length;

            html = `
                        <div class="card p-6 mb-10 md:mb-16">
                            <p class="${pageColors.bodyTextColor} mb-4 text-center">
                                ${relatedImpactMsg}
                            </p>
                            ${relianceLine ? `<p class="${pageColors.bodyTextColor} text-sm mb-4 text-center">${relianceLine}</p>` : ''}
                    `;

            // Show only related cards section
            html += `<div><h3 class="text-lg font-semibold ${pageColors.headerColor} mb-3 text-center"><i class="fas fa-link mr-2"></i>Affected Synergistic Cards</h3><div class="grid grid-cols-1 md:grid-cols-2 gap-4">`;

            if (relatedForbidden.length > 0) {
                html += `
                            <div class="combo-step-card p-4 border-l-4 border-red-500">
                                <h4 class="text-md font-bold text-red-400 mb-2">Forbidden</h4>
                                <ul class="list-disc list-inside space-y-1 text-xs ${pageColors.bodyTextColor}">
                                    ${relatedForbidden.map(c => `<li class="text-red-300">${esc(c)}</li>`).join('')}
                                </ul>
                            </div>
                        `;
            }

            if (relatedLimited.length > 0) {
                html += `
                            <div class="combo-step-card p-4 border-l-4 border-yellow-500">
                                <h4 class="text-md font-bold text-yellow-400 mb-2">Limited</h4>
                                <ul class="list-disc list-inside space-y-1 text-xs ${pageColors.bodyTextColor}">
                                    ${relatedLimited.map(c => `<li class="text-yellow-300">${esc(c)}</li>`).join('')}
                                </ul>
                            </div>
                        `;
            }

            if (relatedSemiLimited.length > 0) {
                html += `
                            <div class="combo-step-card p-4 border-l-4 border-orange-500">
                                <h4 class="text-md font-bold text-orange-400 mb-2">Semi-Limited</h4>
                                <ul class="list-disc list-inside space-y-1 text-xs ${pageColors.bodyTextColor}">
                                    ${relatedSemiLimited.map(c => `<li class="text-orange-300">${esc(c)}</li>`).join('')}
                                </ul>
                            </div>
                        `;
            }

            html += `</div></div>`;

            // Auto-generated meta implications for related cards
            if (options.customMessages?.metaImplications) {
                html += `
                            <div class="mt-4 p-3 bg-yellow-900 bg-opacity-30 rounded border-l-4 border-yellow-500">
                                <p class="text-sm ${pageColors.bodyTextColor}">
                                    <strong>Meta Implications:</strong> ${options.customMessages.metaImplications}
                                </p>
                            </div>
                        `;
            } else if (traits.adaptability) {
                html += `
                            <div class="mt-4 p-3 bg-blue-900 bg-opacity-30 rounded border-l-4 border-blue-500">
                                <p class="text-sm ${pageColors.bodyTextColor}">
                                    <strong>Meta Implications:</strong> Every restriction here falls on support cards, so the ${options.archetypeName} core stays intact. ${traitLine('Adaptability', traits.adaptability)}
                                </p>
                            </div>
                        `;
            }

            // Stats Box
            html += `
                        <div class="mt-8 bg-gray-900 bg-opacity-60 rounded border border-gray-700 p-3">
                            <div class="flex items-start">
                                <i class="fas fa-info-circle text-gray-400 text-xs mr-2 mt-0.5"></i>
                                <div class="flex-1">
                                    <p class="text-gray-300 font-semibold mb-1" style="font-size: 0.7rem;">Banlist Status Summary</p>
                                    <div class="text-gray-400" style="font-size: 0.65rem; line-height: 1.3;">
                                        <button type="button" class="text-blue-400 hover:text-blue-300 underline cursor-pointer transition-colors" onclick="this.nextElementSibling.classList.toggle('hidden')">
                                            ${cards.length} core cards
                                        </button>
                                        <div class="hidden mt-2 bg-gray-800 bg-opacity-70 p-2 rounded border border-gray-600 max-h-48 overflow-y-auto" style="font-size: 0.65rem;">
                                            <strong class="text-gray-200">Core cards checked:</strong><br>
                                            ${cards.sort().map(c => `• ${esc(c)}`).join('<br>')}
                                        </div>
                                        ${merged.length > 0 ? ` + <button type="button" class="text-blue-400 hover:text-blue-300 underline cursor-pointer transition-colors" onclick="this.nextElementSibling.classList.toggle('hidden')">${merged.length} related cards</button><div class="hidden mt-2 bg-gray-800 bg-opacity-70 p-2 rounded border border-gray-600 max-h-48 overflow-y-auto" style="font-size: 0.65rem;"><strong class="text-gray-200">Related cards checked:</strong><br>${merged.sort().map(c => `• ${esc(c)}`).join('<br>')}</div>` : ''} analyzed • 
                                        <strong class="text-gray-200">0 archetype restrictions</strong> • 
                                        <strong class="text-gray-300">${totalRelatedRestricted} synergistic card${totalRelatedRestricted !== 1 ? 's' : ''} restricted</strong>
                                    </div>
                                </div>
                            </div>
                        </div>
                    `;

            html += `</div>`;
        } else {
            // Auto-generated restricted message
            const impactLevel = forbidden.length > 1 ? 'HIGH IMPACT' :
                forbidden.length === 1 ? 'SIGNIFICANT IMPACT' :
                    limited.length > 1 ? 'MODERATE IMPACT' : 'LOW IMPACT';

            const impactColor = forbidden.length > 0 ? 'red' : 'yellow';

            // Enhanced intro with traits - generate natural flowing text
            let autoIntro = '';
            if (options.customMessages?.intro) {
                autoIntro = options.customMessages.intro;
            } else if (forbidden.length > 0) {
                // Build forbidden card list text
                const forbiddenText = forbidden.length === 1
                    ? `<strong class="text-red-300">${esc(forbidden[0])}</strong>`
                    : forbidden.length === 2
                        ? `<strong class="text-red-300">${esc(forbidden[0])}</strong> and <strong class="text-red-300">${esc(forbidden[1])}</strong>`
                        : `<strong class="text-red-300">${esc(forbidden[0])}</strong> and ${forbidden.length - 1} other card${forbidden.length > 2 ? 's' : ''}`;

                autoIntro = `The ${options.archetypeName} archetype faces significant restrictions on the ${formatName} banlist with ${forbiddenText} forbidden.`;

                // Add limited context if present
                if (limited.length > 0) {
                    autoIntro += ` Additionally, ${limited.length} card${limited.length > 1 ? 's are' : ' is'} limited.`;
                }
            } else if (limited.length > 0) {
                const limitedText = limited.length === 1
                    ? `<strong class="text-yellow-300">${esc(limited[0])}</strong>`
                    : limited.length === 2
                        ? `<strong class="text-yellow-300">${esc(limited[0])}</strong> and <strong class="text-yellow-300">${esc(limited[1])}</strong>`
                        : `${limited.length} cards`;

                autoIntro = `The ${options.archetypeName} archetype has been moderately restricted by the ${formatName} banlist, with ${limitedText} limited.`;
            } else if (semiLimited.length > 0) {
                autoIntro = `The ${options.archetypeName} archetype has minor restrictions on the ${formatName} banlist, with ${semiLimited.length} card${semiLimited.length > 1 ? 's' : ''} semi-limited.`;
            }

            html = `
                        <div class="card p-6 mb-10 md:mb-16">
                            <p class="${pageColors.bodyTextColor} mb-4 text-center">
                                <strong class="text-${impactColor}-400 font-bold">${impactLevel}:</strong> ${autoIntro}
                            </p>
                    `;

            // Archetype restrictions
            if (forbidden.length > 0 || limited.length > 0 || semiLimited.length > 0) {
                html += `<div class="mb-4"><h3 class="text-lg font-semibold ${pageColors.headerColor} mb-3"><i class="fas fa-layer-group mr-2"></i>Archetype Cards</h3><div class="grid grid-cols-1 md:grid-cols-2 gap-4">`;

                if (forbidden.length > 0) {
                    html += `
                                <div class="combo-step-card p-4 border-l-4 border-red-500">
                                    <h4 class="text-lg font-bold text-red-400 mb-2 text-left">
                                        <i class="fas fa-ban mr-2"></i>Forbidden
                                    </h4>
                                    <ul class="list-none space-y-1 text-sm ${pageColors.bodyTextColor} text-left">
                                        ${forbidden.map(c => `<li class="text-red-300">• ${esc(c)}</li>`).join('')}
                                    </ul>
                                </div>
                            `;
                }

                if (limited.length > 0) {
                    html += `
                                <div class="combo-step-card p-4 border-l-4 border-yellow-500">
                                    <h4 class="text-lg font-bold text-yellow-400 mb-2 text-left">
                                        <i class="fas fa-exclamation-triangle mr-2"></i>Limited
                                    </h4>
                                    <ul class="list-none space-y-1 text-sm ${pageColors.bodyTextColor} text-left">
                                        ${limited.map(c => `<li class="text-yellow-300">• ${esc(c)}</li>`).join('')}
                                    </ul>
                                </div>
                            `;
                }

                if (semiLimited.length > 0) {
                    html += `
                                <div class="combo-step-card p-4 border-l-4 border-orange-500">
                                    <h4 class="text-lg font-bold text-orange-400 mb-2 text-left">
                                        <i class="fas fa-exclamation-circle mr-2"></i>Semi-Limited
                                    </h4>
                                    <ul class="list-none space-y-1 text-sm ${pageColors.bodyTextColor} text-left">
                                        ${semiLimited.map(c => `<li class="text-orange-300">• ${esc(c)}</li>`).join('')}
                                    </ul>
                                </div>
                            `;
                }

                html += `</div></div>`;
            }

            // Related cards
            if (relatedForbidden.length > 0 || relatedLimited.length > 0 || relatedSemiLimited.length > 0) {
                html += `<div class="mt-4"><h3 class="text-lg font-semibold ${pageColors.headerColor} mb-3"><i class="fas fa-link mr-2"></i>Synergistic Cards</h3><div class="grid grid-cols-1 md:grid-cols-2 gap-4">`;

                if (relatedForbidden.length > 0) {
                    html += `
                                <div class="combo-step-card p-4 border-l-4 border-red-500">
                                    <h4 class="text-md font-bold text-red-400 mb-2 text-left">Forbidden</h4>
                                    <ul class="list-none space-y-1 text-xs ${pageColors.bodyTextColor} text-left">
                                        ${relatedForbidden.map(c => `<li class="text-red-300">• ${esc(c)}</li>`).join('')}
                                    </ul>
                                </div>
                            `;
                }

                if (relatedLimited.length > 0) {
                    html += `
                                <div class="combo-step-card p-4 border-l-4 border-yellow-500">
                                    <h4 class="text-md font-bold text-yellow-400 mb-2 text-left">Limited</h4>
                                    <ul class="list-none space-y-1 text-xs ${pageColors.bodyTextColor} text-left">
                                        ${relatedLimited.map(c => `<li class="text-yellow-300">• ${esc(c)}</li>`).join('')}
                                    </ul>
                                </div>
                            `;
                }

                if (relatedSemiLimited.length > 0) {
                    html += `
                                <div class="combo-step-card p-4 border-l-4 border-orange-500">
                                    <h4 class="text-md font-bold text-orange-400 mb-2 text-left">Semi-Limited</h4>
                                    <ul class="list-none space-y-1 text-xs ${pageColors.bodyTextColor} text-left">
                                        ${relatedSemiLimited.map(c => `<li class="text-orange-300">• ${esc(c)}</li>`).join('')}
                                    </ul>
                                </div>
                            `;
                }

                html += `</div></div>`;
            }

            // Auto-generated meta implications with traits
            if (options.customMessages?.metaImplications) {
                html += `
                            <div class="mt-4 p-3 bg-yellow-900 bg-opacity-30 rounded border-l-4 border-yellow-500">
                                <p class="text-sm ${pageColors.bodyTextColor}">
                                    <strong>Meta Implications:</strong> ${options.customMessages.metaImplications}
                                </p>
                            </div>
                        `;
            } else if (traits.resilience && forbidden.length === 0) {
                // Limited cards only - can highlight resilience
                html += `
                            <div class="mt-4 p-3 bg-blue-900 bg-opacity-30 rounded border-l-4 border-blue-500">
                                <p class="text-sm ${pageColors.bodyTextColor}">
                                    <strong>Meta Implications:</strong> No ${options.archetypeName} card is Forbidden, so the deck keeps all of its cards, with fewer copies of some. ${traitLine('Resilience', traits.resilience)}
                                </p>
                            </div>
                        `;
            } else if (traits.alternativeStrategy && forbidden.length > 0) {
                // Forbidden cards - can suggest alternatives
                html += `
                            <div class="mt-4 p-3 bg-yellow-900 bg-opacity-30 rounded border-l-4 border-yellow-500">
                                <p class="text-sm ${pageColors.bodyTextColor}">
                                    <strong>Meta Implications:</strong> ${options.archetypeName} has to be built without its Forbidden cards. ${traitLine(/\s/.test(traits.alternativeStrategy.trim()) ? 'How to adapt' : 'Room to adapt', traits.alternativeStrategy)}
                                </p>
                            </div>
                        `;
            } else if (forbidden.length > 0) {
                const cardList = forbidden.map(esc).join(', ');
                html += `
                            <div class="mt-4 p-3 bg-yellow-900 bg-opacity-30 rounded border-l-4 border-yellow-500">
                                <p class="text-sm ${pageColors.bodyTextColor}">
                                    <strong>Meta Implications:</strong> The loss of ${cardList} significantly impacts the archetype's power level and consistency. Players will need to adapt their strategies accordingly.
                                </p>
                            </div>
                        `;
            }

            // Stats Box
            const totalArchetypeRestricted = forbidden.length + limited.length + semiLimited.length;
            const totalRelatedRestricted = relatedForbidden.length + relatedLimited.length + relatedSemiLimited.length;
            const totalRestricted = totalArchetypeRestricted + totalRelatedRestricted;

            html += `
                        <div class="mt-8 bg-gray-900 bg-opacity-60 rounded border border-gray-700 p-3">
                            <div class="flex items-start">
                                <i class="fas fa-info-circle text-gray-400 text-xs mr-2 mt-0.5"></i>
                                <div class="flex-1">
                                    <p class="text-gray-300 font-semibold mb-1" style="font-size: 0.7rem;">Banlist Status Summary</p>
                                    <div class="text-gray-400" style="font-size: 0.65rem; line-height: 1.3;">
                                        <button type="button" class="text-blue-400 hover:text-blue-300 underline cursor-pointer transition-colors" onclick="this.nextElementSibling.classList.toggle('hidden')">
                                            ${cards.length} core cards
                                        </button>
                                        <div class="hidden mt-2 bg-gray-800 bg-opacity-70 p-2 rounded border border-gray-600 max-h-48 overflow-y-auto" style="font-size: 0.65rem;">
                                            <strong class="text-gray-200">Core cards checked:</strong><br>
                                            ${cards.sort().map(c => `• ${esc(c)}`).join('<br>')}
                                        </div>
                                        ${merged.length > 0 ? ` + <button type="button" class="text-blue-400 hover:text-blue-300 underline cursor-pointer transition-colors" onclick="this.nextElementSibling.classList.toggle('hidden')">${merged.length} related cards</button><div class="hidden mt-2 bg-gray-800 bg-opacity-70 p-2 rounded border border-gray-600 max-h-48 overflow-y-auto" style="font-size: 0.65rem;"><strong class="text-gray-200">Related cards checked:</strong><br>${merged.sort().map(c => `• ${esc(c)}`).join('<br>')}</div>` : ''} analyzed • 
                                        <strong class="text-gray-200">${totalRestricted} total restriction${totalRestricted !== 1 ? 's' : ''} found</strong>
                                        ${totalArchetypeRestricted > 0 ? ` • <strong class="text-gray-300">${totalArchetypeRestricted} archetype card${totalArchetypeRestricted !== 1 ? 's' : ''}</strong>` : ''}
                                        ${totalRelatedRestricted > 0 ? ` • <strong class="text-gray-300">${totalRelatedRestricted} synergistic card${totalRelatedRestricted !== 1 ? 's' : ''}</strong>` : ''}
                                    </div>
                                </div>
                            </div>
                        </div>
                    `;

            html += `</div>`;
        }

        contentContainer.innerHTML = html;
    }

    // Archetype pages can ask for the same archetype more than once; share the
    // Supabase request rather than fetching the card list again.
    const archetypeCardsPromises = {};

    // YGOProDeck's ?archetype= filter answers 400 for names it doesn't file cards
    // under; other card-loading and deck-resource features still need this index.
    const API_ARCHETYPES_KEY = 'cl-api-archetypes:v1';
    let apiArchetypeNamesPromise = null;

    function fetchApiArchetypeNames() {
        if (!apiArchetypeNamesPromise) {
            apiArchetypeNamesPromise = (async () => {
                try {
                    const { t, names } = JSON.parse(localStorage.getItem(API_ARCHETYPES_KEY)) || {};
                    if (names && Date.now() - t < STORED_CARD_TTL) return new Set(names);
                } catch (error) { /* storage unavailable */ }
                try {
                    const response = await fetch(CONFIG.API_URL.replace('cardinfo.php', 'archetypes.php'));
                    if (!response.ok) throw new Error(`Archetype list API returned status ${response.status}`);
                    const names = (await response.json()).map(entry => entry.archetype_name.toLowerCase());
                    try {
                        localStorage.setItem(API_ARCHETYPES_KEY, JSON.stringify({ t: Date.now(), names }));
                    } catch (error) { /* storage unavailable */ }
                    return new Set(names);
                } catch (error) {
                    console.warn('[CardLoader] Could not load the YGOProDeck archetype list:', error);
                    apiArchetypeNamesPromise = null;   // try again on the next call
                    return null;
                }
            })();
        }
        return apiArchetypeNamesPromise;
    }

    // Whether YGOProDeck files cards under this archetype name (its filter ignores case);
    // null when its list couldn't be loaded.
    async function isApiArchetype(archetypeName) {
        const names = await fetchApiArchetypeNames();
        return names ? names.has(String(archetypeName).toLowerCase()) : null;
    }

    /**
     * Fetch all cards from an archetype in the site's Supabase database
     * @param {string} archetypeName - The archetype name (e.g., "Blue-Eyes", "Dark Magician")
     * @returns {Promise<Array<string>>} Array of card names in the archetype
     */
    function fetchArchetypeCards(archetypeName) {
        const key = String(archetypeName).toLowerCase();
        if (!archetypeCardsPromises[key]) {
            archetypeCardsPromises[key] = fetchArchetypeCardsUncached(archetypeName).then(result => {
                // Don't pin a transient failure for the rest of the page's life.
                if (result === null) delete archetypeCardsPromises[key];
                return result || [];
            });
        }
        return archetypeCardsPromises[key].then(names => names.slice());
    }

    async function fetchArchetypeCardsUncached(archetypeName) {
        try {
            return await fetchArchetypeCardNamesFromSupabase(archetypeName);
        } catch (error) {
            console.error(`[CardLoader] Failed to fetch archetype cards for ${archetypeName}:`, error);
            return null;
        }
    }

    // Card names from the site's database; null when it couldn't be asked.
    async function fetchArchetypeCardNamesFromSupabase(archetypeName) {
        const rows = await fetchArchetypeCardsFromSupabase(archetypeName);
        if (!rows) return null;

        // Deduplicate cards that share the same passcode (e.g. pre-release translations vs official TCG names)
        const byPasscode = new Map();
        const tcgRowCodes = new Set();
        const withoutPasscode = [];

        for (const row of rows) {
            if (!row.cardname) continue;
            const code = row.passcode ? String(row.passcode) : null;
            if (!code) {
                withoutPasscode.push(row.cardname);
                continue;
            }
            const isTcgRow = /tcg/i.test(row.format || '');
            if (!byPasscode.has(code)) {
                byPasscode.set(code, row.cardname);
            } else {
                const existing = byPasscode.get(code);
                // Prefer the official TCG row ("Zenet-Nakhte Sphinx" over "Zenetnakht Sphinx"), then the
                // name containing angle brackets '<'
                if ((isTcgRow && !tcgRowCodes.has(code)) || (!existing.includes('<') && row.cardname.includes('<'))) {
                    byPasscode.set(code, row.cardname);
                }
            }
            if (isTcgRow) tcgRowCodes.add(code);
        }

        // A card with only an OCG row may already have a TCG name the table doesn't hold yet
        // (tcg-card-names.json): list it under that name, as the page's own text does
        const ocgOnly = [...byPasscode.keys()].filter(code => !tcgRowCodes.has(code));
        if (ocgOnly.length) {
            const entries = await loadTcgNames();
            ocgOnly.forEach(code => {
                const entry = entries.find(e => String(e.passcode) === code);
                if (entry) byPasscode.set(code, entry.name);
            });
        }

        const cardNames = [...new Set([...byPasscode.values(), ...withoutPasscode])];
        console.log(`[CardLoader] Found ${cardNames.length} cards for ${archetypeName} in the site database`);
        return cardNames;
    }

    /**
     * Extract cards from the cache that are not part of the archetype
     * Useful for auto-populating relatedCards from loadCards() calls
     * @param {Array<string>} archetypeCards - Array of archetype card names
     * @returns {Array<string>} Array of card names that are loaded but not in archetype
     */
    function extractRelatedCardsFromCache(archetypeCards) {
        const loadedCards = Object.keys(cardDataCache);
        const archetypeSet = new Set(archetypeCards.map(c => c.toLowerCase()));

        // Filter out cards that are in the archetype
        const relatedCards = loadedCards.filter(cardName => {
            return !archetypeSet.has(cardName.toLowerCase());
        });

        console.log(`[CardLoader] Found ${relatedCards.length} related cards from cache:`, relatedCards);
        return relatedCards;
    }

    /**
     * Render banlist section using archetype name to auto-fetch cards
     * @param {string} containerId - ID of container element
     * @param {string} archetypeName - Name of the archetype to fetch cards for
     * @param {Object} options - Configuration options
     */
    async function renderBanlistSectionByArchetype(containerId, archetypeName, options = {}) {
        // Fire-and-forget, as early as possible — on most archetype pages this is
        // the first CardLoader call awaited in the page's own init script, and it
        // was blocking initAmbientBackdrop (invoked later, inside
        // renderDeckResourcesCompact) from even starting until this whole banlist
        // fetch resolved. Idempotent per archetype, so this is a no-op wherever
        // renderDeckResourcesCompact/renderArchetypeCardsBrowser end up firing it too.
        initAmbientBackdrop(archetypeName);

        const container = document.getElementById(containerId);

        if (!container) {
            console.error(`[CardLoader] Container with ID "${containerId}" not found`);
            return;
        }

        // Show loading state
        container.innerHTML = '<div class="card p-6"><p class="text-center text-gray-400"><i class="fas fa-spinner fa-spin mr-2"></i>Loading archetype and banlist data...</p></div>';

        // Fetch all cards in the archetype
        const archetypeCards = await fetchArchetypeCards(archetypeName);

        // Auto-extract related cards from cache and merge with manual ones
        let relatedCards = options.relatedCards || [];

        // Wait a bit for loadCards to populate the cache
        await new Promise(resolve => setTimeout(resolve, 100));

        if (archetypeCards.length === 0) {
            // Archetype not found - check if we have any related cards to analyze
            const autoExtracted = extractRelatedCardsFromCache([]);

            // Merge manual and auto-extracted cards (avoid duplicates)
            const manualSet = new Set(relatedCards.map(c => c.toLowerCase()));
            const merged = [...relatedCards];

            for (const card of autoExtracted) {
                if (!manualSet.has(card.toLowerCase())) {
                    merged.push(card);
                }
            }

            if (merged.length === 0) {
                container.innerHTML = '<div class="card p-6"><p class="text-center text-yellow-400"><i class="fas fa-exclamation-triangle mr-2"></i>Could not load archetype cards and no related cards found. Please check the archetype name.</p></div>';
                return;
            }

            // Use only related cards for analysis
            console.log(`[CardLoader] Archetype "${archetypeName}" not found. Analyzing ${merged.length} related cards only.`);
            const finalOptions = {
                ...options,
                relatedCards: [],
                archetypeName: archetypeName
            };

            await renderBanlistSection(containerId, merged, finalOptions);
            return;
        }

        const autoExtracted = extractRelatedCardsFromCache(archetypeCards);

        // Merge manual and auto-extracted cards (avoid duplicates)
        const manualSet = new Set(relatedCards.map(c => c.toLowerCase()));
        const merged = [...relatedCards];

        for (const card of autoExtracted) {
            if (!manualSet.has(card.toLowerCase())) {
                merged.push(card);
            }
        }

        console.log(`[CardLoader] Final related cards: ${relatedCards.length} manual + ${merged.length - relatedCards.length} auto-extracted = ${merged.length} total`);

        // Use the regular renderBanlistSection with fetched cards
        const finalOptions = {
            ...options,
            relatedCards: merged,
            archetypeName: archetypeName
        };

        await renderBanlistSection(containerId, archetypeCards, finalOptions);
    }

    /**
     * Get cached card data
     */
    function getCachedCard(cardName) {
        return cardDataCache[cardName] || null;
    }

    /**
     * Render a section with links to YGOProDeck deck searches
     * @param {string} containerId - ID of container element
     * @param {string} archetypeName - Display name of the archetype (e.g., "Gouki", "Blue-Eyes")
     * @param {Object} options - Configuration options
     * @param {string} [options.archetypeSlug] - The URL slug (e.g., "gouki"). If not provided, generated from archetypeName.
     * @param {string} [options.customHeader] - Optional custom header text.
     */
    async function renderDeckSearchSection(containerId, archetypeName, options = {}) {
        console.log(`[CardLoader] renderDeckSearchSection called for: ${archetypeName}`);
        const container = document.getElementById(containerId);

        if (!container) {
            console.error(`[CardLoader] Deck Search container with ID "${containerId}" not found`);
            return;
        }

        // Deck searches go by YGOProDeck's archetype tag, so only its own archetype names get one
        const archetypeExists = await isApiArchetype(archetypeName) !== false;

        // --- Begin Helper (Copied from renderBanlistSection for consistency) ---
        // Detect page color scheme from existing headers or accent classes
        const detectPageColors = () => {
            const headers = document.querySelectorAll('h2, h3');
            let headerColor = 'text-white'; // default
            for (const header of headers) {
                const classes = Array.from(header.classList);
                const textColorClass = classes.find(c => c.startsWith('text-') && !c.includes('gray'));
                if (textColorClass) {
                    headerColor = textColorClass;
                    break;
                }
            }

            // Look for body/paragraph text color
            const paragraphs = document.querySelectorAll('p, li, .card p');
            let bodyTextColor = 'text-blue-200'; // default to match banlist

            for (const p of paragraphs) {
                const classes = Array.from(p.classList);
                const textColorClass = classes.find(c => c.startsWith('text-') && !c.includes('gray'));
                if (textColorClass) {
                    bodyTextColor = textColorClass;
                    break;
                }
            }

            return { headerColor, bodyTextColor };
        };
        const pageColors = detectPageColors();
        // --- End Helper ---

        // Handle parent section and header
        const parentSection = container.closest('section');
        if (parentSection) {
            // Add spacing classes to the section if not present
            if (!parentSection.classList.contains('mt-10')) {
                parentSection.classList.add('mt-10', 'md:mt-16', 'mb-10', 'md:mb-16');
            }

            // Inject the header if it doesn't exist
            if (!parentSection.querySelector('h2')) {
                const header = document.createElement('h2');
                header.className = `text-xl md:text-3xl font-bold ${pageColors.headerColor} mb-6 text-center`;
                // Use custom header or generate one
                header.innerHTML = options.customHeader || `<i class="fas fa-search-plus mr-2"></i>Find ${archetypeName} Decks`;
                if (parentSection === container) {
                    container.insertBefore(header, container.firstChild);
                } else {
                    parentSection.insertBefore(header, container);
                }
            }
        }

        // Fetch Discord links
        const discordLinks = await fetchDiscordLinks();
        const discordUrl = discordLinks[archetypeName.toLowerCase()] || null;
        console.log(`[CardLoader] Discord link for ${archetypeName}:`, discordUrl);

        let competitiveUrl, casualUrl;

        if (archetypeExists) {
            // Use the archetype name with spaces encoded for URL
            const encodedArchetypeName = encodeURIComponent(archetypeName);
            console.log(`[CardLoader] Archetype found. Using encoded archetype name for URLs: ${encodedArchetypeName}`);

            // Define YGOProDeck URLs based on your examples
            competitiveUrl = `https://ygoprodeck.com/deck-search/?tournament=tier-2&_sft_post_tag=${encodedArchetypeName}&offset=0`;
            casualUrl = `https://ygoprodeck.com/deck-search/?_sft_post_tag=${encodedArchetypeName}&offset=0`;
        } else {
            // Fallback to card-based search using a loaded card name from cache
            const loadedCardNames = Object.keys(cardDataCache);
            let encodedCardName;

            if (loadedCardNames.length > 0) {
                // Use the first loaded card name for the search
                const firstCardName = loadedCardNames[0];
                encodedCardName = encodeURIComponent(firstCardName);
                console.log(`[CardLoader] Archetype not found. Using loaded card name for fallback search: ${firstCardName}`);
            } else {
                // Last resort: use archetype name (though this shouldn't happen if cards were loaded)
                encodedCardName = encodeURIComponent(archetypeName);
                console.log(`[CardLoader] Archetype not found and no cards in cache. Using archetype name for fallback search: ${archetypeName}`);
            }

            competitiveUrl = `https://ygoprodeck.com/deck-search/?tournament=tier-2&cardcode=${encodedCardName}%7C&offset=0`;
            casualUrl = `https://ygoprodeck.com/deck-search/?cardcode=${encodedCardName}%7C&offset=0`;
        }

        // Generate the HTML for the buttons
        const html = `
            <div class="card p-6">
                <p class="text-center mb-6 ${pageColors.bodyTextColor}">
                    <i class="fas fa-search-plus mr-2 text-accent"></i>
                    Explore deck lists from the YGOProDeck community featuring ${archetypeName}. Find inspiration for your next build!
                </p>
                <div class="grid grid-cols-1 md:grid-cols-${discordUrl ? '3' : '2'} gap-6">
                    
                    <a href="${competitiveUrl}" target="_blank" rel="noopener noreferrer" 
                       class="block p-6 rounded-lg shadow-lg text-center font-bold text-white transition-transform transform hover:scale-105 
                              bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700">
                        <h3 class="text-lg">
                            <i class="fas fa-trophy mr-2"></i>
                            View Competitive Decks
                        </h3>
                        <span class="block text-xs font-normal text-blue-100 mt-1">
                            Tournament & Tiered Lists
                        </span>
                    </a>
                    
                    <a href="${casualUrl}" target="_blank" rel="noopener noreferrer" 
                       class="block p-6 rounded-lg shadow-lg text-center font-bold text-white transition-transform transform hover:scale-105 
                              bg-gradient-to-r from-gray-600 to-gray-700 hover:from-gray-700 hover:to-gray-800">
                        <h3 class="text-lg">
                            <i class="fas fa-users mr-2"></i>
                            View All Decks
                        </h3>
                        <span class="block text-xs font-normal text-gray-200 mt-1">
                            All User-Submitted Decks
                        </span>
                    </a>
                    
                    ${discordUrl ? `
                    <a href="${discordUrl}" target="_blank" rel="noopener noreferrer" 
                       class="block p-6 rounded-lg shadow-lg text-center font-bold text-white transition-transform transform hover:scale-105 
                              bg-gradient-to-r from-purple-500 to-purple-600 hover:from-purple-600 hover:to-purple-700">
                        <h3 class="text-lg">
                            <i class="fab fa-discord mr-2"></i>
                            Join ${archetypeName} Discord
                        </h3>
                        <span class="block text-xs font-normal text-purple-100 mt-1">
                            Archetype Community Server
                        </span>
                    </a>
                    ` : ''}

                </div>
            </div>
        `;

        container.innerHTML = html;
    }

    /**
     * Render compact deck resource buttons (for placement under header)
     * Creates sleek, inline pill-style buttons for YGOProDeck and Discord links
     * @param {string} containerId - ID of container element
     * @param {string} archetypeName - Name of the archetype
     * @param {Object} options - Configuration options
     * @param {boolean} [options.showAllDecks=true] - Whether to show the "All Decks" button
     */
    async function renderDeckResourcesCompact(containerId, archetypeName, options = {}) {
        console.log(`[CardLoader] renderDeckResourcesCompact called for: ${archetypeName}`);

        // Fire-and-forget: nearly every archetype page calls this with its archetype
        // name, so it's the most universal hook to auto-apply the ambient backdrop
        // site-wide without needing per-page markup or script changes.
        initAmbientBackdrop(archetypeName);
        // Same reason: the "Recent Tournament Tops" section (assets/js/tournament-tops.js).
        mountTournamentTops(archetypeName);

        const container = document.getElementById(containerId);

        if (!container) {
            console.error(`[CardLoader] Deck Resources container with ID "${containerId}" not found`);
            return;
        }

        const showAllDecks = options.showAllDecks !== false;

        // Render straight away assuming the archetype exists (the common case), so
        // the bar doesn't sit empty while the YGOProDeck archetype lookup and the
        // Discord links load. Those resolve in the background and re-render the
        // buttons only if they change something. Pages await this call before
        // rendering the rest of the bar, so it must not wait on the network.
        // Skipped on a repeat call for the same archetype so the bar doesn't flicker.
        if (container._deckResourcesArchetype !== archetypeName) {
            container._deckResourcesArchetype = archetypeName;
            container._deckResourcesHtml = buildDeckResourcesCompactHtml(archetypeName, true, null, showAllDecks);
            container.innerHTML = container._deckResourcesHtml;
        }

        // Deck searches go by YGOProDeck's archetype tag, so only its own archetype names get one.
        Promise.all([isApiArchetype(archetypeName), fetchDiscordLinks(), fetchDeckListIndex()])
            .then(([isKnown, discordLinks, deckLists]) => {
                if (container._deckResourcesArchetype !== archetypeName) return;
                const discordUrl = discordLinks[archetypeName.toLowerCase()] || null;
                const hasDeckList = Object.prototype.hasOwnProperty.call(deckLists, archetypeName);
                const html = buildDeckResourcesCompactHtml(archetypeName, isKnown !== false, discordUrl, showAllDecks, hasDeckList);
                if (html !== container._deckResourcesHtml) {
                    // Don't snap the Decks menu shut if the reader opened it before this finished.
                    const wasOpen = !!container.querySelector('.decks-menu:not([hidden])');
                    const hadFocus = container.contains(document.activeElement);
                    container.innerHTML = html;
                    container._deckResourcesHtml = html;
                    if (wasOpen) setDecksMenu(container.querySelector('.decks-menu-wrap'), true);
                    if (hadFocus) container.querySelector('.decks-menu-btn')?.focus();
                }
                // A link ending in #test-deck (or the old #decklist) opens the list straight away.
                if (hasDeckList && !deckListHashHandled && /^#(test-deck|decklist)$/.test(location.hash)) {
                    deckListHashHandled = true;
                    openDeckList(archetypeName, container.querySelector('.decks-menu-btn'));
                }
                if (hasDeckList) {
                    addCountersLink(archetypeName);
                    if (!countersHashHandled && location.hash === '#counters') {
                        countersHashHandled = true;
                        openCounters(archetypeName, container.querySelector('[data-counters-open]'));
                    }
                }
            })
            .catch(error => console.error('[CardLoader] Failed to finish deck resources:', error));
    }

    function buildDeckResourcesCompactHtml(archetypeName, archetypeExists, discordUrl, showAllDecks, hasDeckList) {
        let competitiveUrl, casualUrl;

        if (archetypeExists) {
            const encodedArchetypeName = encodeURIComponent(archetypeName);
            competitiveUrl = `https://ygoprodeck.com/deck-search/?tournament=tier-2&_sft_post_tag=${encodedArchetypeName}&offset=0`;
            casualUrl = `https://ygoprodeck.com/deck-search/?_sft_post_tag=${encodedArchetypeName}&offset=0`;
        } else {
            const loadedCardNames = Object.keys(cardDataCache);
            let encodedCardName;

            if (loadedCardNames.length > 0) {
                encodedCardName = encodeURIComponent(loadedCardNames[0]);
            } else {
                encodedCardName = encodeURIComponent(archetypeName);
            }

            competitiveUrl = `https://ygoprodeck.com/deck-search/?tournament=tier-2&cardcode=${encodedCardName}%7C&offset=0`;
            casualUrl = `https://ygoprodeck.com/deck-search/?cardcode=${encodedCardName}%7C&offset=0`;
        }

        const name = escapeAttr(archetypeName);
        const external = '<i class="fas fa-external-link-alt decks-menu-ext" aria-hidden="true"></i>';

        // Generate sidebar button HTML. The deck lists share one "Decks" menu so the
        // bar stays on one row; its styles are in synergy-tags.css.
        const html = `
            <!-- Decks menu: the test deck (assets/js/decklist.js) and YGOProDeck's lists -->
            <div class="decks-menu-wrap relative inline-block w-full lg:w-auto">
                <button type="button" class="decks-menu-btn group flex items-center justify-center lg:justify-start gap-3 w-full lg:px-4 lg:py-2 lg:rounded-full hover:bg-slate-800 transition-colors"
                        aria-expanded="false" aria-controls="decks-menu" title="Deck lists for ${name}">
                    <div class="relative flex items-center justify-center w-10 h-10 lg:w-12 lg:h-12 rounded-full bg-[#1e293b] text-blue-400 group-hover:bg-blue-500 group-hover:text-white transition-all duration-300 shadow-md border border-indigo-500/30 lg:border-none">
                        <i class="fas fa-clone text-lg lg:text-xl"></i>
                    </div>
                    <span class="hidden lg:inline-block font-semibold text-gray-300 group-hover:text-white transition-colors text-left">Decks<i class="fas fa-chevron-down decks-menu-caret" aria-hidden="true"></i></span>
                </button>
                <div class="decks-menu" id="decks-menu" hidden>
                    <p class="decks-menu-title">${name} decks</p>
                    ${hasDeckList ? `
                    <a href="#test-deck" class="decks-menu-item decks-menu-item--test" data-decklist-open="${name}">
                        <i class="fas fa-flask" aria-hidden="true"></i>
                        <span><strong>Test deck</strong><small>Pure build · draw hands · .ydk</small></span>
                    </a>
                    <div class="decks-menu-sep"></div>` : ''}
                    <a href="${competitiveUrl}" target="_blank" rel="noopener noreferrer" class="decks-menu-item">
                        <i class="fas fa-trophy" aria-hidden="true"></i>
                        <span><strong>Meta decks</strong><small>Tournament lists on YGOProDeck</small></span>${external}
                    </a>
                    ${showAllDecks ? `
                    <a href="${casualUrl}" target="_blank" rel="noopener noreferrer" class="decks-menu-item">
                        <i class="fas fa-users" aria-hidden="true"></i>
                        <span><strong>All decks</strong><small>Every list on YGOProDeck</small></span>${external}
                    </a>` : ''}
                </div>
            </div>

            ${hasDeckList ? `
            <!-- Counters: Side Deck cards against this archetype (assets/js/side-counters.js) -->
            <a href="#counters" data-counters-open="${name}" aria-haspopup="dialog" aria-label="Counters"
               class="counters-btn group flex items-center justify-center lg:justify-start gap-3 w-full lg:px-4 lg:py-2 lg:rounded-full hover:bg-slate-800 transition-colors"
               title="What to side against ${name}">
                <div class="relative flex items-center justify-center w-10 h-10 lg:w-12 lg:h-12 rounded-full bg-[#1e293b] text-rose-400 group-hover:text-white transition-all duration-300 shadow-md border border-indigo-500/30 lg:border-none">
                    <i class="fas fa-shield-alt text-lg lg:text-xl" aria-hidden="true"></i>
                </div>
                <span class="hidden lg:inline-block font-semibold text-gray-300 group-hover:text-white transition-colors text-left">Counters</span>
            </a>
            ` : ''}

            ${discordUrl ? `
            <!-- Discord Button -->
            <a href="${discordUrl}" target="_blank" rel="noopener noreferrer" 
               class="group flex items-center justify-center lg:justify-start gap-3 w-full lg:px-4 lg:py-2 lg:rounded-full hover:bg-slate-800 transition-colors"
               title="Join the ${archetypeName} Discord community">
                <div class="relative flex items-center justify-center w-10 h-10 lg:w-12 lg:h-12 rounded-full bg-[#1e293b] text-indigo-400 group-hover:bg-indigo-500 group-hover:text-white transition-all duration-300 shadow-md border border-indigo-500/30 lg:border-none">
                    <i class="fab fa-discord text-lg lg:text-xl"></i>
                </div>
                <span class="hidden lg:inline-block font-semibold text-gray-300 group-hover:text-white transition-colors text-left">Discord</span>
            </a>
            ` : ''}
        `;

        return html;
    }

    function escapeAttr(value) {
        return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    }

    // ---- Decks menu ----

    function setDecksMenu(wrap, open, focusButton) {
        if (!wrap) return;
        const menu = wrap.querySelector('.decks-menu');
        const button = wrap.querySelector('.decks-menu-btn');
        menu.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
        if (!open && focusButton) button.focus();
    }

    // Capture phase: the Synergies button stops its click from bubbling, and
    // opening it should still close this menu.
    document.addEventListener('click', event => {
        const target = event.target;
        if (!(target instanceof Element) || !target.isConnected) return;
        const button = target.closest('.decks-menu-btn');
        if (button) {
            const wrap = button.closest('.decks-menu-wrap');
            setDecksMenu(wrap, wrap.querySelector('.decks-menu').hidden);
            return;
        }
        document.querySelectorAll('.decks-menu:not([hidden])').forEach(menu => {
            const wrap = menu.closest('.decks-menu-wrap');
            if (!wrap.contains(target) || target.closest('.decks-menu-item')) setDecksMenu(wrap, false);
        });
    }, true);

    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const menu = document.querySelector('.decks-menu:not([hidden])');
        if (menu) setDecksMenu(menu.closest('.decks-menu-wrap'), false, true);
    });

    // ========================================
    // TEST DECK (assets/js/decklist.js)
    // ========================================
    // Archetypes listed in decklists/index.json get a "Test deck" entry in the
    // Decks menu. The index is a few bytes; decklist.js itself loads on the first
    // click and opens the list in a dialog.

    let deckListIndexPromise = null;
    let deckListModulePromise = null;
    let deckListHashHandled = false;

    function fetchDeckListIndex() {
        if (!deckListIndexPromise) {
            deckListIndexPromise = fetch(DECKLIST_INDEX_URL)
                .then(response => (response.ok ? response.json() : {}))
                .catch(() => ({}));
        }
        return deckListIndexPromise;
    }

    function loadDeckListModule() {
        if (window.DeckList && window.DeckList.open) return Promise.resolve(window.DeckList);
        if (!deckListModulePromise) {
            deckListModulePromise = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = DECKLIST_SCRIPT_URL;
                script.onload = () => resolve(window.DeckList);
                script.onerror = () => {
                    deckListModulePromise = null;
                    reject(new Error('decklist.js failed to load'));
                };
                document.head.appendChild(script);
            });
        }
        return deckListModulePromise;
    }

    // Focus goes back to `opener` when the dialog closes.
    function openDeckList(archetypeName, opener) {
        loadDeckListModule()
            .then(deckList => deckList.open(archetypeName, opener))
            .catch(error => console.error('[CardLoader] Test deck unavailable:', error));
    }

    document.addEventListener('click', event => {
        const trigger = event.target.closest && event.target.closest('[data-decklist-open]');
        if (!trigger) return;
        event.preventDefault();
        const wrap = trigger.closest('.decks-menu-wrap');
        openDeckList(trigger.dataset.decklistOpen, wrap ? wrap.querySelector('.decks-menu-btn') : trigger);
    });

    // ========================================
    // RECENT TOURNAMENT TOPS (assets/js/tournament-tops.js)
    // ========================================
    // The section goes in before the banlist section. Its script loads once, in the background; for an
    // archetype without a record on YGOProDeck it adds nothing (assets/data/tournament-tops/index.json).

    let topsModulePromise = null;

    function mountTournamentTops(archetypeName) {
        if (!archetypeName) return;
        if (!topsModulePromise) {
            topsModulePromise = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = TOPS_SCRIPT_URL;
                script.async = true;
                script.onload = () => resolve(window.TournamentTops);
                script.onerror = () => {
                    topsModulePromise = null;
                    reject(new Error('tournament-tops.js failed to load'));
                };
                document.head.appendChild(script);
            });
        }
        topsModulePromise
            .then(tops => tops && tops.mount(archetypeName))
            .catch(error => console.warn('[CardLoader] Tournament tops unavailable:', error));
    }

    // ========================================
    // COUNTERS (assets/js/side-counters.js)
    // ========================================
    // Archetypes with a test deck get a "Counters" button in the bar and a link under the page's
    // Weaknesses. Both open the pop-up; its script loads on the first click.

    let countersModulePromise = null;
    let countersHashHandled = false;

    function openCounters(archetypeName, opener) {
        if (!countersModulePromise) {
            countersModulePromise = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = COUNTERS_SCRIPT_URL;
                script.onload = () => resolve(window.SideCounters);
                script.onerror = () => {
                    countersModulePromise = null;
                    reject(new Error('side-counters.js failed to load'));
                };
                document.head.appendChild(script);
            });
        }
        countersModulePromise
            .then(counters => counters.open(archetypeName, opener))
            .catch(error => console.error('[CardLoader] Counters unavailable:', error));
    }

    document.addEventListener('click', event => {
        const trigger = event.target.closest && event.target.closest('[data-counters-open]');
        if (!trigger) return;
        event.preventDefault();
        openCounters(trigger.dataset.countersOpen, trigger);
    });

    // page-sections.js keys readers' saved edits by what it finds in each card when the page starts, so
    // nothing may be added inside one before it has looked. It says when it has.
    function whenPageSectionsReady(callback) {
        const run = () => {
            if (window.pageSectionsReady || !document.querySelector('script[src*="page-sections.js"]')) callback();
            else document.addEventListener('pagesections:ready', callback, { once: true });
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });
        else run();
    }

    // "See what to side against Blue-Eyes", at the end of the page's Weaknesses
    function addCountersLink(archetypeName) {
        whenPageSectionsReady(() => {
            if (document.querySelector('.counters-link')) return;
            const headings = [...document.querySelectorAll('h2, h3, h4')].filter(h => {
                const text = h.textContent.trim();
                return /weakness|vulnerabilit/i.test(text) && !/solv|patch|\bfix/i.test(text) && !h.closest('[role="dialog"], [data-combo-system], nav');
            });
            // One on the tab that's showing, if there is one; then the plainest title, then the smallest
            // heading ("Vulnerabilities" before "Piloting, Vulnerabilities and Viability")
            const rank = h => (h.offsetParent ? 0 : 4) + (/^weaknesses$/i.test(h.textContent.trim()) ? 0 : 2);
            headings.sort((a, b) => rank(a) - rank(b) || b.tagName.localeCompare(a.tagName));
            const heading = headings[0];
            if (!heading) return;
            const ownOrHigher = ['h1', 'h2', 'h3', 'h4'].slice(0, Number(heading.tagName[1])).join(', ');

            // Out of a row that holds only the heading and its icon, then past the text under it
            let last = heading;
            while (!last.nextElementSibling && last.parentElement && last.parentElement !== document.body) last = last.parentElement;
            while (last.nextElementSibling && !last.nextElementSibling.matches(`${ownOrHigher}, script, style`)
                && !last.nextElementSibling.querySelector(ownOrHigher)) last = last.nextElementSibling;
            const section = last.closest('.cms-section');
            if (section) last = section;
            if (last === heading) return;

            const link = document.createElement('a');
            link.href = '#counters';
            link.className = 'counters-link';
            link.dataset.countersOpen = archetypeName;
            link.dataset.pcsSkip = '';
            link.setAttribute('aria-haspopup', 'dialog');
            link.innerHTML = '<i class="fas fa-shield-alt" aria-hidden="true"></i><span></span>';
            link.lastElementChild.textContent = `See what to side against ${archetypeName}`;
            last.after(link);
            // Two lines in a narrow column, where it sits right under the Weaknesses: shorten it
            if (link.offsetHeight > 46) link.lastElementChild.textContent = 'See what to side against it';
        });
    }

    // ========================================
    // ARCHETYPE CARDS BROWSER (Supabase)
    // ========================================

    // The backdrop and the banlist can both ask for one archetype; share the request.
    // The database function matches names exactly, so the key keeps their case.
    // A Map, so a page-supplied name like "__proto__" is just another key.
    const supabaseArchetypePromises = new Map();

    /**
     * Fetch all cards for an archetype from Supabase
     * @param {string} archetypeName - Name of the archetype
     * @returns {Promise<Array>} Array of card objects with type info
     */
    function fetchArchetypeCardsFromSupabase(archetypeName) {
        const key = String(archetypeName);
        if (!supabaseArchetypePromises.has(key)) {
            supabaseArchetypePromises.set(key, fetchArchetypeCardsFromSupabaseUncached(archetypeName).then(rows => {
                if (rows === null) supabaseArchetypePromises.delete(key);
                return rows;
            }));
        }
        return supabaseArchetypePromises.get(key).then(rows => rows && rows.slice());
    }

    async function fetchArchetypeCardsFromSupabaseUncached(archetypeName) {
        const client = getSupabaseClient();
        if (!client) return null;

        try {
            const { data, error } = await client.rpc('get_archetype_cards', {
                archetype_name: archetypeName
            });

            if (error) {
                console.error('[CardLoader] Error fetching archetype cards:', error);
                return null;
            }

            return data || [];
        } catch (error) {
            console.error('[CardLoader] Failed to fetch archetype cards:', error);
            return null;
        }
    }


    /**
     * Render archetype cards browser button (Link to standalone page)
     * @param {string} containerId - ID of container element
     * @param {string} archetypeName - Name of the archetype
     * @param {Object} options - Configuration options
     */
    async function renderArchetypeCardsBrowser(containerId, archetypeName, options = {}) {
        // Fire-and-forget backup hook — initAmbientBackdrop is idempotent per
        // archetype, so this just covers the handful of pages that don't call
        // renderDeckResourcesCompact.
        initAmbientBackdrop(archetypeName);

        const container = document.getElementById(containerId);
        if (!container) {
            console.error(`[CardLoader] Container with ID "${containerId}" not found`);
            return;
        }

        // Check if Supabase is configured
        if (!getSupabaseClient()) {
            container.innerHTML = `
                <div class="text-center text-gray-500 p-4">
                    <i class="fas fa-database mr-2"></i>Database not configured
                </div>
                `;
            return;
        }

        // Create button
        const buttonColor = options.buttonColor || 'from-indigo-500 to-purple-600';
        const buttonHoverColor = options.buttonHoverColor || 'from-indigo-600 to-purple-700';
        const isCompact = options.compact === true;

        // Button classes
        const buttonClasses = isCompact
            ? `relative group px-6 py-2.5 rounded-full shadow-lg text-sm font-bold text-white transition-all duration-300 transform hover:scale-105 hover:shadow-[0_0_20px_rgba(99,102,241,0.5)] bg-gradient-to-r ${buttonColor} hover:${buttonHoverColor} flex items-center justify-center gap-2 border border-white/20 no-underline overflow-hidden`
            : `relative group w-full p-4 rounded-xl shadow-lg text-center font-bold text-white transition-all duration-300 transform hover:scale-[1.02] hover:shadow-[0_0_25px_rgba(99,102,241,0.4)] bg-gradient-to-r ${buttonColor} hover:${buttonHoverColor} flex items-center justify-center gap-3 no-underline overflow-hidden`;

        const iconSize = isCompact ? 'text-lg lg:text-xl' : 'text-xl';
        // `from` names this page, so the card browser can link back to it. The live
        // site serves clean URLs ("blue-eyes-deck-analysis"), so the .html is optional.
        const fromPage = decodeURIComponent(window.location.pathname.split('/').pop() || '');
        const targetUrl = `../pages/Card-Browser.html?archetype=${encodeURIComponent(archetypeName)}`
            + (fromPage && (/\.html$/i.test(fromPage) || !fromPage.includes('.')) ? `&from=${encodeURIComponent(fromPage)}` : '');

        if (isCompact) {
            container.innerHTML = `
                <a href="${targetUrl}" target="_blank" rel="noopener" class="group flex items-center justify-center lg:justify-start gap-3 w-full lg:px-4 lg:py-2 lg:rounded-full hover:bg-slate-800 transition-colors" title="${options.buttonText || 'Card Browser'}">
                    <div class="relative flex items-center justify-center w-10 h-10 lg:w-12 lg:h-12 rounded-full bg-[#1e293b] text-purple-400 group-hover:bg-purple-500 group-hover:text-white transition-all duration-300 shadow-md border border-indigo-500/30 lg:border-none">
                        <i class="fas fa-layer-group ${iconSize}"></i>
                    </div>
                    <span class="hidden lg:inline-block font-semibold text-gray-300 group-hover:text-white transition-colors text-left">Cards</span>
                </a>
            `;
        } else {
            container.innerHTML = `
                <a href="${targetUrl}" class="${buttonClasses}" target="_blank">
                    <!-- Inner Glow Effect -->
                    <div class="absolute inset-0 bg-white/10 opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none"></div>
                    
                    <i class="fas fa-layer-group ${iconSize} relative z-10 group-hover:rotate-6 transition-transform"></i>
                    <span class="relative z-10 tracking-wide hidden sm:inline">${options.buttonText || 'Card Browser'}</span>
                    <i class="fas fa-external-link-alt text-sm opacity-70 relative z-10"></i>
                </a>
            `;
        }
    }

    /**
     * Inject AI-generated content warnings into combo sections
     * Automatically detects combo sections and adds warning banners
     */
    function injectComboWarnings() {
        // Skip if combos are verified (meta tag opt-out)
        const verifiedMeta = document.querySelector('meta[name="combos-verified"]');
        if (verifiedMeta && verifiedMeta.content === 'true') {
            console.log('[CardLoader] Combos marked as verified, skipping AI warning injection');
            return;
        }

        // Skip if already injected
        if (document.querySelector('.ai-combo-warning')) {
            return;
        }

        // Infer page theme for consistent styling
        const getTheme = () => {
            const bodyBg = window.getComputedStyle(document.body).backgroundColor;
            const rgb = bodyBg.match(/\d+/g);
            const isDark = rgb ? (parseInt(rgb[0]) * 0.299 + parseInt(rgb[1]) * 0.587 + parseInt(rgb[2]) * 0.114) < 128 : true;

            // Try to detect accent color from existing elements
            let accentColor = '#f59e0b'; // Default amber
            const accentEl = document.querySelector('.text-accent, [class*="text-accent"]');
            if (accentEl) {
                const color = window.getComputedStyle(accentEl).color;
                if (color && color !== 'rgb(0, 0, 0)') {
                    accentColor = color;
                }
            }

            return { isDark, accentColor };
        };

        const theme = getTheme();

        // Create warning banner HTML
        const createWarningBanner = () => {
            const warning = document.createElement('div');
            warning.className = 'ai-combo-warning';
            warning.style.cssText = `
            display: flex;
            align-items: flex-start;
            gap: 12px;
            padding: 16px 20px;
            margin: 16px 0;
            border-radius: 12px;
            background: ${theme.isDark ? 'rgba(251, 191, 36, 0.1)' : 'rgba(251, 191, 36, 0.15)'};
            border: 1px solid ${theme.isDark ? 'rgba(251, 191, 36, 0.3)' : 'rgba(251, 191, 36, 0.5)'};
            font-size: 0.875rem;
            line-height: 1.5;
            `;

            warning.innerHTML = `
                <div style="flex-shrink: 0; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center; background: rgba(251, 191, 36, 0.2); border-radius: 50%; margin-top: 2px;">
                    <i class="fas fa-book-open" style="color: #fbbf24; font-size: 12px;"></i>
                </div>
                <div>
                    <div style="font-weight: 600; color: #fbbf24; margin-bottom: 4px;">
                        <i class="fas fa-exclamation-triangle" style="margin-right: 6px; font-size: 0.75rem;"></i>Combo Guide
                    </div>
                    <div style="color: ${theme.isDark ? '#d1d5db' : '#4b5563'}; font-size: 0.8rem; margin-bottom: 8px;">
                        These combos may contain errors or use banned cards. If you spot an issue, submit a replay to help keep this guide accurate.
                    </div>
                    <a href="Replay-Analyzer.html" style="display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%); color: #1f2937; font-weight: 600; font-size: 0.75rem; border-radius: 6px; text-decoration: none; box-shadow: 0 2px 4px rgba(251, 191, 36, 0.3);"><i class="fas fa-video"></i> Know a better line? Submit a Replay <i class="fas fa-arrow-right" style="font-size: 0.65rem;"></i></a>
                </div>
                </div>
                `;

            return warning;
        };

        // Detection: Only match headings where the word "combo" appears as a significant part
        // This avoids false positives like table cells with "Starter" or sections mentioning "Endboard"
        const isComboHeading = (text) => {
            // Must contain "combo" as a word (not just "combination" etc)
            // Patterns like "Combo Lines", "One-Card Combo", "Basic Combos" should match
            return /\bcombo(?:s|es)?\b/i.test(text);
        };

        let warningInjected = false;

        // Priority 1: Handle combo-selector-container first (dynamic combo system UI)
        const selectorContainers = document.querySelectorAll('#combo-selector-container, [id*="combo-selector"]');
        for (const container of selectorContainers) {
            if (warningInjected) break;
            const parent = container.parentElement;
            if (parent && !parent.querySelector('.ai-combo-warning')) {
                const warning = createWarningBanner();
                container.insertAdjacentElement('beforebegin', warning);
                warningInjected = true;
            }
        }

        // Priority 2: Handle data-combo-system attribute containers
        if (!warningInjected) {
            const comboContainers = document.querySelectorAll('[data-combo-system]');
            for (const container of comboContainers) {
                if (warningInjected) break;
                if (!container.querySelector('.ai-combo-warning')) {
                    const warning = createWarningBanner();
                    container.insertAdjacentElement('afterbegin', warning);
                    warningInjected = true;
                }
            }
        }

        // Priority 3: Find combo section headings (h2, h3) only if no dynamic combo system found
        // Only match headings that explicitly mention "combo" in the title
        if (!warningInjected) {
            const headings = document.querySelectorAll('h2, h3');
            for (const heading of headings) {
                if (warningInjected) break;
                const text = heading.textContent || '';

                if (isComboHeading(text)) {
                    const section = heading.closest('section') || heading.closest('.card') || heading.parentElement;
                    if (section) {
                        warningInjected = true;
                        const warning = createWarningBanner();
                        // A matching h3 can be a step title inside a combo
                        // walkthrough card (e.g. Veda's "Initiate the Combo"),
                        // where the banner would wedge into the step row.
                        // Anchor those at the section heading instead.
                        const sectionEl = heading.closest('section');
                        const sectionTitle = sectionEl ? sectionEl.querySelector('h2') : null;
                        const insideCard = heading.closest('.combo-step-card, .card');
                        if (heading.tagName === 'H3' && insideCard && sectionTitle) {
                            sectionTitle.insertAdjacentElement('afterend', warning);
                        } else {
                            heading.insertAdjacentElement('afterend', warning);
                        }
                    }
                }
            }
        }

        console.log('[CardLoader] AI combo warnings injected');
    }

    /**
     * Clear the cache
     */
    function clearCache() {
        Object.keys(cardDataCache).forEach(key => delete cardDataCache[key]);
        Object.keys(cardDataPromises).forEach(key => delete cardDataPromises[key]);
        Object.keys(cardIdPromises).forEach(key => delete cardIdPromises[key]);
        // Empty each format's map rather than deleting the key — fetchBanlistData
        // reads banlistCache[format] directly and used to throw after a clear.
        Object.keys(banlistCache).forEach(format => { banlistCache[format] = {}; });
        Object.keys(banlistLowerIndex).forEach(key => delete banlistLowerIndex[key]);
        console.log('Card cache and banlist cache cleared');
    }

    /**
     * Update configuration
     */
    function configure(newConfig) {
        Object.assign(CONFIG, newConfig);
        console.log('CardLoader configuration updated:', CONFIG);
    }

    // Card hover preview panel
    function initCardPreviewPanel() {
        if (!document.getElementById('card-preview-style')) {
            const style = document.createElement('style');
            style.id = 'card-preview-style';
            style.textContent = `
                #card-hover-preview {
                    position: fixed;
                    width: 260px;
                    border-radius: 1rem;
                    box-shadow: 0 10px 40px rgba(0,0,0,0.7), inset 0 0 40px rgba(0,0,0,0.3);
                    z-index: 9000;
                    opacity: 0;
                    pointer-events: none;
                    transition: opacity 0.2s ease;
                    overflow: hidden;
                    border: 3px solid #2563eb;
                    background: linear-gradient(135deg, #1a4d6d 0%, #0d2838 100%);
                    font-family: 'Inter', sans-serif;
                }
                #card-hover-preview.visible { opacity: 1; }
                #card-hover-preview .preview-header {
                    font-size: 9px;
                    font-weight: 700;
                    letter-spacing: 0.15em;
                    color: #93c5fd;
                    text-align: center;
                    padding: 6px 0 5px;
                    background: rgba(0,0,0,0.3);
                    text-transform: uppercase;
                    border-bottom: 1px solid rgba(37,99,235,0.5);
                }
                #card-hover-preview img {
                    width: 100%;
                    height: auto;
                    display: block;
                    object-fit: contain;
                    image-rendering: -webkit-optimize-contrast;
                    image-rendering: high-quality;
                }
            `;
            document.head.appendChild(style);
        }
        if (!document.getElementById('card-hover-preview')) {
            const panel = document.createElement('div');
            panel.id = 'card-hover-preview';

            const header = document.createElement('div');
            header.className = 'preview-header';
            header.textContent = 'Card Preview';

            const img = document.createElement('img');
            img.alt = 'Card preview';

            panel.appendChild(header);
            panel.appendChild(img);
            document.body.appendChild(panel);

            window.addEventListener('resize', () => {
                if (panel.classList.contains('visible')) _positionPreviewPanel(panel);
            });
        }
    }

    function _positionPreviewPanel(panel) {
        // Replay Analyzer: the board in the report and the tabs of the full-screen replay
        // are where the preview usually goes, so for a card in those it goes to their left
        const replay = document.querySelector('.rb[data-view="panel"]:hover, .rb-side:hover');
        if (replay) {
            const rect = replay.getBoundingClientRect();
            if (rect.left >= 272) {
                panel.style.right = (window.innerWidth - rect.left + 12) + 'px';
                panel.style.bottom = '20px';
                panel.style.left = '';
                panel.style.top = '';
                return;
            }
        }

        // Combo system: anchor flush to the right of the duel board
        const board = document.querySelector('.duel-board');
        if (board) {
            const rect = board.getBoundingClientRect();
            if (rect.width === 0) return; // board not yet rendered — keep current position
            const spaceRight = window.innerWidth - rect.right;
            if (spaceRight >= 272) {
                panel.style.left = (rect.right + 12) + 'px';
                panel.style.top = rect.top + 'px';
                panel.style.bottom = '';
                panel.style.right = '';
                return;
            }
        }

        panel.style.bottom = '20px';
        panel.style.right = '20px';
        panel.style.left = '';
        panel.style.top = '';
    }

    function showCardPreview(imageUrl) {
        initCardPreviewPanel();
        const panel = document.getElementById('card-hover-preview');
        const img = panel.querySelector('img');
        if (img.src !== imageUrl) img.src = imageUrl;
        _positionPreviewPanel(panel);
        panel.classList.add('visible');
    }

    function hideCardPreview() {
        const panel = document.getElementById('card-hover-preview');
        if (panel) panel.classList.remove('visible');
    }

    // Archetype pages `await` the banlist render first and only then render the
    // deck dock (Decks / Cards buttons). The banlist does several slow
    // network fetches and nothing on the pages depends on it having finished, so
    // the public versions start it and resolve right away instead of stalling the
    // rest of the page's init chain behind it.
    function inBackground(render) {
        return (...args) => {
            render(...args).catch(error => console.error('[CardLoader] Banlist render failed:', error));
            return Promise.resolve();
        };
    }

    // Public API
    console.log('[CardLoader] IIFE about to return public API');
    return {
        init,
        loadCard,
        loadCards,
        loadCardById, // Added this
        fetchCardDataById, // Added this
        getCardImageUrl,
        getCardCroppedImageUrl,
        initAmbientBackdrop,
        initAmbientBackdropForCards,
        preloadCards,
        getCachedCard,
        clearCache,
        configure,
        showPopup,
        showPopupByName,
        openSuggestionForm,
        renderDeckSearchSection,
        renderDeckResourcesCompact,
        loadDeckListModule, // decklist.js, which tournament-tops.js uses too
        cardDataCache,
        // Banlist methods
        fetchBanlistData,
        checkBanlistStatus,
        renderBanlistSection: inBackground(renderBanlistSection),
        fetchArchetypeCards: fetchArchetypeCardsFromSupabase,
        renderBanlistSectionByArchetype: inBackground(renderBanlistSectionByArchetype),
        extractRelatedCardsFromCache,
        // Expose a couple of helpers for testing
        extractSummoningMaterials,
        linkifyMaterials,
        removeMaterialsFromDescription,
        setMaterialsDebug: (val) => { debugMaterials = !!val; if (window) window.__CARDLOADER_DEBUG_MATERIALS__ = !!val; },
        // AI content warning injection
        injectComboWarnings,
        // Gameplay tags (Supabase integration)
        getTagsForCard: fetchCardTags,
        getActionsForTag: fetchActionsForTag,
        isSupabaseConfigured: () => !!(CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY),
        // Archetype cards browser button (still in CardLoader)
        renderArchetypeCardsBrowser,
        // Card Browser page init - delegate to CardBrowser module if available
        initCardBrowserPage: (archetypeName) => {
            if (window.CardBrowser && window.CardBrowser.initCardBrowserPage) {
                return window.CardBrowser.initCardBrowserPage(archetypeName);
            }
            console.error('[CardLoader] CardBrowser module not loaded. Include card-browser.js before calling initCardBrowserPage.');
        },
        // Expose internal utilities for CardBrowser module
        _getUtils: () => ({
            TAG_CATEGORY_COLORS,
            KNOWN_TAG_CATEGORIES,
            CATEGORY_PRIORITY,
            CONFIG,
            tagCategoryKey,
            decodeActionName
        }),
        showLargeImageByName: showLargeImageModal,
        showLargeImageByUrl,
        hideLargeImageModal,
        showCardPreview,
        hideCardPreview,
        // Genesys format points
        getGenesysPoints,
        fetchGenesysData
    };
})();

// Word hints for new players: deck pages load assets/js/glossary-hints.js, which links
// glossary words in the text to the Beginner's Guide. It decides for itself whether to run.
(function () {
    var src = document.currentScript && document.currentScript.src;
    if (!src || !/Deck%20Analysis\.html$|Deck Analysis\.html$/.test(location.pathname)) return;
    var s = document.createElement('script');
    s.src = new URL('glossary-hints.js', src).href;
    s.defer = true;
    document.head.appendChild(s);
})();

// Tab bars on phones: deck pages with their own onclick tab switchers
// (onclick="switchTab('betb')") load assets/js/guide-tabs.js, which pins their
// tab row while reading and lines it up on phones. The switching stays the page's.
(function () {
    var src = document.currentScript && document.currentScript.src;
    if (!src) return;
    function load() {
        if (window.GuideTabs || document.querySelector('script[src*="guide-tabs.js"]')) return;
        // Deck pages only: deck-dock.js swaps the #deck-dock placeholder for #deck-resources-compact.
        if (!document.querySelector('#deck-dock, #deck-resources-compact') || !document.querySelector('[onclick*="Tab("]')) return;
        var s = document.createElement('script');
        s.src = new URL('guide-tabs.js', src).href;
        document.head.appendChild(s);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
    else load();
})();

// Auto-initialize when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        CardLoader.init();
        // Inject AI warnings after a short delay to ensure DOM is fully rendered
        setTimeout(() => CardLoader.injectComboWarnings(), 500);
    });
} else {
    CardLoader.init();
    // Inject AI warnings after a short delay to ensure DOM is fully rendered
    setTimeout(() => CardLoader.injectComboWarnings(), 500);
}
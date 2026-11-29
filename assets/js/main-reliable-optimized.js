// Reliable optimized main application with proper icon handling and mobile UX controls
class ArchetypeLoader {
    constructor() {
        this.archetypes = [];
        this.archetypeByName = new Map();
        this.staticIconUrlCache = new Map();
        this.iconObserver = null;
        this.pendingIconContainers = new Set();
        this.iconFlushScheduled = false;
        this.infiniteScrollObserver = null;
        this.displayedArchetypes = [];
        this.currentPage = 0;
        this.pageSize = 24;
        this.isLoading = false;
        this.searchQuery = '';
        this.sortBy = 'az';
        this.alphabetFilter = 'all';
        this.categoryFilter = 'all';
        this.quickFilter = 'all'; // 'all' | 'recent' | 'archetypes' | 'series'
        this.mobileView = 'grid'; // 'grid' | 'list'
        this.recentCutoffStr = null;
        this.scrollPosition = 0;

        this.scrollRestoreKey = 'archetype-scroll-position';
        this.alphabetRestoreKey = 'archetype-alphabet-filter';
        this.searchRestoreKey = 'archetype-search-query';
        this.quickFilterRestoreKey = 'archetype-quick-filter';
        this.sortRestoreKey = 'archetype-sort-by';
        this.mobileViewRestoreKey = 'archetype-mobile-view';

        this.sortShortLabels = {
            az: 'A\u2013Z',
            za: 'Z\u2013A',
            latestDesc: 'Newest',
            firstDesc: 'Latest',
            firstAsc: 'Earliest',
            latestAsc: 'Oldest'
        };

        this.init();
    }

    async init() {
        this.restoreMobileView();
        this.setupEventListeners();
        this.setupMobileOverlays();
        this.setupScrollMemory();

        await this.loadArchetypes();
        await Promise.all([this.fetchArchetypeDates(), this.loadOfficialArchetypeNames()]);
        this.applyCategories();
        this.computeRecentCutoff();

        this.hideLoading();
        this.updateMobileDeckTotal();
        this.restoreSortBy();
        this.restoreQuickFilter();
        this.restoreSearchQuery();
        this.restoreAlphabetFilter();

        this.filterAndSort();
        this.renderRecentSpotlight();
        this.displayArchetypes();
        this.updateAlphabetButtons();
        this.syncFilterUI();
        this.restoreScrollPosition();
    }

    setupEventListeners() {
        const searchInput = document.getElementById('search-input');
        const clearSearchBtn = document.getElementById('search-clear-btn');
        const sortSelect = document.getElementById('sort-by');
        const categorySelect = document.getElementById('category-filter');
        const loadMoreBtn = document.getElementById('load-more-btn');

        if (searchInput) {
            const debouncedSearch = this.debounce(() => this.handleSearch(), 250);
            searchInput.addEventListener('input', () => {
                this.syncSearchClearButton();
                debouncedSearch();
            });
        }

        if (clearSearchBtn) {
            clearSearchBtn.addEventListener('click', () => {
                this.clearSearchQuery();
                this.syncSearchClearButton();
                this.filterAndSort();
                this.displayArchetypes(true);
                this.syncFilterUI();
                if (searchInput) searchInput.focus();
            });
        }

        if (sortSelect) {
            sortSelect.addEventListener('change', () => this.handleSort(sortSelect.value));
        }

        if (categorySelect) {
            categorySelect.addEventListener('change', () => this.handleCategoryFilter(categorySelect.value));
        }

        if (loadMoreBtn) {
            loadMoreBtn.addEventListener('click', () => this.loadMore());
        }

        document.querySelectorAll('.alphabet-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                if (!btn.classList.contains('disabled')) {
                    this.handleAlphabetFilter(btn.dataset.letter);
                }
            });
        });

        // Mobile Quick Filter Chips
        document.querySelectorAll('[data-quick-filter]').forEach(chip => {
            chip.addEventListener('click', () => {
                this.handleQuickFilter(chip.dataset.quickFilter);
            });
        });

        // Mobile "See all ->" on Recently Supported strip
        const seeAllRecentBtn = document.getElementById('recent-see-all-btn');
        if (seeAllRecentBtn) {
            seeAllRecentBtn.addEventListener('click', () => {
                this.sortBy = 'latestDesc';
                this.saveSortBy(this.sortBy);
                this.handleQuickFilter('recent');
            });
        }

        // Mobile Reset Filters button
        const resetBtn = document.getElementById('mobile-reset-filters');
        if (resetBtn) {
            resetBtn.addEventListener('click', () => this.resetAllFilters());
        }

        // Mobile 2-Col Grid / Compact List view toggle
        const gridBtn = document.getElementById('mobile-view-grid');
        const listBtn = document.getElementById('mobile-view-list');
        if (gridBtn) gridBtn.addEventListener('click', () => this.setMobileView('grid'));
        if (listBtn) listBtn.addEventListener('click', () => this.setMobileView('list'));

        this.setupInfiniteScroll();

        document.addEventListener('click', (e) => {
            const archetypeCard = e.target.closest('a[href$=".html"]');
            if (archetypeCard) {
                this.saveScrollPosition();
                this.saveAlphabetFilter(this.alphabetFilter);
                this.saveSearchQuery(this.searchQuery);
                this.saveQuickFilter(this.quickFilter);
                this.saveSortBy(this.sortBy);
            }
        });
    }

    setupMobileOverlays() {
        const menuBtn = document.getElementById('mobile-menu-btn');
        const accountBtn = document.getElementById('mobile-account-btn');
        const drawerOverlay = document.getElementById('mobile-drawer-overlay');
        const drawerBackdrop = document.getElementById('mobile-drawer-backdrop');
        const drawerPanel = document.getElementById('mobile-drawer-panel');
        const drawerClose = document.getElementById('mobile-drawer-close');

        const openDrawer = (focusAccount = false) => {
            if (!drawerOverlay || !drawerBackdrop || !drawerPanel) return;
            drawerOverlay.classList.remove('hidden');
            document.body.style.overflow = 'hidden';
            if (menuBtn) menuBtn.setAttribute('aria-expanded', 'true');
            requestAnimationFrame(() => {
                drawerBackdrop.classList.remove('opacity-0');
                drawerPanel.classList.remove('translate-x-full');
                if (focusAccount) {
                    const acct = document.getElementById('drawer-account-section');
                    if (acct) acct.scrollIntoView({ behavior: 'smooth', block: 'end' });
                }
            });
        };

        const closeDrawer = () => {
            if (!drawerOverlay || !drawerBackdrop || !drawerPanel) return;
            drawerBackdrop.classList.add('opacity-0');
            drawerPanel.classList.add('translate-x-full');
            document.body.style.overflow = '';
            if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
            setTimeout(() => drawerOverlay.classList.add('hidden'), 240);
        };

        if (menuBtn) menuBtn.addEventListener('click', () => openDrawer(false));
        if (accountBtn) accountBtn.addEventListener('click', () => openDrawer(true));
        if (drawerClose) drawerClose.addEventListener('click', closeDrawer);
        if (drawerBackdrop) drawerBackdrop.addEventListener('click', closeDrawer);

        // Sort Bottom Sheet
        const sortBtn = document.getElementById('mobile-sort-btn');
        const sortSheet = document.getElementById('mobile-sort-sheet');
        const sortBackdrop = document.getElementById('mobile-sort-backdrop');
        const sortPanel = document.getElementById('mobile-sort-panel');
        const sortClose = document.getElementById('mobile-sort-close');

        const openSortSheet = () => {
            if (!sortSheet || !sortBackdrop || !sortPanel) return;
            this.syncSortSheetSelection();
            sortSheet.classList.remove('hidden');
            document.body.style.overflow = 'hidden';
            requestAnimationFrame(() => {
                sortBackdrop.classList.remove('opacity-0');
                sortPanel.classList.remove('translate-y-full');
            });
        };

        const closeSortSheet = () => {
            if (!sortSheet || !sortBackdrop || !sortPanel) return;
            sortBackdrop.classList.add('opacity-0');
            sortPanel.classList.add('translate-y-full');
            document.body.style.overflow = '';
            setTimeout(() => sortSheet.classList.add('hidden'), 240);
        };

        if (sortBtn) sortBtn.addEventListener('click', openSortSheet);
        if (sortClose) sortClose.addEventListener('click', closeSortSheet);
        if (sortBackdrop) sortBackdrop.addEventListener('click', closeSortSheet);

        document.querySelectorAll('[data-sort-option]').forEach(optBtn => {
            optBtn.addEventListener('click', () => {
                const selectedSort = optBtn.dataset.sortOption;
                this.handleSort(selectedSort);
                closeSortSheet();
            });
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (drawerOverlay && !drawerOverlay.classList.contains('hidden')) closeDrawer();
                if (sortSheet && !sortSheet.classList.contains('hidden')) closeSortSheet();
            }
        });
    }

    async loadArchetypes() {
        try {
            this.showLoading();

            return new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = 'assets/js/archetypes-data.js';
                script.defer = true;

                script.onload = () => {
                    if (typeof archetypes !== 'undefined' && Array.isArray(archetypes)) {
                        this.archetypes = archetypes;
                        this.archetypeByName.clear();
                        for (const item of this.archetypes) {
                            item._nameLower = item.name.toLowerCase();
                            item._firstChar = item._nameLower.charAt(0);
                            this.archetypeByName.set(item.name, item);
                        }
                        resolve();
                    } else {
                        reject(new Error('Archetype data not loaded properly'));
                    }
                };

                script.onerror = () => reject(new Error('Failed to load archetype data'));
                document.head.appendChild(script);
            });
        } catch (error) {
            console.error('Error loading archetypes:', error);
            this.showError('Failed to load archetype data. Please refresh the page.');
        }
    }

    normalizeArchetypeName(name) {
        return name.replace(/-/g, '');
    }

    // The "Archetype" / "Series" label: whether YGOProDeck lists the name as an
    // archetype. Release dates can't decide this, because some entries hard-code
    // their dates and the dates RPC also covers series. Names are compared
    // loosely, so "Prank Kids" matches "Prank-Kids" and "Magical Muskets"
    // matches "Magical Musket".
    normalizeCategoryName(name) {
        return name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
    }

    async loadOfficialArchetypeNames() {
        const cacheKey = 'official-archetypes-cache';
        const expiryKey = 'official-archetypes-cache-expiry';
        try {
            const cached = localStorage.getItem(cacheKey);
            if (cached && Date.now() < parseInt(localStorage.getItem(expiryKey) || '0', 10)) {
                this.officialArchetypes = new Set(JSON.parse(cached));
                return;
            }
        } catch (e) { }
        try {
            const response = await fetch('https://db.ygoprodeck.com/api/v7/archetypes.php');
            if (!response.ok) return;
            const names = (await response.json()).map(a => this.normalizeCategoryName(a.archetype_name));
            this.officialArchetypes = new Set(names);
            try {
                localStorage.setItem(cacheKey, JSON.stringify(names));
                localStorage.setItem(expiryKey, String(Date.now() + 24 * 60 * 60 * 1000));
            } catch (e) { }
        } catch (error) {
            console.warn('[ArchetypeLoader] Archetype list unavailable; labelling by release-date data instead.', error);
        }
    }

    // Without the list, the date-based fromAPI set in updateArchetypesWithDates stands.
    applyCategories() {
        if (!this.officialArchetypes || !this.officialArchetypes.size) return;
        for (const archetype of this.archetypes) {
            archetype.fromAPI = this.officialArchetypes.has(this.normalizeCategoryName(archetype.name));
        }
    }

    computeRecentCutoff() {
        const sixMonthsAgo = new Date();
        sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
        let cutoff = sixMonthsAgo.toISOString().split('T')[0];

        const matchesTodayWindow = this.archetypes.filter(
            a => a.latestReleaseDate && a.latestReleaseDate >= cutoff
        );

        // Fallback when offline or if system date is far ahead of cached card data
        if (matchesTodayWindow.length < 4) {
            const allLatest = this.archetypes
                .map(a => a.latestReleaseDate)
                .filter(Boolean)
                .sort();
            if (allLatest.length > 0) {
                const maxDate = new Date(allLatest[allLatest.length - 1]);
                maxDate.setMonth(maxDate.getMonth() - 6);
                cutoff = maxDate.toISOString().split('T')[0];
            }
        }
        this.recentCutoffStr = cutoff;
    }

    hasRecentSupport(archetype) {
        if (!archetype.latestReleaseDate || !this.recentCutoffStr) return false;
        return archetype.latestReleaseDate >= this.recentCutoffStr;
    }

    shouldUseStaticIcons() {
        return window.matchMedia('(max-width: 767px), (prefers-reduced-motion: reduce)').matches;
    }

    getStaticIconUrl(archetype) {
        if (!archetype || !archetype.icon) return '';
        let cached = this.staticIconUrlCache.get(archetype.name);
        if (cached) return cached;

        // Strip comments and continuous SMIL <animate*> loops so mobile GPUs rasterize
        // each emblem once off-thread into a static cached texture instead of repainting every frame.
        const cleaned = archetype.icon
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<animate(?:Transform|Motion)?\b[^>]*\/>/gi, '')
            .replace(/<animate(?:Transform|Motion)?\b[^>]*>[\s\S]*?<\/animate(?:Transform|Motion)?>/gi, '');

        const blob = new Blob([cleaned], { type: 'image/svg+xml' });
        cached = URL.createObjectURL(blob);
        this.staticIconUrlCache.set(archetype.name, cached);
        return cached;
    }

    scopeSvgIds(svgMarkup, prefix) {
        if (!svgMarkup) return '';
        return svgMarkup
            .replace(/id="([^"]+)"/g, (_, id) => `id="${prefix}-${id}"`)
            .replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${prefix}-${id})`);
    }

    /**
     * Get Supabase client (lazy initialization)
     * @returns {Object|null} Supabase client or null if not configured
     */
    getSupabaseClient() {
        if (this.supabaseClient) return this.supabaseClient;

        const config = window.SUPABASE_CONFIG;
        if (!config?.url || !config?.anonKey) {
            return null;
        }

        if (typeof supabase === 'undefined' || !supabase.createClient) {
            console.warn('[ArchetypeLoader] Supabase CDN not loaded');
            return null;
        }

        try {
            this.supabaseClient = supabase.createClient(config.url, config.anonKey);
            console.log('[ArchetypeLoader] Supabase client initialized');
            return this.supabaseClient;
        } catch (error) {
            console.error('[ArchetypeLoader] Failed to initialize Supabase:', error);
            return null;
        }
    }

    /**
     * Fetch archetype dates from Supabase database using RPC function
     * @returns {Promise<Map|null>} Map of archetype names to {earliest, latest} or null on failure
     */
    async fetchArchetypeDatesFromSupabase() {
        const client = this.getSupabaseClient();
        if (!client) {
            console.log('[ArchetypeLoader] Supabase client not available, skipping');
            return null;
        }

        try {
            console.log('[ArchetypeLoader] Fetching archetype dates from Supabase RPC...');
            const { data, error } = await client.rpc('get_archetype_dates');

            if (error) {
                console.error('[ArchetypeLoader] Supabase RPC error:', error);
                return null;
            }

            if (!data || data.length === 0) {
                console.warn('[ArchetypeLoader] No archetype dates returned from Supabase');
                return null;
            }

            console.log(`[ArchetypeLoader] Supabase RPC returned ${data.length} archetypes with dates`);

            const archetypeDates = new Map();
            const today = new Date().toISOString().split('T')[0];

            for (const row of data) {
                const archetypeName = row.archetype_name;
                const firstRelease = row.first_release;
                let latestRelease = row.latest_release;

                if (!archetypeName) continue;

                if (latestRelease && latestRelease > today) {
                    latestRelease = today;
                }

                const nameKey = archetypeName.toLowerCase();
                archetypeDates.set(nameKey, {
                    earliest: firstRelease,
                    latest: latestRelease
                });
            }

            console.log(`[ArchetypeLoader] Processed dates for ${archetypeDates.size} archetypes`);
            return archetypeDates;

        } catch (error) {
            console.error('[ArchetypeLoader] Supabase fetch error:', error);
            return null;
        }
    }

    async fetchArchetypeDates() {
        try {
            console.log('Fetching archetype release dates...');

            const cacheKey = 'archetype-dates-cache';
            const cacheExpiryKey = 'archetype-dates-cache-expiry';
            const now = Date.now();
            const cacheExpiry = localStorage.getItem(cacheExpiryKey);

            if (cacheExpiry && now < parseInt(cacheExpiry, 10)) {
                const cached = localStorage.getItem(cacheKey);
                if (cached) {
                    const archetypeDates = new Map(JSON.parse(cached));
                    this.updateArchetypesWithDates(archetypeDates);
                    console.log('Using cached archetype dates');
                    return;
                }
            }

            let archetypeDates = await this.fetchArchetypeDatesFromSupabase();

            if (!archetypeDates) {
                console.log('[ArchetypeLoader] Falling back to YGOPRODECK API...');
                archetypeDates = await this.fetchArchetypeDatesFromAPI();
            }

            if (archetypeDates && archetypeDates.size > 0) {
                try {
                    localStorage.setItem(cacheKey, JSON.stringify([...archetypeDates]));
                    localStorage.setItem(cacheExpiryKey, (now + 6 * 60 * 60 * 1000).toString());
                } catch (e) { }

                this.updateArchetypesWithDates(archetypeDates);
                console.log('Archetype dates fetched and cached');
            }
        } catch (error) {
            console.error('Error fetching archetype dates:', error);
        }
    }

    /**
     * Fetch archetype dates from YGOPRODECK API (fallback method)
     * @returns {Promise<Map>} Map of archetype names to {earliest, latest}
     */
    async fetchArchetypeDatesFromAPI() {
        const nameMapping = new Map();
        for (const archetype of this.archetypes) {
            const normalized = this.normalizeArchetypeName(archetype.name);
            nameMapping.set(normalized, archetype.name);
        }

        const setResponse = await fetch('https://db.ygoprodeck.com/api/v7/cardsets.php');
        if (!setResponse.ok) {
            throw new Error(`Failed to fetch card sets: ${setResponse.statusText}`);
        }
        const allSets = await setResponse.json();

        const setReleaseDates = new Map();
        for (const set of allSets) {
            if (set.set_name && set.tcg_date) {
                setReleaseDates.set(set.set_name, set.tcg_date);
            }
        }

        const cardResponse = await fetch('https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes');
        if (!cardResponse.ok) {
            throw new Error(`Failed to fetch card info: ${cardResponse.statusText}`);
        }
        const allCardsData = await cardResponse.json();
        const allCards = allCardsData.data;

        const archetypeDates = new Map();
        const archetypeCardDates = {};
        const today = new Date();

        for (const card of allCards) {
            if (!card.archetype) continue;

            const normalizedArchetype = this.normalizeArchetypeName(card.archetype);
            const actualName = nameMapping.get(normalizedArchetype);
            if (!actualName) continue;

            let cardEarliestDate = null;

            if (card.card_sets && Array.isArray(card.card_sets)) {
                for (const cardSet of card.card_sets) {
                    const tcgDate = setReleaseDates.get(cardSet.set_name);
                    if (!tcgDate) continue;

                    const setDate = new Date(tcgDate);
                    if (setDate > today) continue;

                    if (!cardEarliestDate || tcgDate < cardEarliestDate) {
                        cardEarliestDate = tcgDate;
                    }
                }
            }

            if (!cardEarliestDate && card.misc_info && card.misc_info[0] && card.misc_info[0].tcg_date) {
                const miscDate = card.misc_info[0].tcg_date;
                const parsedMiscDate = new Date(miscDate);
                if (parsedMiscDate <= today) {
                    cardEarliestDate = miscDate;
                }
            }

            if (!cardEarliestDate) continue;

            if (!archetypeCardDates[actualName]) archetypeCardDates[actualName] = [];
            archetypeCardDates[actualName].push(cardEarliestDate);
        }

        for (const [archetypeName, cardDates] of Object.entries(archetypeCardDates)) {
            if (cardDates.length === 0) continue;

            const earliest = cardDates.reduce((a, b) => a < b ? a : b);
            const latest = cardDates.reduce((a, b) => a > b ? a : b);

            archetypeDates.set(archetypeName.toLowerCase(), { earliest, latest });
        }

        return archetypeDates;
    }

    updateArchetypesWithDates(archetypeDates) {
        for (const archetype of this.archetypes) {
            if (archetype.firstReleaseDate === null || archetype.firstReleaseDate === undefined) {
                const dates = archetypeDates.get(archetype.name.toLowerCase());
                if (dates) {
                    archetype.firstReleaseDate = dates.earliest;
                    archetype.latestReleaseDate = dates.latest;
                    archetype.fromAPI = true;
                } else {
                    archetype.firstReleaseDate = null;
                    archetype.latestReleaseDate = null;
                    archetype.fromAPI = false;
                }
            } else {
                archetype.fromAPI = false;
            }
        }
    }

    filterAndSort() {
        const q = this.searchQuery.toLowerCase();
        const alpha = this.alphabetFilter.toLowerCase();
        let filtered = this.archetypes.filter(archetype => {
            const nameLower = archetype._nameLower || archetype.name.toLowerCase();
            const matchesSearch = !q || nameLower.includes(q);
            const matchesAlphabet = alpha === 'all' ||
                (archetype._firstChar ? archetype._firstChar === alpha : nameLower.startsWith(alpha));
            const matchesCategory = this.categoryFilter === 'all' ||
                (this.categoryFilter === 'archetypes' && archetype.fromAPI) ||
                (this.categoryFilter === 'series' && !archetype.fromAPI);
            const matchesRecent = this.quickFilter !== 'recent' || this.hasRecentSupport(archetype);
            return matchesSearch && matchesAlphabet && matchesCategory && matchesRecent;
        });

        if (this.sortBy === 'az') {
            filtered.sort((a, b) => a.name.localeCompare(b.name));
        } else if (this.sortBy === 'za') {
            filtered.sort((a, b) => b.name.localeCompare(a.name));
        } else if (this.sortBy === 'firstAsc') {
            filtered.sort((a, b) => this.compareDates(a.firstReleaseDate, b.firstReleaseDate, true));
        } else if (this.sortBy === 'firstDesc') {
            filtered.sort((a, b) => this.compareDates(a.firstReleaseDate, b.firstReleaseDate, false));
        } else if (this.sortBy === 'latestAsc') {
            filtered.sort((a, b) => this.compareDates(a.latestReleaseDate, b.latestReleaseDate, true));
        } else if (this.sortBy === 'latestDesc') {
            filtered.sort((a, b) => this.compareDates(a.latestReleaseDate, b.latestReleaseDate, false));
        }

        this.displayedArchetypes = filtered;
        this.updateCounter();
        this.updateSpotlightVisibility();
    }

    compareDates(dateA, dateB, ascending) {
        if (!dateA && !dateB) return 0;
        if (!dateA) return 1;
        if (!dateB) return -1;

        const comparison = dateA.localeCompare(dateB);
        return ascending ? comparison : -comparison;
    }

    renderRecentSpotlight() {
        const section = document.getElementById('recent-spotlight-section');
        const track = document.getElementById('recent-spotlight-track');

        const recentItems = this.archetypes
            .filter(a => a.latestReleaseDate)
            .sort((a, b) => b.latestReleaseDate.localeCompare(a.latestReleaseDate))
            .slice(0, 10);

        if (recentItems.length > 0) {
            const newest = recentItems[0];
            const newestLink = document.getElementById('newest-support-link');
            const newestName = document.getElementById('newest-support-name');
            if (newestLink && newestName) {
                newestLink.href = newest.filepath;
                newestName.textContent = newest.name;
            }
        }

        if (!section || !track) return;

        if (recentItems.length === 0) {
            section.classList.add('hidden');
            return;
        }

        track.innerHTML = '';
        const fragment = document.createDocumentFragment();

        recentItems.forEach((archetype) => {
            const tile = document.createElement('a');
            tile.href = archetype.filepath;
            tile.className = 'shrink-0 w-[138px] text-left p-2.5 rounded-xl bg-[#1a2234] hover:bg-[#222d44] border border-emerald-500/30 hover:border-amber-400/70 transition-colors no-underline flex flex-col gap-2';

            const topRow = document.createElement('div');
            topRow.className = 'flex items-center justify-between gap-2';

            const emblem = document.createElement('div');
            emblem.className = 'spotlight-emblem w-10 h-10 rounded-full bg-[#111827] border border-gray-600 p-1 shrink-0 flex items-center justify-center';
            const img = document.createElement('img');
            img.src = this.getStaticIconUrl(archetype);
            img.alt = '';
            img.width = 32;
            img.height = 32;
            img.decoding = 'async';
            img.draggable = false;
            emblem.appendChild(img);

            const yearBadge = document.createElement('span');
            yearBadge.className = 'px-2 py-0.5 rounded-full text-xs font-bold text-white';
            yearBadge.style.background = 'linear-gradient(135deg, #10b981, #059669)';
            yearBadge.textContent = archetype.latestReleaseDate.slice(0, 4);

            topRow.appendChild(emblem);
            topRow.appendChild(yearBadge);

            const info = document.createElement('div');
            info.className = 'min-w-0';

            const nameEl = document.createElement('div');
            nameEl.className = 'text-xs font-bold text-white truncate';
            nameEl.textContent = archetype.name;

            const catEl = document.createElement('div');
            catEl.className = 'text-xs text-gray-400 truncate';
            catEl.textContent = archetype.fromAPI ? 'Archetype' : 'Series';

            info.appendChild(nameEl);
            info.appendChild(catEl);

            tile.appendChild(topRow);
            tile.appendChild(info);
            fragment.appendChild(tile);
        });

        track.appendChild(fragment);
        this.updateSpotlightVisibility();
    }

    updateSpotlightVisibility() {
        const section = document.getElementById('recent-spotlight-section');
        const track = document.getElementById('recent-spotlight-track');
        if (!section || !track) return;

        const isUnfiltered =
            this.searchQuery.trim() === '' &&
            this.alphabetFilter === 'all' &&
            this.quickFilter === 'all';

        const shouldShow = isUnfiltered && track.children.length > 0;
        section.classList.toggle('hidden', !shouldShow);
    }

    displayArchetypes(reset = true) {
        if (reset) {
            this.currentPage = 0;
            if (this.iconObserver) {
                this.iconObserver.disconnect();
            }
            this.pendingIconContainers.clear();
        }

        const grid = document.getElementById('archetype-grid');
        const loadMoreContainer = document.getElementById('load-more-container');

        if (reset) {
            grid.innerHTML = '';
        }

        const startIndex = this.currentPage * this.pageSize;
        const endIndex = Math.min(startIndex + this.pageSize, this.displayedArchetypes.length);
        const pageArchetypes = this.displayedArchetypes.slice(startIndex, endIndex);

        if (pageArchetypes.length === 0 && this.currentPage === 0) {
            grid.innerHTML = '<p class="text-center text-base md:text-xl col-span-full text-gray-400 py-8">No archetypes found matching your search.</p>';
            loadMoreContainer.classList.add('hidden');
            grid.classList.remove('hidden');
            this.updateCounter();
            return;
        }

        const useStaticIcons = this.shouldUseStaticIcons();
        const desktopContainersToObserve = [];
        const fragment = document.createDocumentFragment();

        pageArchetypes.forEach((archetype, index) => {
            const cardElement = this.createArchetypeCard(
                archetype,
                startIndex + index,
                useStaticIcons,
                desktopContainersToObserve
            );
            fragment.appendChild(cardElement);
        });
        grid.appendChild(fragment);

        if (endIndex < this.displayedArchetypes.length) {
            loadMoreContainer.classList.remove('hidden');
        } else {
            loadMoreContainer.classList.add('hidden');
        }

        grid.classList.remove('hidden');
        this.currentPage++;
        this.updateCounter();

        if (desktopContainersToObserve.length > 0) {
            this.observeDesktopIcons(desktopContainersToObserve);
        }
    }

    createArchetypeCard(archetype, index, useStaticIcons = this.shouldUseStaticIcons(), desktopContainersToObserve = null) {
        const card = document.createElement('a');
        card.href = archetype.filepath;
        card.className = 'card archetype-card p-6 text-center block no-underline';
        card.setAttribute('data-index', index);

        const recent = this.hasRecentSupport(archetype);
        const categoryLabel = archetype.fromAPI ? 'Archetype' : 'Series';
        const firstYear = archetype.firstReleaseDate ? archetype.firstReleaseDate.slice(0, 4) : '';
        const latestYear = archetype.latestReleaseDate ? archetype.latestReleaseDate.slice(0, 4) : '';

        if (recent) {
            const recentDot = document.createElement('span');
            recentDot.className = 'card-recent-dot';
            recentDot.title = 'Recent Support';
            card.appendChild(recentDot);
        }

        const iconContainer = document.createElement('div');
        iconContainer.className = 'card-image';
        iconContainer.setAttribute('data-archetype-name', archetype.name);

        if (useStaticIcons) {
            const img = document.createElement('img');
            img.src = this.getStaticIconUrl(archetype);
            img.alt = '';
            img.width = 44;
            img.height = 44;
            img.decoding = 'async';
            if (index >= 10) {
                img.loading = 'lazy';
            }
            img.draggable = false;
            iconContainer.appendChild(img);
        } else {
            iconContainer.innerHTML = '<div class="icon-loading bg-gray-800 rounded-full w-16 h-16 mx-auto"></div>';
            if (desktopContainersToObserve) {
                desktopContainersToObserve.push(iconContainer);
            }
        }
        card.appendChild(iconContainer);

        const body = document.createElement('div');
        body.className = 'card-body';

        const titleRow = document.createElement('div');
        titleRow.className = 'card-title-row';

        const title = document.createElement('h2');
        title.className = 'card-title text-2xl font-bold text-gray-100 mb-1';
        title.textContent = archetype.name;
        titleRow.appendChild(title);

        if (recent) {
            const inlineNewPill = document.createElement('span');
            inlineNewPill.className = 'card-new-pill-inline';
            inlineNewPill.textContent = 'New';
            titleRow.appendChild(inlineNewPill);
        }

        body.appendChild(titleRow);

        // Desktop Category Label
        const categoryDiv = document.createElement('div');
        categoryDiv.className = 'card-category-desktop text-xs text-gray-400 mb-2 uppercase tracking-wide';
        categoryDiv.textContent = categoryLabel;
        body.appendChild(categoryDiv);

        // Desktop Recent Support Badge
        if (recent) {
            const recentBadge = document.createElement('span');
            recentBadge.className = 'card-recent-badge-desktop inline-block px-2 py-1 text-xs font-semibold rounded-full mb-2';
            recentBadge.style.background = 'linear-gradient(135deg, #10b981, #059669)';
            recentBadge.style.color = 'white';
            recentBadge.textContent = 'Recent Support';
            body.appendChild(recentBadge);
        }

        // Desktop Release / Support Dates
        if (firstYear || latestYear) {
            const datesDiv = document.createElement('div');
            datesDiv.className = 'card-dates-desktop text-sm text-gray-500 mb-2';
            let datesText = '';
            if (firstYear) datesText += `Release: ${firstYear}`;
            if (latestYear) {
                if (datesText) datesText += ' | ';
                datesText += `Support: ${latestYear}`;
            }
            datesDiv.textContent = datesText;
            body.appendChild(datesDiv);
        }

        // Mobile Compact Metadata Line (2-Col Grid & List)
        const mobileMeta = document.createElement('div');
        mobileMeta.className = `card-meta-mobile ${recent ? 'text-emerald-400' : 'text-gray-400'}`;
        if (recent && firstYear && latestYear) {
            mobileMeta.textContent = firstYear === latestYear
                ? `New ${latestYear}`
                : `${firstYear} \u00b7 New ${latestYear}`;
        } else if (firstYear && latestYear && firstYear !== latestYear) {
            mobileMeta.textContent = `${categoryLabel} \u00b7 ${firstYear}\u2013${latestYear}`;
        } else if (firstYear) {
            mobileMeta.textContent = `${categoryLabel} \u00b7 ${firstYear}`;
        } else {
            mobileMeta.textContent = categoryLabel;
        }
        body.appendChild(mobileMeta);

        const description = document.createElement('p');
        description.className = 'card-desc text-gray-400';
        description.textContent = archetype.description;
        body.appendChild(description);

        card.appendChild(body);

        // Right chevron for Mobile Compact List mode
        const chevron = document.createElement('span');
        chevron.className = 'card-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.innerHTML = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M9 6l6 6-6 6"/></svg>';
        card.appendChild(chevron);

        return card;
    }

    ensureIconObserver() {
        if (this.iconObserver) return this.iconObserver;

        this.iconObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (entry.isIntersecting) {
                    this.iconObserver.unobserve(entry.target);
                    this.pendingIconContainers.add(entry.target);
                }
            }
            if (this.pendingIconContainers.size > 0 && !this.iconFlushScheduled) {
                this.iconFlushScheduled = true;
                requestAnimationFrame(() => {
                    this.iconFlushScheduled = false;
                    for (const container of this.pendingIconContainers) {
                        if (!container.isConnected) continue;
                        const name = container.getAttribute('data-archetype-name');
                        const archetype = this.archetypeByName.get(name);
                        if (archetype && archetype.icon) {
                            container.innerHTML = archetype.icon;
                        }
                    }
                    this.pendingIconContainers.clear();
                });
            }
        }, {
            threshold: 0.01,
            rootMargin: '250px 0px'
        });

        return this.iconObserver;
    }

    observeDesktopIcons(containers) {
        const observer = this.ensureIconObserver();
        for (const container of containers) {
            observer.observe(container);
        }
    }

    setupInfiniteScroll() {
        const loadMoreContainer = document.getElementById('load-more-container');
        if (!loadMoreContainer) return;

        this.infiniteScrollObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (entry.isIntersecting && !this.isLoading && !loadMoreContainer.classList.contains('hidden')) {
                    this.loadMore();
                    break;
                }
            }
        }, {
            rootMargin: '600px 0px',
            threshold: 0.01
        });

        this.infiniteScrollObserver.observe(loadMoreContainer);
    }

    loadMore() {
        if (this.isLoading) return;
        if (this.currentPage * this.pageSize >= this.displayedArchetypes.length) return;

        this.isLoading = true;
        this.displayArchetypes(false);
        this.isLoading = false;

        // Re-arm observer if sentinel remained inside the prefetch margin after appending
        const loadMoreContainer = document.getElementById('load-more-container');
        if (this.infiniteScrollObserver && loadMoreContainer && !loadMoreContainer.classList.contains('hidden')) {
            requestAnimationFrame(() => {
                if (!loadMoreContainer.classList.contains('hidden')) {
                    this.infiniteScrollObserver.unobserve(loadMoreContainer);
                    this.infiniteScrollObserver.observe(loadMoreContainer);
                }
            });
        }
    }

    handleSearch() {
        const searchInput = document.getElementById('search-input');
        this.searchQuery = searchInput ? searchInput.value : '';
        this.saveSearchQuery(this.searchQuery);

        if (this.searchQuery.trim() !== '' && this.alphabetFilter !== 'all') {
            this.alphabetFilter = 'all';
            this.saveAlphabetFilter('all');
        }

        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    handleSort(newSort) {
        this.sortBy = newSort;
        this.saveSortBy(this.sortBy);
        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    handleCategoryFilter(newCategory) {
        this.categoryFilter = newCategory;
        this.quickFilter = newCategory; // 'all' | 'archetypes' | 'series'
        this.saveQuickFilter(this.quickFilter);
        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    handleQuickFilter(filterKey) {
        // Tapping an already-active non-'all' chip toggles back to 'all'
        if (filterKey !== 'all' && this.quickFilter === filterKey) {
            filterKey = 'all';
        }
        this.quickFilter = filterKey;
        this.categoryFilter = (filterKey === 'archetypes' || filterKey === 'series') ? filterKey : 'all';
        this.saveQuickFilter(this.quickFilter);

        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    handleAlphabetFilter(letter) {
        this.alphabetFilter = letter;
        this.saveAlphabetFilter(letter);

        if (letter !== 'all' && this.searchQuery !== '') {
            this.searchQuery = '';
            this.saveSearchQuery('');
            const searchInput = document.getElementById('search-input');
            if (searchInput) searchInput.value = '';
            this.syncSearchClearButton();
        }

        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    resetAllFilters() {
        this.searchQuery = '';
        this.alphabetFilter = 'all';
        this.quickFilter = 'all';
        this.categoryFilter = 'all';

        this.clearSearchQuery();
        this.clearAlphabetFilter();
        this.saveQuickFilter('all');
        this.syncSearchClearButton();

        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    setMobileView(view) {
        this.mobileView = view === 'list' ? 'list' : 'grid';
        const grid = document.getElementById('archetype-grid');
        if (grid) grid.setAttribute('data-mobile-view', this.mobileView);

        const gridBtn = document.getElementById('mobile-view-grid');
        const listBtn = document.getElementById('mobile-view-list');
        if (gridBtn && listBtn) {
            if (this.mobileView === 'grid') {
                gridBtn.className = 'p-1.5 rounded-md transition-colors bg-indigo-600 text-white';
                listBtn.className = 'p-1.5 rounded-md transition-colors text-gray-400 hover:text-white';
            } else {
                listBtn.className = 'p-1.5 rounded-md transition-colors bg-indigo-600 text-white';
                gridBtn.className = 'p-1.5 rounded-md transition-colors text-gray-400 hover:text-white';
            }
        }

        try {
            localStorage.setItem(this.mobileViewRestoreKey, this.mobileView);
        } catch (e) { }
    }

    restoreMobileView() {
        try {
            const saved = localStorage.getItem(this.mobileViewRestoreKey);
            if (saved === 'list' || saved === 'grid') {
                this.setMobileView(saved);
                return;
            }
        } catch (e) { }
        this.setMobileView('grid');
    }

    syncSearchClearButton() {
        const searchInput = document.getElementById('search-input');
        const clearBtn = document.getElementById('search-clear-btn');
        if (!searchInput || !clearBtn) return;
        clearBtn.classList.toggle('hidden', searchInput.value.trim() === '');
    }

    syncSortSheetSelection() {
        document.querySelectorAll('[data-sort-option]').forEach(btn => {
            const active = btn.dataset.sortOption === this.sortBy;
            btn.className = `mobile-sort-option w-full text-left px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2 transition-colors ${
                active
                    ? 'bg-indigo-600/25 border-indigo-400/60 text-white'
                    : 'bg-gray-800/70 border-gray-700/80 text-gray-200 hover:bg-gray-800'
            }`;
            const radio = btn.querySelector('.sort-radio');
            if (radio) {
                radio.className = `sort-radio w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                    active ? 'border-indigo-400 bg-indigo-500' : 'border-gray-500'
                }`;
                radio.innerHTML = active ? '<span class="w-2 h-2 rounded-full bg-white"></span>' : '';
            }
        });
    }

    syncFilterUI() {
        // Desktop dropdowns
        const categorySelect = document.getElementById('category-filter');
        if (categorySelect) categorySelect.value = this.categoryFilter;

        const sortSelect = document.getElementById('sort-by');
        if (sortSelect) sortSelect.value = this.sortBy;

        // Mobile sort label
        const mobileSortLabel = document.getElementById('mobile-sort-label');
        if (mobileSortLabel) {
            const shortLabel = this.sortShortLabels[this.sortBy] || 'A\u2013Z';
            mobileSortLabel.textContent = `Sort: ${shortLabel}`;
        }

        // Mobile quick filter chips
        document.querySelectorAll('[data-quick-filter]').forEach(chip => {
            const key = chip.dataset.quickFilter;
            const active = this.quickFilter === key;
            chip.classList.remove('active', 'active-recent');
            if (active) {
                chip.classList.add(key === 'recent' ? 'active-recent' : 'active');
            }
        });

        // Alphabet buttons
        document.querySelectorAll('.alphabet-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.letter === this.alphabetFilter);
        });

        // Reset filters button on mobile
        const hasFilter =
            this.searchQuery.trim() !== '' ||
            this.alphabetFilter !== 'all' ||
            this.quickFilter !== 'all';
        const resetBtn = document.getElementById('mobile-reset-filters');
        if (resetBtn) resetBtn.classList.toggle('hidden', !hasFilter);
    }

    updateMobileDeckTotal() {
        const el = document.getElementById('mobile-deck-total');
        if (el && this.archetypes.length > 0) {
            el.textContent = `${this.archetypes.length} Yu-Gi-Oh! Decks`;
        }
    }

    updateCounter() {
        const counter = document.getElementById('archetype-counter');
        const mobileCounter = document.getElementById('mobile-archetype-counter');
        const totalDisplayed = Math.min(this.currentPage * this.pageSize, this.displayedArchetypes.length);
        const totalMatches = this.displayedArchetypes.length;
        const totalAll = this.archetypes.length;

        if (counter) {
            if (this.currentPage === 0) {
                counter.textContent = `Found ${totalMatches} of ${totalAll} archetypes`;
            } else {
                counter.textContent = `Showing ${totalDisplayed} of ${totalMatches} archetypes (${totalAll} total)`;
            }
        }

        if (mobileCounter) {
            const isFiltered =
                this.searchQuery.trim() !== '' ||
                this.alphabetFilter !== 'all' ||
                this.quickFilter !== 'all';
            if (isFiltered) {
                mobileCounter.textContent = `${totalMatches} of ${totalAll} matching`;
            } else if (totalDisplayed > 0 && totalDisplayed < totalAll) {
                mobileCounter.textContent = `Showing ${totalDisplayed} of ${totalAll} decks`;
            } else {
                mobileCounter.textContent = `${totalAll} decks`;
            }
        }
    }

    showLoading() {
        const el = document.getElementById('loading-indicator');
        if (el) el.classList.remove('hidden');
        this.isLoading = true;
    }

    hideLoading() {
        const el = document.getElementById('loading-indicator');
        if (el) el.classList.add('hidden');
        this.isLoading = false;
    }

    showError(message) {
        const grid = document.getElementById('archetype-grid');
        if (grid) {
            grid.innerHTML = `<p class="text-center text-base md:text-xl col-span-full text-red-400 py-8"><i class="fas fa-exclamation-triangle mr-2"></i>${message}</p>`;
            grid.classList.remove('hidden');
        }
        this.hideLoading();
    }

    debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    setupScrollMemory() {
        const persistState = () => {
            this.saveScrollPosition();
            this.saveAlphabetFilter(this.alphabetFilter);
        };

        window.addEventListener('pagehide', persistState);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') persistState();
        });

        let scrollTimeout;
        window.addEventListener('scroll', () => {
            clearTimeout(scrollTimeout);
            scrollTimeout = setTimeout(() => {
                this.saveScrollPosition();
            }, 400);
        }, { passive: true });

        window.addEventListener('popstate', () => {
            setTimeout(() => {
                this.restoreAlphabetFilter();
                this.restoreScrollPosition();
            }, 50);
        });
    }

    saveScrollPosition() {
        const scrollY = window.scrollY || window.pageYOffset;
        try {
            localStorage.setItem(this.scrollRestoreKey, scrollY.toString());
            this.scrollPosition = scrollY;
        } catch (e) {
            this.scrollPosition = scrollY;
        }
    }

    restoreScrollPosition() {
        let scrollY = this.scrollPosition;
        try {
            const savedPosition = localStorage.getItem(this.scrollRestoreKey);
            if (savedPosition !== null) {
                const parsed = parseInt(savedPosition, 10);
                if (!isNaN(parsed)) scrollY = parsed;
            }
        } catch (e) { }

        if (scrollY > 0) {
            let guard = 0;
            while (
                document.documentElement.scrollHeight < scrollY + window.innerHeight &&
                this.currentPage * this.pageSize < this.displayedArchetypes.length &&
                guard < 25
            ) {
                this.displayArchetypes(false);
                guard++;
            }
            requestAnimationFrame(() => {
                window.scrollTo(0, scrollY);
            });
        }
    }

    clearScrollPosition() {
        try {
            localStorage.removeItem(this.scrollRestoreKey);
        } catch (e) { }
        this.scrollPosition = 0;
    }

    updateAlphabetButtons() {
        const availableLetters = new Set();
        this.archetypes.forEach(archetype => {
            availableLetters.add(archetype._firstChar || archetype.name.charAt(0).toLowerCase());
        });

        document.querySelectorAll('.alphabet-btn').forEach(btn => {
            const letter = btn.dataset.letter;
            if (letter === 'all') {
                btn.classList.remove('disabled');
                return;
            }

            if (availableLetters.has(letter)) {
                btn.classList.remove('disabled');
            } else {
                btn.classList.add('disabled');
            }
        });
    }

    saveAlphabetFilter(letter) {
        try {
            localStorage.setItem(this.alphabetRestoreKey, letter);
        } catch (e) { }
    }

    restoreAlphabetFilter() {
        try {
            const savedLetter = localStorage.getItem(this.alphabetRestoreKey);
            if (savedLetter !== null) {
                this.alphabetFilter = savedLetter;
                requestAnimationFrame(() => {
                    const targetBtn = document.querySelector(`[data-letter="${savedLetter}"]`);
                    if (targetBtn && savedLetter !== 'all') {
                        targetBtn.scrollIntoView({ inline: 'center', block: 'nearest' });
                    }
                });
            }
        } catch (e) {
            this.alphabetFilter = 'all';
        }
    }

    saveQuickFilter(filter) {
        try {
            localStorage.setItem(this.quickFilterRestoreKey, filter);
        } catch (e) { }
    }

    restoreQuickFilter() {
        try {
            const saved = localStorage.getItem(this.quickFilterRestoreKey);
            if (saved && ['all', 'recent', 'archetypes', 'series'].includes(saved)) {
                this.quickFilter = saved;
                this.categoryFilter = (saved === 'archetypes' || saved === 'series') ? saved : 'all';
            }
        } catch (e) {
            this.quickFilter = 'all';
            this.categoryFilter = 'all';
        }
    }

    saveSortBy(sortVal) {
        try {
            localStorage.setItem(this.sortRestoreKey, sortVal);
        } catch (e) { }
    }

    restoreSortBy() {
        try {
            const saved = localStorage.getItem(this.sortRestoreKey);
            if (saved && Object.prototype.hasOwnProperty.call(this.sortShortLabels, saved)) {
                this.sortBy = saved;
            }
        } catch (e) {
            this.sortBy = 'az';
        }
    }

    saveSearchQuery(query) {
        try {
            localStorage.setItem(this.searchRestoreKey, query);
        } catch (e) { }
    }

    restoreSearchQuery() {
        try {
            const savedQuery = localStorage.getItem(this.searchRestoreKey);
            if (savedQuery !== null) {
                this.searchQuery = savedQuery;

                const searchInput = document.getElementById('search-input');
                if (searchInput) {
                    searchInput.value = savedQuery;
                }
                this.syncSearchClearButton();
            }
        } catch (e) {
            this.searchQuery = '';
        }
    }

    clearSearchQuery() {
        try {
            localStorage.removeItem(this.searchRestoreKey);
        } catch (e) { }
        this.searchQuery = '';
        const searchInput = document.getElementById('search-input');
        if (searchInput) {
            searchInput.value = '';
        }
    }

    clearAlphabetFilter() {
        try {
            localStorage.removeItem(this.alphabetRestoreKey);
        } catch (e) { }
        this.alphabetFilter = 'all';
    }
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    new ArchetypeLoader();
});

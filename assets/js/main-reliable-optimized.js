// Reliable optimized main application with clean desktop/mobile UX, value-driven banner & showy random summon
class ArchetypeLoader {
    constructor() {
        this.archetypes = [];
        this.displayedArchetypes = [];
        this.siteUpdates = [];
        this.renderedCount = 0;
        this.initialBatchSize = 36;
        this.streamBatchSize = 160;
        this._chunkRaf = 0;
        this.isLoading = false;
        this.searchQuery = '';
        this.sortBy = 'az';
        this.alphabetFilter = 'all';
        this.categoryFilter = 'all';
        this.quickFilter = 'all'; // 'all' | 'topping' | 'recent' | 'archetypes' | 'series'
        this.mobileView = 'rows'; // 'rows' | 'tiles'
        this.mobileAzOpen = false;
        this._autoSortedRecent = false;
        this._sortBeforeTopping = null; // the order to go back to when the "Topping now" filter goes off
        this.tops = null;               // archetype name -> its recent tournament tops (assets/js/topping-now.js)
        this.toppingReady = Promise.resolve(false);
        this.recentCutoffStr = null;
        this.lastSummonedName = null;
        this.scrollPosition = 0;

        this.scrollRestoreKey = 'archetype-scroll-position';
        this.alphabetRestoreKey = 'archetype-alphabet-filter';
        this.searchRestoreKey = 'archetype-search-query';
        this.quickFilterRestoreKey = 'archetype-quick-filter';
        this.categoryRestoreKey = 'archetype-category-filter';
        this.sortRestoreKey = 'archetype-sort-by';
        this.mobileViewRestoreKey = 'archetype-mobile-view';
        this.recentViewsKey = 'archetype-recent-views';

        this.mobileSortLabels = {
            az: 'Name A\u2013Z',
            za: 'Name Z\u2013A',
            tops: 'Most Tops',
            latestDesc: 'Newest Support',
            firstDesc: 'Latest Release',
            firstAsc: 'Earliest Release',
            latestAsc: 'Oldest Support'
        };

        this.init();
    }

    async init() {
        this.restoreMobileView();
        this.setupEventListeners();
        this.setupOverlays();
        this.setupScrollMemory();
        this.initHeroCanvas();

        const toppingData = window.ToppingNow ? window.ToppingNow.load() : Promise.resolve(null);
        await this.loadArchetypes();

        // Apply any cached date/category overrides synchronously (<0.5ms) — zero network wait!
        this.applyCachedMetadataSync();
        this.computeRecentCutoff();

        this.hideLoading();
        this.updateDeckTotals();
        this.updateNewestSupportFooterLink();
        this.restoreSortBy();
        this.restoreQuickFilter();
        this.restoreSearchQuery();
        this.restoreAlphabetFilter();

        // The grid only waits for the tournament results when this visitor's saved view is made of them
        this.toppingReady = toppingData.then(data => this.applyTopping(data));
        if (this.quickFilter === 'topping' || this.sortBy === 'tops' || (window.ToppingNow && window.ToppingNow.isOpen())) {
            await this.toppingReady;
        }

        this.filterAndSort();
        this.displayArchetypes();
        this.updateAlphabetButtons();
        this.syncFilterUI();
        this.restoreScrollPosition();

        // Hydrate desktop-only banner & refresh date cache strictly in the background after paint
        const isDesktop = window.matchMedia('(min-width: 768px)').matches;
        if (isDesktop) {
            this.loadSiteUpdates().then(() => {
                this.renderHeroUpdatesBar();
                this.refreshBannerCards();
            });
        } else {
            const mq = window.matchMedia('(min-width: 768px)');
            const hydrateDesktopHero = async (e) => {
                if (!e.matches) return;
                mq.removeEventListener('change', hydrateDesktopHero);
                await this.loadSiteUpdates();
                this.renderHeroUpdatesBar();
                this.refreshBannerCards();
            };
            mq.addEventListener('change', hydrateDesktopHero);
        }

        setTimeout(() => this.refreshMetadataInBackground(), 2500);
    }

    setupEventListeners() {
        const searchInput = document.getElementById('search-input');
        const clearSearchBtn = document.getElementById('search-clear-btn');
        const sortSelect = document.getElementById('sort-by');
        const loadMoreBtn = document.getElementById('load-more-btn');

        if (searchInput) {
            const debouncedSearch = this.debounce(() => this.handleSearch(), 120);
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

        // Desktop Quick Filter Chips
        document.querySelectorAll('[data-quick-filter]').forEach(chip => {
            chip.addEventListener('click', () => {
                this.handleQuickFilter(chip.dataset.quickFilter);
            });
        });

        // Clean Mobile Quiet Tabs (All · Topping · Recent · Collapsible A–Z)
        const mobTabAll = document.getElementById('mobile-tab-all');
        const mobTabTopping = document.getElementById('mobile-tab-topping');
        const mobTabRecent = document.getElementById('mobile-tab-recent');
        const mobTabAz = document.getElementById('mobile-tab-az');

        if (mobTabAll) {
            mobTabAll.addEventListener('click', () => {
                this.syncToppingSort(false);
                this.quickFilter = 'all';
                this.categoryFilter = 'all';
                this.alphabetFilter = 'all';
                this.mobileAzOpen = false;
                if (this._autoSortedRecent && this.sortBy === 'latestDesc') {
                    this.sortBy = 'az';
                    this._autoSortedRecent = false;
                    this.saveSortBy(this.sortBy);
                }
                this.saveQuickFilter('all');
                this.saveCategoryFilter('all');
                this.saveAlphabetFilter('all');
                this.filterAndSort();
                this.displayArchetypes(true);
                this.syncFilterUI();
            });
        }

        if (mobTabTopping) {
            mobTabTopping.addEventListener('click', () => {
                this.mobileAzOpen = false;
                this.handleQuickFilter('topping');
            });
        }

        if (mobTabRecent) {
            mobTabRecent.addEventListener('click', () => {
                this.mobileAzOpen = false;
                this.syncToppingSort(false);
                if (this.quickFilter === 'recent') {
                    this.quickFilter = this.categoryFilter !== 'all' ? this.categoryFilter : 'all';
                    if (this._autoSortedRecent && this.sortBy === 'latestDesc') {
                        this.sortBy = 'az';
                        this._autoSortedRecent = false;
                        this.saveSortBy(this.sortBy);
                    }
                } else {
                    this.quickFilter = 'recent';
                    if (this.sortBy === 'az') {
                        this.sortBy = 'latestDesc';
                        this._autoSortedRecent = true;
                        this.saveSortBy(this.sortBy);
                    }
                }
                this.saveQuickFilter(this.quickFilter);
                this.filterAndSort();
                this.displayArchetypes(true);
                this.syncFilterUI();
            });
        }

        if (mobTabAz) {
            mobTabAz.addEventListener('click', () => {
                this.mobileAzOpen = !this.mobileAzOpen;
                this.syncFilterUI();
            });
        }

        document.querySelectorAll('[data-mobile-letter]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (btn.classList.contains('disabled')) return;
                const letter = btn.dataset.mobileLetter;
                const nextLetter = (letter !== 'all' && this.alphabetFilter === letter) ? 'all' : letter;
                this.mobileAzOpen = false;
                this.handleAlphabetFilter(nextLetter);
            });
        });

        // Reset Filters buttons (Desktop & Mobile)
        ['mobile-reset-filters', 'desktop-reset-filters'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', () => this.resetAllFilters());
        });

        // Showy Random Archetype triggers (Desktop Banner, Mobile Topbar, Shared Drawer)
        const deskRandom = document.getElementById('desktop-random-btn');
        const mobRandom = document.getElementById('mobile-random-btn');
        const drawerRandom = document.getElementById('drawer-random-btn');

        if (deskRandom) deskRandom.addEventListener('click', () => this.summonRandomArchetype());
        if (mobRandom) mobRandom.addEventListener('click', () => this.summonRandomArchetype());
        if (drawerRandom) {
            drawerRandom.addEventListener('click', () => {
                this.closeSiteDrawer();
                setTimeout(() => this.summonRandomArchetype(), 180);
            });
        }

        this.setupInfiniteScroll();

        // Persist scroll/filter state & record recently viewed deck when clicking any archetype link
        document.addEventListener('click', (e) => {
            const link = e.target.closest('a[href$=".html"], a[href*=".html#"]');
            if (!link) return;

            this.saveScrollPosition();
            this.saveAlphabetFilter(this.alphabetFilter);
            this.saveSearchQuery(this.searchQuery);
            this.saveQuickFilter(this.quickFilter);
            this.saveCategoryFilter(this.categoryFilter);
            this.saveSortBy(this.sortBy);

            const rawHref = (link.getAttribute('href') || '').split('#')[0];
            const matched = this.findArchetypeByPath(rawHref);
            if (matched) {
                this.recordRecentView(matched.name);
            }
        });
    }

    setupOverlays() {
        const mobMenuBtn = document.getElementById('mobile-menu-btn');
        const deskMenuBtn = document.getElementById('desktop-menu-btn');
        const deskAccountBtn = document.getElementById('desktop-account-btn');

        const drawerOverlay = document.getElementById('site-drawer-overlay');
        const drawerBackdrop = document.getElementById('site-drawer-backdrop');
        const drawerPanel = document.getElementById('site-drawer-panel');
        const drawerClose = document.getElementById('site-drawer-close');

        this.openSiteDrawer = (focusAccount = false) => {
            if (!drawerOverlay || !drawerBackdrop || !drawerPanel) return;
            drawerOverlay.classList.remove('hidden');
            document.body.style.overflow = 'hidden';
            if (mobMenuBtn) mobMenuBtn.setAttribute('aria-expanded', 'true');
            if (deskMenuBtn) deskMenuBtn.setAttribute('aria-expanded', 'true');
            requestAnimationFrame(() => {
                drawerBackdrop.classList.remove('opacity-0');
                drawerPanel.classList.remove('translate-x-full');
                if (focusAccount) {
                    const acct = document.getElementById('drawer-account-section');
                    if (acct) acct.scrollIntoView({ behavior: 'smooth', block: 'end' });
                }
            });
        };

        this.closeSiteDrawer = () => {
            if (!drawerOverlay || !drawerBackdrop || !drawerPanel) return;
            drawerBackdrop.classList.add('opacity-0');
            drawerPanel.classList.add('translate-x-full');
            document.body.style.overflow = '';
            if (mobMenuBtn) mobMenuBtn.setAttribute('aria-expanded', 'false');
            if (deskMenuBtn) deskMenuBtn.setAttribute('aria-expanded', 'false');
            setTimeout(() => drawerOverlay.classList.add('hidden'), 240);
        };

        if (mobMenuBtn) mobMenuBtn.addEventListener('click', () => this.openSiteDrawer(false));
        if (deskMenuBtn) deskMenuBtn.addEventListener('click', () => this.openSiteDrawer(false));
        if (deskAccountBtn) deskAccountBtn.addEventListener('click', () => this.openSiteDrawer(true));
        if (drawerClose) drawerClose.addEventListener('click', () => this.closeSiteDrawer());
        if (drawerBackdrop) drawerBackdrop.addEventListener('click', () => this.closeSiteDrawer());

        // Mobile Summon Modal Backdrop
        const mobSummonBackdrop = document.getElementById('mobile-summon-backdrop');
        if (mobSummonBackdrop) {
            mobSummonBackdrop.addEventListener('click', () => this.dismissSummonPreview());
        }

        // Unified Mobile Sort & Filter Bottom Sheet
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

        document.querySelectorAll('[data-sheet-category]').forEach(catBtn => {
            catBtn.addEventListener('click', () => {
                this.handleSheetCategory(catBtn.dataset.sheetCategory);
            });
        });

        document.querySelectorAll('[data-sheet-view]').forEach(viewBtn => {
            viewBtn.addEventListener('click', () => {
                this.setMobileView(viewBtn.dataset.sheetView);
            });
        });

        document.querySelectorAll('[data-sort-option]').forEach(optBtn => {
            optBtn.addEventListener('click', () => {
                const selectedSort = optBtn.dataset.sortOption;
                this.handleSort(selectedSort);
                closeSortSheet();
            });
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (drawerOverlay && !drawerOverlay.classList.contains('hidden')) this.closeSiteDrawer();
                if (sortSheet && !sortSheet.classList.contains('hidden')) closeSortSheet();
                this.dismissSummonPreview();
            }
        });
    }

    // =========================================================================
    // Quiet Ambient Banner Dust Canvas (Auto-pauses off-screen, no mouse track)
    // =========================================================================
    initHeroCanvas() {
        const hero = document.getElementById('nexus-hero');
        const canvas = document.getElementById('hero-canvas');
        if (!hero || !canvas) return;

        const desktopMq = window.matchMedia('(min-width: 768px)');
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduceMotion) return;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        let width = 0;
        let height = 0;
        let heroVisible = true;
        let rafId = 0;

        const palette = ['#818cf8', '#cbd5e1', '#93c5fd', '#fcd34d'];
        const particles = Array.from({ length: 16 }, (_, i) => ({
            x: Math.random(),
            y: Math.random(),
            r: 0.9 + Math.random() * 1.3,
            vx: (Math.random() - 0.5) * 0.00018,
            vy: -0.00012 - Math.random() * 0.00022,
            phase: Math.random() * Math.PI * 2,
            color: palette[i % palette.length]
        }));

        const resize = () => {
            if (!desktopMq.matches) return;
            const rect = hero.getBoundingClientRect();
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            width = rect.width;
            height = rect.height;
            if (width > 0 && height > 0) {
                canvas.width = Math.max(1, Math.floor(width * dpr));
                canvas.height = Math.max(1, Math.floor(height * dpr));
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            }
        };

        const draw = (now) => {
            if (!desktopMq.matches) {
                rafId = 0;
                return;
            }
            if (heroVisible && !document.hidden && width > 0 && height > 0) {
                ctx.clearRect(0, 0, width, height);

                for (const p of particles) {
                    p.x += p.vx;
                    p.y += p.vy;
                    if (p.y < -0.05) { p.y = 1.05; p.x = Math.random(); }
                    if (p.x < -0.05) p.x = 1.05;
                    if (p.x > 1.05) p.x = -0.05;
                    ctx.globalAlpha = 0.22 + 0.2 * Math.sin(now * 0.0012 + p.phase);
                    ctx.fillStyle = p.color;
                    ctx.beginPath();
                    ctx.arc(p.x * width, p.y * height, p.r, 0, Math.PI * 2);
                    ctx.fill();
                }
                ctx.globalAlpha = 1;
            }
            rafId = requestAnimationFrame(draw);
        };

        const startOrStop = () => {
            if (desktopMq.matches) {
                resize();
                if (!rafId) rafId = requestAnimationFrame(draw);
            } else if (rafId) {
                cancelAnimationFrame(rafId);
                rafId = 0;
            }
        };

        window.addEventListener('resize', resize, { passive: true });
        desktopMq.addEventListener('change', startOrStop);

        const io = new IntersectionObserver((entries) => {
            heroVisible = entries[0]?.isIntersecting ?? true;
            if (heroVisible && width === 0 && desktopMq.matches) resize();
        }, { threshold: 0.05 });
        io.observe(hero);

        startOrStop();
    }

    // =========================================================================
    // Showy 3D-Flipping Random Archetype Summon & Preview
    // =========================================================================
    summonRandomArchetype() {
        if (!Array.isArray(this.archetypes) || this.archetypes.length === 0) return;

        const pool = this.archetypes.length > 1
            ? this.archetypes.filter(a => a.name !== this.lastSummonedName)
            : this.archetypes;
        const pick = pool[Math.floor(Math.random() * pool.length)] || this.archetypes[0];
        this.lastSummonedName = pick.name;

        const firstYear = pick.firstReleaseDate ? pick.firstReleaseDate.slice(0, 4) : '';
        const latestYear = pick.latestReleaseDate ? pick.latestReleaseDate.slice(0, 4) : '';
        const catLabel = pick.fromAPI ? 'Archetype' : 'Series';
        const metaText = firstYear && latestYear
            ? `${catLabel} \u00b7 ${firstYear === latestYear ? firstYear : `${firstYear}\u2013${latestYear}`}`
            : catLabel;

        const isDesktop = window.innerWidth >= 768;

        if (isDesktop) {
            const hero = document.getElementById('nexus-hero');
            const defaultStage = document.getElementById('hero-default-stage');
            const summonStage = document.getElementById('hero-summon-stage');
            if (!hero || !defaultStage || !summonStage) return;

            const heroRect = hero.getBoundingClientRect();
            if (heroRect.top < -40) {
                hero.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }

            // Trigger gold/indigo summoning ring flare!
            hero.classList.remove('summon-burst');
            void hero.offsetWidth;
            hero.classList.add('summon-burst');
            clearTimeout(this._burstTimer);
            this._burstTimer = setTimeout(() => hero.classList.remove('summon-burst'), 700);

            defaultStage.classList.add('hidden');
            summonStage.classList.remove('hidden');

            summonStage.innerHTML = `
                <div class="summon-preview-card px-4 py-3 rounded-2xl bg-gray-950/90 border border-amber-400/55 shadow-2xl backdrop-blur-md flex items-center gap-4 text-left">
                    <div class="summon-emblem w-14 h-14 rounded-full bg-[#111827] border-2 border-amber-400/80 p-1.5 shrink-0"
                         style="box-shadow: 0 0 16px rgba(251, 191, 36, 0.3);">
                        ${this.renderEmblemMarkup(pick, 'sum-desk')}
                    </div>
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-2">
                            <span class="text-sm font-extrabold text-white truncate">${this.escapeHtml(pick.name)}</span>
                            <span class="text-xs font-semibold text-amber-300 shrink-0">${this.escapeHtml(metaText)}</span>
                        </div>
                        <p class="text-xs text-gray-300 mt-0.5 leading-snug">${this.escapeHtml(pick.description)}</p>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        <a href="${this.escapeHtml(pick.filepath)}"
                           class="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold no-underline transition-colors">
                            Open Guide &rarr;
                        </a>
                        <button type="button" data-summon-again
                            class="px-2.5 py-2 rounded-xl bg-gray-800 hover:bg-gray-700 border border-gray-600 text-amber-300 text-xs font-bold transition-colors flex items-center gap-1">
                            <span>Spin</span>
                            <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/></svg>
                        </button>
                        <button type="button" data-summon-close title="Dismiss" aria-label="Dismiss summoned archetype"
                            class="w-7 h-7 rounded-lg text-gray-400 hover:text-white hover:bg-gray-800 flex items-center justify-center text-sm">
                            &times;
                        </button>
                    </div>
                </div>
            `;

            summonStage.querySelector('[data-summon-again]')?.addEventListener('click', () => this.summonRandomArchetype());
            summonStage.querySelector('[data-summon-close]')?.addEventListener('click', () => this.dismissSummonPreview());
        } else {
            // Mobile Showy Summon Card Overlay
            const overlay = document.getElementById('mobile-summon-overlay');
            const stage = document.getElementById('mobile-summon-stage');
            if (!overlay || !stage) return;

            overlay.classList.remove('hidden');
            document.body.style.overflow = 'hidden';

            stage.innerHTML = `
                <div class="summon-preview-card p-5 rounded-2xl bg-[#0f172a] border border-amber-400/55 shadow-2xl text-center relative">
                    <button type="button" data-summon-close aria-label="Close"
                        class="absolute top-3 right-3 w-8 h-8 rounded-lg bg-gray-800/80 text-gray-300 hover:text-white flex items-center justify-center text-base">
                        &times;
                    </button>
                    <div class="summon-emblem w-20 h-20 rounded-full bg-[#111827] border-2 border-amber-400/85 p-2.5 mx-auto mb-3"
                         style="box-shadow: 0 0 22px rgba(251, 191, 36, 0.35);">
                        ${this.renderEmblemMarkup(pick, 'sum-mob')}
                    </div>
                    <div class="text-base font-extrabold text-white">${this.escapeHtml(pick.name)}</div>
                    <div class="text-xs font-semibold text-amber-300 mt-0.5 mb-2">${this.escapeHtml(metaText)}</div>
                    <p class="text-xs text-gray-300 leading-relaxed mb-4">${this.escapeHtml(pick.description)}</p>
                    <div class="grid grid-cols-2 gap-2">
                        <button type="button" data-summon-again
                            class="py-2.5 px-3 rounded-xl bg-gray-800 hover:bg-gray-700 border border-gray-600 text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5">
                            <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/></svg>
                            <span>Spin Again</span>
                        </button>
                        <a href="${this.escapeHtml(pick.filepath)}"
                           class="py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold no-underline flex items-center justify-center">
                            Open Guide &rarr;
                        </a>
                    </div>
                </div>
            `;

            stage.querySelector('[data-summon-again]')?.addEventListener('click', () => this.summonRandomArchetype());
            stage.querySelector('[data-summon-close]')?.addEventListener('click', () => this.dismissSummonPreview());
        }
    }

    dismissSummonPreview() {
        const summonStage = document.getElementById('hero-summon-stage');
        const defaultStage = document.getElementById('hero-default-stage');
        if (summonStage && !summonStage.classList.contains('hidden')) {
            summonStage.classList.add('hidden');
            if (defaultStage) defaultStage.classList.remove('hidden');
        }

        const mobOverlay = document.getElementById('mobile-summon-overlay');
        if (mobOverlay && !mobOverlay.classList.contains('hidden')) {
            mobOverlay.classList.add('hidden');
            document.body.style.overflow = '';
        }
    }

    // =========================================================================
    // Updates Bar + Context-Driven Floating Banner Cards
    // =========================================================================
    async loadSiteUpdates() {
        const cacheKey = 'site-updates-session-cache';
        try {
            const cached = sessionStorage.getItem(cacheKey);
            if (cached) {
                this.siteUpdates = JSON.parse(cached);
                return;
            }
        } catch (e) { }

        try {
            const resp = await fetch('assets/data/updates.json');
            if (!resp.ok) return;
            const json = await resp.json();
            this.siteUpdates = Array.isArray(json.updates) ? json.updates : [];
            try {
                sessionStorage.setItem(cacheKey, JSON.stringify(this.siteUpdates.slice(0, 15)));
            } catch (e) { }
        } catch (e) {
            console.warn('[ArchetypeLoader] updates.json unavailable', e);
        }
    }

    findArchetypeByPath(rawPath) {
        if (!rawPath) return null;
        let decoded = rawPath;
        try { decoded = decodeURIComponent(rawPath); } catch (e) { }
        const clean = decoded.replace(/^\.\//, '').toLowerCase();
        return this.archetypes.find(a => {
            let ap = a.filepath || '';
            try { ap = decodeURIComponent(ap); } catch (e) { }
            return ap.replace(/^\.\//, '').toLowerCase() === clean;
        }) || null;
    }

    matchUpdateToArchetype(updateItem) {
        if (!updateItem) return null;
        if (updateItem.link) {
            const byLink = this.findArchetypeByPath(updateItem.link);
            if (byLink) return byLink;
        }
        if (updateItem.title) {
            const prefix = updateItem.title.split(/\s+-\s+/)[0].trim().toLowerCase();
            if (prefix) {
                const byTitle = this.archetypes.find(a => a.name.toLowerCase() === prefix);
                if (byTitle) return byTitle;
            }
        }
        return null;
    }

    formatShortDate(dateStr) {
        if (!dateStr) return '';
        const parts = dateStr.split('-');
        if (parts.length !== 3) return dateStr;
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const m = parseInt(parts[1], 10) - 1;
        const d = parseInt(parts[2], 10);
        if (m < 0 || m > 11 || isNaN(d)) return dateStr;
        return `${months[m]} ${d}`;
    }

    getMatchedUpdateEntries(limit = 3) {
        const seen = new Set();
        const matched = [];
        for (const u of this.siteUpdates) {
            if (u.type !== 'new_content' && u.type !== 'update') continue;
            const arch = this.matchUpdateToArchetype(u);
            if (arch && !seen.has(arch.name)) {
                seen.add(arch.name);
                matched.push({ update: u, archetype: arch });
                if (matched.length >= limit) break;
            }
        }
        return matched;
    }

    renderHeroUpdatesBar() {
        const container = document.getElementById('hero-updates-links');
        if (!container) return;

        const entries = this.getMatchedUpdateEntries(3);
        if (entries.length === 0) {
            const fallback = this.archetypes
                .filter(a => a.latestReleaseDate)
                .sort((a, b) => b.latestReleaseDate.localeCompare(a.latestReleaseDate))
                .slice(0, 3);
            if (fallback.length === 0) return;

            container.innerHTML = '';
            const label = document.createElement('span');
            label.textContent = 'Newest support:';
            container.appendChild(label);

            fallback.forEach((arch, idx) => {
                if (idx > 0) {
                    const sep = document.createElement('span');
                    sep.className = 'text-gray-600';
                    sep.textContent = '\u00b7';
                    container.appendChild(sep);
                }
                const a = document.createElement('a');
                a.href = arch.filepath;
                a.className = 'text-gray-200 hover:text-white font-semibold underline decoration-gray-600 hover:decoration-gray-300 underline-offset-2';
                a.textContent = arch.name;
                container.appendChild(a);
            });
            return;
        }

        const newestDate = this.formatShortDate(entries[0].update.date);
        const verb = entries[0].update.type === 'new_content' ? 'Added' : 'Updated';

        container.innerHTML = '';
        const prefixSpan = document.createElement('span');
        prefixSpan.textContent = newestDate ? `${verb} ${newestDate}:` : 'Latest guides:';
        container.appendChild(prefixSpan);

        entries.forEach(({ archetype }, idx) => {
            if (idx > 0) {
                const sep = document.createElement('span');
                sep.className = 'text-gray-600';
                sep.textContent = '\u00b7';
                container.appendChild(sep);
            }
            const a = document.createElement('a');
            a.href = archetype.filepath;
            a.className = 'text-gray-200 hover:text-white font-semibold underline decoration-gray-600 hover:decoration-gray-300 underline-offset-2';
            a.textContent = archetype.name;
            container.appendChild(a);
        });
    }

    recordRecentView(archetypeName) {
        if (!archetypeName) return;
        try {
            const existing = JSON.parse(localStorage.getItem(this.recentViewsKey) || '[]');
            const next = [archetypeName, ...existing.filter(n => n !== archetypeName)].slice(0, 5);
            localStorage.setItem(this.recentViewsKey, JSON.stringify(next));
        } catch (e) { }
    }

    getRecentViews() {
        try {
            const list = JSON.parse(localStorage.getItem(this.recentViewsKey) || '[]');
            return Array.isArray(list) ? list : [];
        } catch (e) {
            return [];
        }
    }

    async fetchPersonalRightWingItems(excludeNames) {
        const items = [];
        const used = new Set(excludeNames);

        const pushUnique = (arch, note, glint) => {
            if (!arch || used.has(arch.name) || items.length >= 3) return;
            used.add(arch.name);
            items.push({ arch, note, glint });
        };

        // 1. If signed in, pull Favorite + Followed archetypes from Supabase
        try {
            const session = await window.Auth?.getSession?.();
            if (session && window.Auth) {
                const profile = await window.Auth.getProfile().catch(() => null);
                const favName = profile?.favorite?.archetypename;
                if (favName) {
                    const favArch = this.archetypes.find(a => a.name.toLowerCase() === favName.toLowerCase());
                    pushUnique(favArch, 'Favorite', '#fbbf24');
                }

                const client = window.Auth._getClient?.();
                if (client && items.length < 3) {
                    const { data } = await client
                        .from('followedarchetypes')
                        .select('archetypes ( archetypename )')
                        .eq('userid', session.user.id)
                        .order('createdat', { ascending: false })
                        .limit(5);

                    if (Array.isArray(data)) {
                        for (const row of data) {
                            const fName = row?.archetypes?.archetypename;
                            if (!fName) continue;
                            const fArch = this.archetypes.find(a => a.name.toLowerCase() === fName.toLowerCase());
                            pushUnique(fArch, 'Following', '#fbbf24');
                        }
                    }
                }
            }
        } catch (e) { }

        // 2. Fill from localStorage Recently Viewed
        if (items.length < 3) {
            const recentNames = this.getRecentViews();
            for (const rName of recentNames) {
                const rArch = this.archetypes.find(a => a.name === rName);
                pushUnique(rArch, 'Recently viewed', '#38bdf8');
                if (items.length >= 2) break;
            }
        }

        // 3. Fill remaining slots with classic Legacy Revivals (released <= 2016 with newest support)
        if (items.length < 3) {
            const revivals = this.archetypes
                .filter(a => a.firstReleaseDate && a.firstReleaseDate <= '2016-12-31' && a.latestReleaseDate)
                .sort((a, b) => b.latestReleaseDate.localeCompare(a.latestReleaseDate));

            for (const rev of revivals) {
                const y1 = rev.firstReleaseDate.slice(0, 4);
                const y2 = rev.latestReleaseDate.slice(0, 4);
                pushUnique(rev, `${y1} \u00b7 new ${y2}`, '#a78bfa');
                if (items.length >= 3) break;
            }
        }

        // 4. Final safety fallback if dates weren't available
        if (items.length < 3) {
            for (const a of this.archetypes) {
                pushUnique(a, a.fromAPI ? 'Archetype' : 'Series', '#a78bfa');
                if (items.length >= 3) break;
            }
        }

        return items;
    }

    async refreshBannerCards() {
        if (!window.matchMedia('(min-width: 768px)').matches) return;
        const container = document.getElementById('hero-holo-cards');
        if (!container || this.archetypes.length === 0) return;

        // Left Wing: 3 newest guides from updates.json (fallback to newest latestReleaseDate)
        const leftItems = [];
        const usedNames = new Set();

        for (const { update, archetype } of this.getMatchedUpdateEntries(3)) {
            usedNames.add(archetype.name);
            const shortDate = this.formatShortDate(update.date);
            const verb = update.type === 'new_content' ? 'Added' : 'Updated';
            leftItems.push({
                arch: archetype,
                note: shortDate ? `${verb} ${shortDate}` : verb,
                glint: '#34d399'
            });
        }

        if (leftItems.length < 3) {
            const newest = this.archetypes
                .filter(a => a.latestReleaseDate && !usedNames.has(a.name))
                .sort((a, b) => b.latestReleaseDate.localeCompare(a.latestReleaseDate));
            for (const a of newest) {
                if (leftItems.length >= 3) break;
                usedNames.add(a.name);
                leftItems.push({
                    arch: a,
                    note: `Support ${a.latestReleaseDate.slice(0, 4)}`,
                    glint: '#34d399'
                });
            }
        }

        if (leftItems.length < 3) {
            for (const a of this.archetypes) {
                if (leftItems.length >= 3) break;
                if (usedNames.has(a.name)) continue;
                usedNames.add(a.name);
                leftItems.push({ arch: a, note: 'Featured', glint: '#34d399' });
            }
        }

        const rightItems = await this.fetchPersonalRightWingItems(usedNames);

        const leftPositions = [
            { left: '4.5%', top: '34%', rot: '-8deg', scale: 0.98, dur: '10.5s', delay: '0s', foilDelay: '0.5s', opacity: 0.94 },
            { left: '13.5%', top: '44%', rot: '6deg', scale: 0.84, dur: '12s', delay: '-3.5s', foilDelay: '3.2s', opacity: 0.74 },
            { left: '21%', top: '18%', rot: '-5deg', scale: 0.72, dur: '13.5s', delay: '-6s', foilDelay: '6.1s', opacity: 0.52 }
        ];

        const rightPositions = [
            { right: '4.5%', top: '34%', rot: '8deg', scale: 0.98, dur: '11s', delay: '-1.8s', foilDelay: '1.8s', opacity: 0.94 },
            { right: '13.5%', top: '44%', rot: '-6deg', scale: 0.84, dur: '12.4s', delay: '-4.8s', foilDelay: '4.8s', opacity: 0.74 },
            { right: '21%', top: '18%', rot: '5deg', scale: 0.72, dur: '13.8s', delay: '-7.2s', foilDelay: '7.5s', opacity: 0.52 }
        ];

        const allSlots = [
            ...leftItems.slice(0, 3).map((item, i) => ({ ...item, ...leftPositions[i] })),
            ...rightItems.slice(0, 3).map((item, i) => ({ ...item, ...rightPositions[i] }))
        ];

        container.innerHTML = allSlots.map((s, idx) => {
            const posStyle = [
                s.left ? `left:${s.left}` : '',
                s.right ? `right:${s.right}` : '',
                `top:${s.top}`,
                `opacity:${s.opacity}`,
                `transform:scale(${s.scale})`
            ].filter(Boolean).join(';');

            return `
                <div class="holo-card-slot" style="${posStyle}">
                    <a href="${this.escapeHtml(s.arch.filepath)}"
                       class="holo-card"
                       style="--rot:${s.rot}; --dur:${s.dur}; --delay:${s.delay}; --foil-delay:${s.foilDelay};"
                       aria-label="${this.escapeHtml(s.arch.name)} (${this.escapeHtml(s.note)})">
                        <span class="holo-glint" style="background:${s.glint};"></span>
                        <div class="holo-card-art">
                            <img src="${this.escapeHtml(this.getIconSrc(s.arch))}" alt="" width="40" height="40" decoding="async">
                        </div>
                        <div class="holo-card-lines">
                            <span></span>
                            <span></span>
                        </div>
                    </a>
                    <div class="holo-popover">
                        <div class="text-xs font-semibold text-white">${this.escapeHtml(s.arch.name)}</div>
                        <div class="text-xs text-gray-400">${this.escapeHtml(s.note)}</div>
                    </div>
                </div>
            `;
        }).join('');
    }

    // =========================================================================
    // Core Data Loading & Filtering
    // =========================================================================
    async loadArchetypes() {
        try {
            if (Array.isArray(window.ARCHETYPES_INDEX) && window.ARCHETYPES_INDEX.length > 0) {
                this.archetypes = window.ARCHETYPES_INDEX;
                return;
            }
            if (typeof archetypes !== 'undefined' && Array.isArray(archetypes)) {
                this.archetypes = archetypes;
                return;
            }

            this.showLoading();

            return new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = 'assets/js/archetypes-index.js';
                script.defer = true;

                script.onload = () => {
                    if (Array.isArray(window.ARCHETYPES_INDEX)) {
                        this.archetypes = window.ARCHETYPES_INDEX;
                        resolve();
                    } else if (typeof archetypes !== 'undefined' && Array.isArray(archetypes)) {
                        this.archetypes = archetypes;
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

    applyCachedMetadataSync() {
        try {
            const cachedDatesRaw = localStorage.getItem('archetype-dates-cache');
            if (cachedDatesRaw) {
                const datesMap = new Map(JSON.parse(cachedDatesRaw));
                for (const a of this.archetypes) {
                    const d = datesMap.get(a.name.toLowerCase());
                    if (d && !a.firstReleaseDate) {
                        a.firstReleaseDate = d.earliest;
                        a.latestReleaseDate = d.latest;
                    } else if (d && d.latest && (!a.latestReleaseDate || d.latest > a.latestReleaseDate)) {
                        a.latestReleaseDate = d.latest;
                    }
                }
            }
        } catch (e) { }

        try {
            const cachedNamesRaw = localStorage.getItem('official-archetypes-cache');
            if (cachedNamesRaw) {
                this.officialArchetypes = new Set(JSON.parse(cachedNamesRaw));
                this.applyCategories();
            }
        } catch (e) { }
    }

    async refreshMetadataInBackground() {
        const now = Date.now();
        const datesExpiry = parseInt(localStorage.getItem('archetype-dates-cache-expiry') || '0', 10);
        if (now >= datesExpiry) {
            const archetypeDates = await this.fetchArchetypeDatesFromSupabase();
            if (archetypeDates && archetypeDates.size > 0) {
                try {
                    localStorage.setItem('archetype-dates-cache', JSON.stringify([...archetypeDates]));
                    localStorage.setItem('archetype-dates-cache-expiry', String(now + 12 * 60 * 60 * 1000));
                } catch (e) { }
            }
        }

        const officialExpiry = parseInt(localStorage.getItem('official-archetypes-cache-expiry') || '0', 10);
        if (now >= officialExpiry) {
            await this.loadOfficialArchetypeNames();
        }
    }

    normalizeArchetypeName(name) {
        return name.replace(/-/g, '');
    }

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

        if (matchesTodayWindow.length < 4) {
            // Counts back from the newest release that is out; one still to come would shorten the window
            const today = new Date().toISOString().split('T')[0];
            const allLatest = this.archetypes
                .map(a => a.latestReleaseDate)
                .filter(date => date && date <= today)
                .sort();
            if (allLatest.length > 0) {
                const maxDate = new Date(allLatest[allLatest.length - 1]);
                maxDate.setMonth(maxDate.getMonth() - 6);
                cutoff = maxDate.toISOString().split('T')[0];
            }
        }
        this.recentCutoffStr = cutoff;
    }

    // Tournament results are in (or there are none): draws the "Topping now" section, or takes it and its filters away
    applyTopping(data) {
        const byName = new Map(this.archetypes.map(a => [a.name, a]));
        const decks = data ? data.decks.filter(d => byName.has(d.name)) : [];

        if (!decks.length) {
            document.querySelectorAll('[data-topping]').forEach(part => part.remove());
            if (this.quickFilter === 'topping') this.quickFilter = 'all';
            if (this.sortBy === 'tops') this.sortBy = 'az';
            this._sortBeforeTopping = null;
            return false;
        }

        this.tops = new Map(decks.map((deck, rank) => [deck.name, { ...deck, rank }]));
        window.ToppingNow.render({ ...data, decks, winners: data.winners.filter(w => byName.has(w.name)) }, {
            find: name => byName.get(name),
            iconSrc: archetype => this.getIconSrc(archetype),
            onSeeAll: () => this.seeAllTopping()
        });
        return true;
    }

    // "Topping now" lists the most tops first. Leaving it puts back the order from before, unless another was picked.
    syncToppingSort(on) {
        if (on && this.sortBy !== 'tops') {
            this._sortBeforeTopping = this._autoSortedRecent ? 'az' : this.sortBy;
            this._autoSortedRecent = false;
            this.sortBy = 'tops';
            this.saveSortBy(this.sortBy);
        } else if (!on) {
            if (this._sortBeforeTopping && this.sortBy === 'tops') {
                this.sortBy = this._sortBeforeTopping;
                this.saveSortBy(this.sortBy);
            }
            this._sortBeforeTopping = null;
        }
    }

    // The section's "See all" button: every deck with a recent top, whatever was searched or filtered before
    seeAllTopping() {
        this.clearSearchQuery();
        this.clearAlphabetFilter();
        this.syncSearchClearButton();
        this.mobileAzOpen = false;
        this.setQuickFilter('topping');

        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const browser = document.getElementById('archetype-browser');
        if (browser) browser.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    }

    hasRecentSupport(archetype) {
        if (!archetype.latestReleaseDate || !this.recentCutoffStr) return false;
        return archetype.latestReleaseDate >= this.recentCutoffStr;
    }

    scopeSvgIds(svgMarkup, prefix) {
        if (!svgMarkup) return '';
        return svgMarkup
            .replace(/id="([^"]+)"/g, (_, id) => `id="${prefix}-${id}"`)
            .replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${prefix}-${id})`);
    }

    getIconSrc(archetype) {
        if (!archetype) return '';
        if (archetype.iconPath) return archetype.iconPath;
        return this.getStaticIconDataUrl(archetype);
    }

    renderEmblemMarkup(archetype, svgPrefix) {
        if (!archetype) return '';
        if (archetype.icon) {
            return this.scopeSvgIds(archetype.icon, svgPrefix);
        }
        const src = this.getIconSrc(archetype);
        return src ? `<img src="${this.escapeHtml(src)}" alt="" width="80" height="80" decoding="async">` : '';
    }

    getStaticIconDataUrl(archetype) {
        if (!archetype || !archetype.icon) return '';
        if (archetype._staticIconUrl) return archetype._staticIconUrl;

        let svg = archetype.icon
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/(<[a-zA-Z0-9]+\b[^>]*?\bopacity=")0("[^>]*?>\s*<animate\b[^>]*?\battributeName="opacity")/gi, '$10.75$2')
            .replace(/<animate(?:Transform|Motion)?\b[\s\S]*?(?:\/>|<\/animate(?:Transform|Motion)?>)/gi, '')
            .replace(/<set\b[\s\S]*?(?:\/>|<\/set>)/gi, '')
            .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
            .replace(/\s{2,}/g, ' ')
            .trim();

        if (!/xmlns=/.test(svg)) {
            svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
        }

        archetype._staticIconUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        return archetype._staticIconUrl;
    }

    updateNewestSupportFooterLink() {
        const link = document.getElementById('newest-support-link');
        const nameSpan = document.getElementById('newest-support-name');
        if (!link || !nameSpan || !this.archetypes.length) return;

        let newest = null;
        for (const a of this.archetypes) {
            if (a.latestReleaseDate && (!newest || a.latestReleaseDate > newest.latestReleaseDate)) {
                newest = a;
            }
        }
        if (newest) {
            link.href = newest.filepath;
            nameSpan.textContent = newest.name;
        }
    }

    escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    getSupabaseClient() {
        if (this.supabaseClient) return this.supabaseClient;

        const config = window.SUPABASE_CONFIG;
        if (!config?.url || !config?.anonKey) return null;
        if (typeof supabase === 'undefined' || !supabase.createClient) return null;

        try {
            this.supabaseClient = supabase.createClient(config.url, config.anonKey);
            return this.supabaseClient;
        } catch (error) {
            console.error('[ArchetypeLoader] Failed to initialize Supabase:', error);
            return null;
        }
    }

    async fetchArchetypeDatesFromSupabase() {
        const client = this.getSupabaseClient();
        if (!client) return null;

        try {
            const { data, error } = await client.rpc('get_archetype_dates');
            if (error || !data || data.length === 0) return null;

            const archetypeDates = new Map();

            // Announced cards keep their real date, as in archetypes-index.js
            for (const row of data) {
                if (!row.archetype_name) continue;

                archetypeDates.set(row.archetype_name.toLowerCase(), {
                    earliest: row.first_release,
                    latest: row.latest_release
                });
            }

            return archetypeDates;
        } catch (error) {
            console.error('[ArchetypeLoader] Supabase fetch error:', error);
            return null;
        }
    }

    filterAndSort() {
        const q = this.searchQuery.toLowerCase();
        let filtered = this.archetypes.filter(archetype => {
            const matchesSearch = !q || archetype.name.toLowerCase().includes(q);
            const matchesAlphabet = this.alphabetFilter === 'all' ||
                archetype.name.toLowerCase().startsWith(this.alphabetFilter.toLowerCase());
            const matchesCategory = this.categoryFilter === 'all' ||
                (this.categoryFilter === 'archetypes' && archetype.fromAPI) ||
                (this.categoryFilter === 'series' && !archetype.fromAPI);
            const matchesRecent = this.quickFilter !== 'recent' || this.hasRecentSupport(archetype);
            const matchesTopping = this.quickFilter !== 'topping' || this.tops.has(archetype.name);
            return matchesSearch && matchesAlphabet && matchesCategory && matchesRecent && matchesTopping;
        });

        if (this.sortBy === 'az') {
            filtered.sort((a, b) => a.name.localeCompare(b.name));
        } else if (this.sortBy === 'za') {
            filtered.sort((a, b) => b.name.localeCompare(a.name));
        } else if (this.sortBy === 'tops') {
            // Decks without a recent top follow, by name
            const rank = a => (this.tops.has(a.name) ? this.tops.get(a.name).rank : Infinity);
            filtered.sort((a, b) => (rank(a) === rank(b) ? a.name.localeCompare(b.name) : rank(a) - rank(b)));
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
        this.updateAlphabetButtons();
    }

    compareDates(dateA, dateB, ascending) {
        if (!dateA && !dateB) return 0;
        if (!dateA) return 1;
        if (!dateB) return -1;
        const comparison = dateA.localeCompare(dateB);
        return ascending ? comparison : -comparison;
    }

    displayArchetypes(reset = true) {
        if (this._chunkRaf) {
            cancelAnimationFrame(this._chunkRaf);
            this._chunkRaf = 0;
        }

        const grid = document.getElementById('archetype-grid');
        const loadMoreContainer = document.getElementById('load-more-container');
        if (!grid) return;

        if (reset) {
            this.renderedCount = 0;
            grid.textContent = '';
        }

        const total = this.displayedArchetypes.length;
        if (total === 0) {
            grid.innerHTML = `
                <div class="col-span-full py-12 text-center space-y-3">
                    <p class="text-sm md:text-base text-gray-400">No matching archetypes found.</p>
                    <button type="button" data-empty-reset class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors">
                        Reset filters
                    </button>
                </div>
            `;
            grid.querySelector('[data-empty-reset]')?.addEventListener('click', () => this.resetAllFilters());
            if (loadMoreContainer) loadMoreContainer.classList.add('hidden');
            grid.classList.remove('hidden');
            this.updateCounter();
            return;
        }

        // Render the initial above-the-fold slice immediately on Frame 1 (<1.5ms)
        this.appendCardSlice(this.initialBatchSize);
        grid.classList.remove('hidden');
        if (loadMoreContainer) loadMoreContainer.classList.add('hidden');

        // Stream remaining cards across the next 2-3 rAF frames so the entire catalog
        // is ready for uninterrupted native OS fling-scrolling without mid-scroll DOM walls
        const streamNext = () => {
            this._chunkRaf = 0;
            if (this.renderedCount >= this.displayedArchetypes.length) return;
            this.appendCardSlice(this.streamBatchSize);
            if (this.renderedCount < this.displayedArchetypes.length) {
                this._chunkRaf = requestAnimationFrame(streamNext);
            }
        };

        if (this.renderedCount < total) {
            this._chunkRaf = requestAnimationFrame(streamNext);
        }
    }

    appendCardSlice(count) {
        const grid = document.getElementById('archetype-grid');
        if (!grid) return;
        const start = this.renderedCount;
        const end = Math.min(start + count, this.displayedArchetypes.length);
        if (start >= end) return;

        const fragment = document.createDocumentFragment();
        for (let i = start; i < end; i++) {
            fragment.appendChild(this.createArchetypeCard(this.displayedArchetypes[i], i));
        }
        grid.appendChild(fragment);
        this.renderedCount = end;
        this.updateCounter();
    }

    flushRemainingCards() {
        if (this._chunkRaf) {
            cancelAnimationFrame(this._chunkRaf);
            this._chunkRaf = 0;
        }
        if (this.renderedCount < this.displayedArchetypes.length) {
            this.appendCardSlice(this.displayedArchetypes.length - this.renderedCount);
        }
    }

    createArchetypeCard(archetype, index) {
        const card = document.createElement('a');
        card.href = archetype.filepath;
        card.className = 'card archetype-card no-underline';

        const recent = this.hasRecentSupport(archetype);
        const categoryLabel = archetype.fromAPI ? 'Archetype' : 'Series';
        const firstYear = archetype.firstReleaseDate ? archetype.firstReleaseDate.slice(0, 4) : '';
        const latestYear = archetype.latestReleaseDate ? archetype.latestReleaseDate.slice(0, 4) : '';
        // Its tournament tops stand in for its release years while the list is about them
        const topping = this.quickFilter === 'topping' || this.sortBy === 'tops' ? this.tops.get(archetype.name) : null;

        if (recent) {
            const recentDot = document.createElement('span');
            recentDot.className = 'card-recent-dot';
            recentDot.title = 'Recent Support';
            card.appendChild(recentDot);
        }

        const iconContainer = document.createElement('div');
        iconContainer.className = 'card-image';
        const iconSrc = this.getIconSrc(archetype);
        if (iconSrc) {
            const img = document.createElement('img');
            img.className = 'card-emblem-img';
            img.src = iconSrc;
            img.alt = '';
            img.width = 64;
            img.height = 64;
            if (index < 10) {
                img.loading = 'eager';
                if (index < 6) img.fetchPriority = 'high';
            } else {
                img.loading = 'lazy';
                img.decoding = 'async';
            }
            iconContainer.appendChild(img);
        }
        card.appendChild(iconContainer);

        const body = document.createElement('div');
        body.className = 'card-body';

        const titleRow = document.createElement('div');
        titleRow.className = 'card-title-row';

        const title = document.createElement('h2');
        title.className = 'card-title font-bold text-gray-100';
        title.textContent = archetype.name;
        titleRow.appendChild(title);

        if (topping || (recent && latestYear) || firstYear) {
            const yearInline = document.createElement('span');
            if (topping) {
                yearInline.className = 'card-year-inline text-gray-200 font-semibold';
                yearInline.textContent = window.ToppingNow.tops(topping);
            } else if (recent && latestYear) {
                yearInline.className = 'card-year-inline text-emerald-400 font-semibold';
                yearInline.textContent = `New ${latestYear}`;
            } else {
                yearInline.className = 'card-year-inline text-gray-500';
                yearInline.textContent = firstYear;
            }
            titleRow.appendChild(yearInline);
        }

        body.appendChild(titleRow);

        const meta = document.createElement('div');
        meta.className = `card-meta ${topping ? 'text-gray-200' : recent ? 'text-emerald-400' : 'text-gray-400'}`;
        if (topping) {
            meta.textContent = [window.ToppingNow.tops(topping), window.ToppingNow.wins(topping)].filter(Boolean).join(' \u00b7 ');
        } else if (recent && firstYear && latestYear) {
            meta.textContent = firstYear === latestYear
                ? `New ${latestYear}`
                : `${firstYear} \u00b7 New ${latestYear}`;
        } else if (firstYear && latestYear && firstYear !== latestYear) {
            meta.textContent = `${categoryLabel} \u00b7 ${firstYear}\u2013${latestYear}`;
        } else if (firstYear) {
            meta.textContent = `${categoryLabel} \u00b7 ${firstYear}`;
        } else {
            meta.textContent = categoryLabel;
        }
        body.appendChild(meta);

        const description = document.createElement('p');
        description.className = 'card-desc';
        description.textContent = archetype.description;
        body.appendChild(description);

        card.appendChild(body);

        return card;
    }

    setupInfiniteScroll() {
        // Full catalog streams right after initial paint; manual fallback if Load More clicked
    }

    loadMore() {
        this.flushRemainingCards();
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
        if (newSort === 'tops' && !this.tops) {
            this.toppingReady.then(ready => { if (ready) this.handleSort('tops'); });
            return;
        }
        this._autoSortedRecent = false;
        this._sortBeforeTopping = null;
        this.sortBy = newSort;
        this.saveSortBy(this.sortBy);
        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    handleQuickFilter(filterKey) {
        if (filterKey === 'topping' && !this.tops) {
            // Pressed before the results are in. If there are none, the button is gone by then.
            this.toppingReady.then(ready => { if (ready) this.handleQuickFilter('topping'); });
            return;
        }
        this.setQuickFilter(filterKey !== 'all' && this.quickFilter === filterKey ? 'all' : filterKey);
    }

    setQuickFilter(filterKey) {
        this.syncToppingSort(filterKey === 'topping');
        this.quickFilter = filterKey;
        this.categoryFilter = (filterKey === 'archetypes' || filterKey === 'series') ? filterKey : 'all';
        this.saveQuickFilter(this.quickFilter);
        this.saveCategoryFilter(this.categoryFilter);

        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    handleSheetCategory(cat) {
        const nextCat = ['archetypes', 'series'].includes(cat) ? cat : 'all';
        this.categoryFilter = nextCat;
        if (this.quickFilter !== 'recent' && this.quickFilter !== 'topping') {
            this.quickFilter = nextCat;
            this.saveQuickFilter(this.quickFilter);
        }
        this.saveCategoryFilter(this.categoryFilter);

        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
        this.syncSortSheetSelection();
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
        this.mobileAzOpen = false;
        this.syncToppingSort(false);
        if (this._autoSortedRecent && this.sortBy === 'latestDesc') {
            this.sortBy = 'az';
            this._autoSortedRecent = false;
            this.saveSortBy('az');
        }

        this.clearSearchQuery();
        this.clearAlphabetFilter();
        this.saveQuickFilter('all');
        this.saveCategoryFilter('all');
        this.syncSearchClearButton();

        this.filterAndSort();
        this.displayArchetypes(true);
        this.syncFilterUI();
    }

    setMobileView(view) {
        this.mobileView = view === 'tiles' ? 'tiles' : 'rows';
        const grid = document.getElementById('archetype-grid');
        if (grid) grid.setAttribute('data-mobile-view', this.mobileView);

        document.querySelectorAll('[data-sheet-view]').forEach(btn => {
            const active = btn.dataset.sheetView === this.mobileView;
            btn.className = active
                ? 'sheet-view-btn py-2 rounded-lg text-xs font-bold bg-indigo-600 text-white'
                : 'sheet-view-btn py-2 rounded-lg text-xs font-semibold text-gray-400 hover:text-white';
        });

        try {
            localStorage.setItem(this.mobileViewRestoreKey, this.mobileView);
        } catch (e) { }
    }

    restoreMobileView() {
        try {
            const saved = localStorage.getItem(this.mobileViewRestoreKey);
            if (saved === 'rows' || saved === 'tiles') {
                this.setMobileView(saved);
                return;
            }
        } catch (e) { }
        this.setMobileView('rows');
    }

    syncSearchClearButton() {
        const searchInput = document.getElementById('search-input');
        const clearBtn = document.getElementById('search-clear-btn');
        if (!searchInput || !clearBtn) return;
        clearBtn.classList.toggle('hidden', searchInput.value.trim() === '');
    }

    syncSortSheetSelection() {
        document.querySelectorAll('[data-sheet-category]').forEach(btn => {
            const active = btn.dataset.sheetCategory === this.categoryFilter;
            btn.className = active
                ? 'sheet-cat-btn py-2 rounded-lg text-xs font-bold bg-indigo-600 text-white'
                : 'sheet-cat-btn py-2 rounded-lg text-xs font-semibold text-gray-400 hover:text-white';
        });

        document.querySelectorAll('[data-sheet-view]').forEach(btn => {
            const active = btn.dataset.sheetView === this.mobileView;
            btn.className = active
                ? 'sheet-view-btn py-2 rounded-lg text-xs font-bold bg-indigo-600 text-white'
                : 'sheet-view-btn py-2 rounded-lg text-xs font-semibold text-gray-400 hover:text-white';
        });

        document.querySelectorAll('[data-sort-option]').forEach(btn => {
            const active = btn.dataset.sortOption === this.sortBy;
            btn.className = `mobile-sort-option w-full text-left px-3.5 py-2.5 rounded-xl flex items-center justify-between text-xs font-semibold transition-colors ${
                active
                    ? 'bg-indigo-600/20 text-white border border-indigo-400/50'
                    : 'text-gray-300 hover:bg-gray-800/70 border border-transparent'
            }`;
            const dot = btn.querySelector('.sort-dot');
            if (dot) {
                dot.className = active ? 'sort-dot w-2 h-2 rounded-full bg-indigo-400 shrink-0' : 'sort-dot';
            }
        });
    }

    syncFilterUI() {
        const sortSelect = document.getElementById('sort-by');
        if (sortSelect) sortSelect.value = this.sortBy;

        const mobileSortLabel = document.getElementById('mobile-sort-label');
        if (mobileSortLabel) {
            const baseLabel = this.mobileSortLabels[this.sortBy] || 'Name A\u2013Z';
            const catSuffix = this.categoryFilter === 'archetypes'
                ? ' \u00b7 Arch'
                : this.categoryFilter === 'series'
                    ? ' \u00b7 Series'
                    : '';
            mobileSortLabel.textContent = baseLabel + catSuffix;
        }

        // Clean Mobile Quiet Tabs (All · Topping · Recent · Collapsible A–Z)
        const mobTabAll = document.getElementById('mobile-tab-all');
        const mobTabTopping = document.getElementById('mobile-tab-topping');
        const mobTabRecent = document.getElementById('mobile-tab-recent');
        const mobTabAz = document.getElementById('mobile-tab-az');
        const mobTabAzLabel = document.getElementById('mobile-tab-az-label');
        const mobTabAzChevron = document.getElementById('mobile-tab-az-chevron');
        const mobAzTray = document.getElementById('mobile-az-tray');

        const allActive =
            this.quickFilter !== 'recent' &&
            this.quickFilter !== 'topping' &&
            this.alphabetFilter === 'all' &&
            this.categoryFilter === 'all';

        if (mobTabAll) {
            mobTabAll.className = allActive
                ? 'px-3 py-1 rounded-lg text-xs font-bold bg-indigo-600 text-white transition-colors'
                : 'px-3 py-1 rounded-lg text-xs font-medium text-gray-400 hover:text-white transition-colors';
        }

        if (mobTabTopping) {
            mobTabTopping.className = this.quickFilter === 'topping'
                ? 'px-3 py-1 rounded-lg text-xs font-bold bg-indigo-600 text-white transition-colors'
                : 'px-3 py-1 rounded-lg text-xs font-medium text-gray-400 hover:text-white transition-colors';
        }

        if (mobTabRecent) {
            mobTabRecent.className = this.quickFilter === 'recent'
                ? 'px-3 py-1 rounded-lg text-xs font-bold bg-emerald-600 text-white transition-colors'
                : 'px-3 py-1 rounded-lg text-xs font-medium text-gray-400 hover:text-white transition-colors';
        }

        const azActive = this.alphabetFilter !== 'all' || this.mobileAzOpen;
        if (mobTabAzLabel) {
            mobTabAzLabel.textContent = this.alphabetFilter !== 'all'
                ? `Letter: ${this.alphabetFilter.toUpperCase()}`
                : 'A\u2013Z';
        }
        if (mobTabAzChevron) {
            mobTabAzChevron.style.transform = this.mobileAzOpen ? 'rotate(180deg)' : 'rotate(0deg)';
        }
        if (mobTabAz) {
            mobTabAz.setAttribute('aria-expanded', this.mobileAzOpen ? 'true' : 'false');
            mobTabAz.className = azActive
                ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-gray-800 text-indigo-300 border border-indigo-400/40 flex items-center gap-1 transition-colors'
                : 'px-2.5 py-1 rounded-lg text-xs font-medium text-gray-400 hover:text-white flex items-center gap-1 transition-colors';
        }
        if (mobAzTray) {
            mobAzTray.classList.toggle('hidden', !this.mobileAzOpen);
        }

        document.querySelectorAll('[data-mobile-letter]').forEach(btn => {
            if (btn.classList.contains('disabled')) return;
            const active = btn.dataset.mobileLetter === this.alphabetFilter;
            btn.className = active
                ? 'mobile-az-btn h-8 rounded-lg text-xs font-bold bg-indigo-600 text-white'
                : 'mobile-az-btn h-8 rounded-lg text-xs font-semibold bg-gray-800/80 text-gray-200 hover:bg-gray-700';
        });

        // Desktop Quick Filter Pills
        document.querySelectorAll('[data-quick-filter]').forEach(chip => {
            const key = chip.dataset.quickFilter;
            const active = this.quickFilter === key;
            chip.classList.remove('active', 'active-recent');
            if (active) {
                chip.classList.add(key === 'recent' ? 'active-recent' : 'active');
            }
        });

        document.querySelectorAll('.alphabet-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.letter === this.alphabetFilter);
        });

        const hasFilter =
            this.searchQuery.trim() !== '' ||
            this.alphabetFilter !== 'all' ||
            this.quickFilter !== 'all' ||
            this.categoryFilter !== 'all';

        const deskReset = document.getElementById('desktop-reset-filters');
        if (deskReset) deskReset.classList.toggle('hidden', !hasFilter);

        const mobileFilterBar = document.getElementById('mobile-active-filter-bar');
        if (mobileFilterBar) {
            mobileFilterBar.classList.toggle('hidden', !hasFilter);
            mobileFilterBar.classList.toggle('flex', hasFilter);
        }

        this.syncSortSheetSelection();
    }

    updateDeckTotals() {
        const deskTotal = document.getElementById('desktop-deck-total');
        const searchInput = document.getElementById('search-input');
        const n = this.archetypes.length;
        if (n > 0) {
            if (deskTotal) deskTotal.textContent = `${n} archetypes & series`;
            if (searchInput) searchInput.placeholder = `Search ${n} archetypes...`;
        }
    }

    updateCounter() {
        const counter = document.getElementById('archetype-counter');
        const mobileCounter = document.getElementById('mobile-archetype-counter');
        const totalDisplayed = Math.min(this.renderedCount, this.displayedArchetypes.length);
        const totalMatches = this.displayedArchetypes.length;
        const totalAll = this.archetypes.length;

        const isFiltered =
            this.searchQuery.trim() !== '' ||
            this.alphabetFilter !== 'all' ||
            this.quickFilter !== 'all' ||
            this.categoryFilter !== 'all';

        const text = isFiltered
            ? `${totalMatches} of ${totalAll}`
            : (totalDisplayed > 0 && totalDisplayed < totalAll)
                ? `Showing ${totalDisplayed} of ${totalAll} decks`
                : `${totalAll} decks`;

        if (counter) counter.textContent = text;
        if (mobileCounter) {
            mobileCounter.textContent = `${totalMatches} matching ${totalMatches === 1 ? 'deck' : 'decks'}`;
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
        window.addEventListener('pagehide', () => {
            this.saveScrollPosition();
            this.saveAlphabetFilter(this.alphabetFilter);
        });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                this.saveScrollPosition();
            }
        });

        window.addEventListener('popstate', () => {
            this.restoreAlphabetFilter();
            this.restoreScrollPosition();
        });
    }

    saveScrollPosition() {
        const scrollY = window.scrollY || window.pageYOffset || 0;
        this.scrollPosition = scrollY;
        try {
            sessionStorage.setItem(this.scrollRestoreKey, String(Math.round(scrollY)));
        } catch (e) { }
    }

    restoreScrollPosition() {
        try {
            if (location.hash === '#topping-now') return; // a link to the section wins over the last visit
            const savedPosition = sessionStorage.getItem(this.scrollRestoreKey);
            if (!savedPosition) return;
            const scrollY = parseInt(savedPosition, 10);
            if (isNaN(scrollY) || scrollY <= 0) return;

            this.flushRemainingCards();
            window.scrollTo(0, scrollY);
        } catch (e) { }
    }

    updateAlphabetButtons() {
        const availableLetters = new Set();
        this.archetypes.forEach(archetype => {
            availableLetters.add(archetype.name.charAt(0).toLowerCase());
        });

        document.querySelectorAll('.alphabet-btn').forEach(btn => {
            const letter = btn.dataset.letter;
            if (letter === 'all') {
                btn.classList.remove('disabled');
                return;
            }
            btn.classList.toggle('disabled', !availableLetters.has(letter));
        });

        document.querySelectorAll('[data-mobile-letter]').forEach(btn => {
            const letter = btn.dataset.mobileLetter;
            const enabled = letter === 'all' || availableLetters.has(letter);
            btn.disabled = !enabled;
            if (!enabled) {
                btn.className = 'mobile-az-btn disabled h-8 rounded-lg text-xs text-gray-600 bg-gray-900/40 cursor-not-allowed';
            } else {
                const active = letter === this.alphabetFilter;
                btn.className = active
                    ? 'mobile-az-btn h-8 rounded-lg text-xs font-bold bg-indigo-600 text-white'
                    : 'mobile-az-btn h-8 rounded-lg text-xs font-semibold bg-gray-800/80 text-gray-200 hover:bg-gray-700';
            }
        });
    }

    saveAlphabetFilter(letter) {
        try { localStorage.setItem(this.alphabetRestoreKey, letter); } catch (e) { }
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
        try { localStorage.setItem(this.quickFilterRestoreKey, filter); } catch (e) { }
    }

    saveCategoryFilter(cat) {
        try { localStorage.setItem(this.categoryRestoreKey, cat); } catch (e) { }
    }

    restoreQuickFilter() {
        try {
            const saved = localStorage.getItem(this.quickFilterRestoreKey);
            if (saved && ['all', 'topping', 'recent', 'archetypes', 'series'].includes(saved)) {
                this.quickFilter = saved;
            }
            if (this.quickFilter === 'topping' && this.sortBy === 'tops') this._sortBeforeTopping = 'az';
            const savedCat = localStorage.getItem(this.categoryRestoreKey);
            if (savedCat && ['all', 'archetypes', 'series'].includes(savedCat)) {
                this.categoryFilter = savedCat;
            } else {
                this.categoryFilter = (this.quickFilter === 'archetypes' || this.quickFilter === 'series')
                    ? this.quickFilter
                    : 'all';
            }
        } catch (e) {
            this.quickFilter = 'all';
            this.categoryFilter = 'all';
        }
    }

    saveSortBy(sortVal) {
        try { localStorage.setItem(this.sortRestoreKey, sortVal); } catch (e) { }
    }

    restoreSortBy() {
        try {
            const saved = localStorage.getItem(this.sortRestoreKey);
            if (saved && Object.prototype.hasOwnProperty.call(this.mobileSortLabels, saved)) {
                this.sortBy = saved;
            }
        } catch (e) {
            this.sortBy = 'az';
        }
    }

    saveSearchQuery(query) {
        try { localStorage.setItem(this.searchRestoreKey, query); } catch (e) { }
    }

    restoreSearchQuery() {
        try {
            const savedQuery = localStorage.getItem(this.searchRestoreKey);
            if (savedQuery !== null) {
                this.searchQuery = savedQuery;
                const searchInput = document.getElementById('search-input');
                if (searchInput) searchInput.value = savedQuery;
                this.syncSearchClearButton();
            }
        } catch (e) {
            this.searchQuery = '';
        }
    }

    clearSearchQuery() {
        try { localStorage.removeItem(this.searchRestoreKey); } catch (e) { }
        this.searchQuery = '';
        const searchInput = document.getElementById('search-input');
        if (searchInput) searchInput.value = '';
    }

    clearAlphabetFilter() {
        try { localStorage.removeItem(this.alphabetRestoreKey); } catch (e) { }
        this.alphabetFilter = 'all';
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        window.archetypeLoader = new ArchetypeLoader();
    });
} else {
    window.archetypeLoader = new ArchetypeLoader();
}

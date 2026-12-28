-- Runs inside the duel engine for scripts/probe-search-links.mjs: which Deck cards can a card's own script get?
--
-- Every Main Deck card is in the Deck. PROBE(code) calls the cost, target and operation of each effect the card
-- registered. The Duel functions that would change the game or ask the player something are replaced, so the script
-- runs through without a duel; each time it looks into its own Deck, its filter is run for real over all the cards.
-- What happens to the cards it picks (hand, field, GY) gives the kind of link.

local MAX_LISTED = 4000   -- a filter that lets more cards through says nothing about the card
local MAX_NESTED = 200    -- filters that look into the Deck again ("1 card and 1 card that mentions it")
local MAX_CALLS = 20000   -- replaced calls in one pass of an effect
local MAX_TESTS = 3000000 -- cards tested for one card; enough for every real search
local MAX_ERRORS = 40     -- cards a filter may fail on
local MAX_LOOKUPS = 120   -- different looks into the Deck by one card
local PASSES = 10         -- a script with a condition or a choice runs again for the other answers

local EFFECTS, RECORDING = {}, false
local register = Card.RegisterEffect
function Card.RegisterEffect(c, e, ...)
    if RECORDING then
        local code = c:GetOriginalCode()
        EFFECTS[code] = EFFECTS[code] or {}
        table.insert(EFFECTS[code], e)
    end
    return register(c, e, ...)
end
function RECORD(on) RECORDING = on end

local raw = {}
for _, lib in ipairs({ 'Duel', 'Group', 'Card' }) do
    raw[lib] = {}
    for k, v in pairs(_G[lib]) do raw[lib][k] = v end
end

local queries, owner, later, depth, nested, errors, pass, choices, stopped, handler
local calls = 0
local options = 1        -- the most answers one question had
local lookups, tests = 0, 0
local broken = false     -- the filter being run fails on card after card: its result means nothing
local cache, current     -- lookups of this card already done; the effect being run
local asCard, realOf = {}, {}

-- Outside a filter, "is that card in the GY now?" can't be answered: nothing moved. Every such question gets yes in
-- one pass and no in the next, so both branches of the script run. Inside a filter the real answer counts.
local function flow(on)
    for name, f in pairs(asCard) do Card[name] = on and f or raw.Card[name] end
end
local function either()
    choices = true
    return pass % 2 == 0
end

-- A script that keeps asking ("until they say no") would never end: every replaced call counts
local function tick()
    calls = calls + 1
    if stopped or calls > MAX_CALLS then stopped = true; error('stopped: it keeps asking') end
end

local function guarded(f)
    if f == nil then return nil end
    local bad = 0
    return function(...)
        if bad > MAX_ERRORS then broken = true end
        tests = tests + 1
        if tests > MAX_TESTS then stopped = true end
        if broken or stopped then return false end
        local ok, r = pcall(f, ...)
        if not ok then
            bad = bad + 1
            if #errors < 3 then errors[#errors + 1] = tostring(r) end
            return false
        end
        return r
    end
end

-- One look into the Deck: the cards that pass, and a note of it
local function deck(f, ex, ...)
    tick()
    f = realOf[f] or f
    local key = tostring(f) .. '/' .. tostring(current and current:GetLabel())
    for i = 1, select('#', ...) do key = key .. '/' .. tostring((select(i, ...))) end
    local hit = cache[key]
    if not hit then
        lookups = lookups + 1
        if lookups > MAX_LOOKUPS then stopped = true; error('stopped: it keeps looking') end
        depth = depth + 1
        flow(false)
        broken = false
        local g = raw.Duel.GetMatchingGroup(guarded(f), 0, LOCATION_DECK, 0, nil, ...)
        flow(true)
        depth = depth - 1
        if broken then g = Group.CreateGroup(); broken = false end
        -- `f` is kept: once collected, another function could get its address, and with it this result
        hit = { f = f, g = g, n = #g, codes = {} }
        if hit.n > MAX_LISTED then
            -- The script goes on with a few of them: a Fusion that tries the whole Deck as material takes a minute
            hit.g = Group.CreateGroup()
            for i = 0, 39 do hit.g:AddCard(raw.Group.TakeatPos(g, i)) end
        end
        if hit.n > 0 and hit.n <= MAX_LISTED then
            for c in aux.Next(g) do hit.codes[#hit.codes + 1] = c:GetOriginalCode() end
        end
        cache[key] = hit
    end
    local g = raw.Group.Clone(hit.g)
    local q = { n = hit.n, codes = hit.codes, kinds = {} }
    queries[#queries + 1] = q
    owner[g] = q
    return g, q
end
local function own(g, q)
    owner[g] = q
    for c in aux.Next(g) do owner[c] = q end
    return g
end
local function pick(g, min, q)
    tick()
    local r = Group.CreateGroup()
    local n = #g
    if n == 0 then return r end
    for i = 0, math.max(1, math.min(min or 1, n)) - 1 do
        r:AddCard(raw.Group.TakeatPos and raw.Group.TakeatPos(g, (pass // 2 * 7 + i) % n) or raw.Group.GetFirst(g))
    end
    return own(r, q)
end
local function inDeck(player, s, o)
    return (player == 0 and type(s) == 'number' and s & LOCATION_DECK ~= 0) or (player == 1 and type(o) == 'number' and o & LOCATION_DECK ~= 0)
end
local function mark(kind, x)
    if x == nil then return end
    local q = owner[x]
    if not q and userdatatype and userdatatype(x) == 'Group' or (not q and type(x) == 'userdata' and pcall(raw.Group.GetFirst, x)) then
        local first = raw.Group.GetFirst(x)
        q = first and owner[first]
    end
    if q then q.kinds[kind] = true end
end

local function install()
    local pure = { '^Get', '^Is', '^Check', '^Has', '^LoadCard', '^LoadScript' }
    for name in pairs(raw.Duel) do
        local keep = false
        for _, p in ipairs(pure) do keep = keep or name:match(p) end
        if not keep then Duel[name] = function() tick(); return 1 end end
        if name:match('^Is') then Duel[name] = function(...) tick(); if depth > 0 then return raw.Duel[name](...) end return either() end end
        if name:match('^IsPlayerCan') or name:match('^CheckRelease') or name:match('^CheckLPCost') or name:match('^CheckRemoveOverlay')
            or name:match('^IsCanRemoveCounter') or name:match('^IsCanAddCounter') then Duel[name] = function() return true end end
    end
    local five = function() tick(); return 5 end
    Duel.GetLocationCount, Duel.GetMZoneCount, Duel.GetLocationCountFromEx, Duel.GetUsableMZoneCount = five, five, five, five
    -- "if you have no cards in your hand"
    Duel.GetFieldGroupCount = function() tick(); choices = true; return pass % 2 == 0 and 5 or 0 end
    Duel.GetFieldCard = function() tick(); return handler end
    Duel.GetAttacker, Duel.GetAttackTarget, Duel.GetBattleMonster = Duel.GetFieldCard, Duel.GetFieldCard, Duel.GetFieldCard
    local some = function() tick(); local g = Group.CreateGroup(); g:AddCard(handler); return g end
    Duel.GetFirstTarget = function() return handler end
    Duel.GetTargetCards = some
    Duel.GetOperatedGroup = some
    Duel.GetChainInfo = function(_, ...)
        local out = {}
        for i, flag in ipairs({ ... }) do out[i] = flag == CHAININFO_TARGET_CARDS and some() or 0 end
        return table.unpack(out)
    end

    Duel.GetMatchingGroup = function(f, player, s, o, ex, ...)
        if depth > 0 then return raw.Duel.GetMatchingGroup(guarded(f), player, s, o, ex, ...) end
        if inDeck(player, s, o) then return (deck(f, ex, ...)) end
        return some()
    end
    Duel.GetMatchingGroupCount = function(f, player, s, o, ex, ...)
        if depth == 0 and inDeck(player, s, o) then local g = deck(f, ex, ...); return #g end
        return 5
    end
    Duel.GetFirstMatchingCard = function(f, player, s, o, ex, ...)
        if inDeck(player, s, o) and depth == 0 then
            local g, q = deck(f, ex, ...)
            local c = pick(g, 1, q):GetFirst()
            return c
        end
        return handler
    end
    Duel.IsExistingMatchingCard = function(f, player, s, o, count, ex, ...)
        if depth > 0 then
            if not inDeck(player, s, o) or nested >= MAX_NESTED then return true end
            nested = nested + 1
            depth = depth + 1
            -- No card is left out (`ex`): the Deck here has one of each, a real one can have a second copy
            local r = raw.Duel.IsExistingMatchingCard(guarded(realOf[f] or f), player, LOCATION_DECK, 0, 1, nil, ...)
            depth = depth - 1
            return r
        end
        if inDeck(player, s, o) then deck(f, ex, ...) end
        return true
    end
    Duel.IsExistingTarget = function() tick(); return true end
    Duel.SelectMatchingCard = function(sel, f, player, s, o, min, max, ex, ...)
        if inDeck(player, s, o) then
            if type(max) == 'boolean' then return some() end
            local g, q = deck(f, ex, ...)
            return pick(g, min, q)
        end
        return some()
    end
    for _, name in ipairs({ 'SelectTarget', 'SelectReleaseGroup', 'SelectReleaseGroupCost', 'SelectReleaseGroupEx', 'SelectTribute', 'SelectFusionMaterial', 'GetReleaseGroup', 'GetFusionMaterial', 'GetRitualMaterial' }) do
        Duel[name] = some
    end
    Duel.SelectYesNo = function() tick(); return true end
    Duel.SelectEffectYesNo = Duel.SelectYesNo
    Duel.SelectOption = function(_, ...)
        tick()
        local n = 0
        for _, v in ipairs({ ... }) do if type(v) == 'number' then n = n + 1 end end
        if n > 1 then choices = true; options = math.max(options, n) end
        return n > 0 and pass // 2 % n or 0
    end
    Duel.SelectEffect = function(_, ...)
        tick()
        local n = select('#', ...)
        if n > 1 then choices = true; options = math.max(options, n) end
        return n > 0 and pass // 2 % n + 1 or 1
    end
    Duel.SelectEffectActivatable = Duel.SelectEffect
    Duel.AnnounceNumber = function(_, ...) local t = { ... }; choices = true; options = math.max(options, #t); return t[pass // 2 % #t + 1], pass // 2 % #t end
    Duel.AnnounceNumberRange = function(_, a, b) choices = true; options = math.max(options, b - a + 1); return a + pass // 2 % (b - a + 1) end
    Duel.AnnounceLevel = Duel.AnnounceNumberRange

    -- Where the cards go
    local function moves(kind, names)
        for _, name in ipairs(names) do if raw.Duel[name] then Duel[name] = function(x) mark(kind, x); return 1 end end end
    end
    moves('add', { 'SendtoHand' })
    moves('summon', { 'SpecialSummon', 'SpecialSummonStep' })
    moves('gy', { 'SendtoGrave', 'Remove', 'DiscardDeck', 'Destroy' })
    moves('set', { 'MoveToField', 'ActivateFieldSpell', 'Equip', 'SendtoExtraP' })
    moves('attach', { 'Overlay' })
    moves('deck', { 'SendtoDeck', 'MoveToDeckTop', 'MoveToDeckBottom', 'MoveSequence' })
    Duel.SSet = function(_, x) mark('set', x); return 1 end
    if aux.ToHandOrElse then
        aux.ToHandOrElse = function(x, _, _, op) mark('add', x); if type(op) == 'function' then pcall(op, x) end; return 1 end
    end
    if aux.PlayFieldSpell then aux.PlayFieldSpell = function(x) mark('set', x); return true end end
    aux.SelectUnselectGroup = function(g, _, _, min, max, _, chk)
        if chk == 0 then return true end
        return pick(g, min, owner[g])
    end
    -- "add it to your hand at the End Phase": an effect made while this one resolves
    Duel.RegisterEffect = function(e) later[#later + 1] = e end
    Card.RegisterEffect = function(_, e) later[#later + 1] = e; return 1 end

    Group.Select = function(g, _, min) return pick(g, min, owner[g]) end
    Group.RandomSelect = function(g, _, min) return pick(g, min, owner[g]) end
    Group.SelectWithSumEqual = function(g) return pick(g, 1, owner[g]) end
    Group.SelectWithSumGreater = Group.SelectWithSumEqual
    Group.SelectUnselect = function(g) return raw.Group.GetFirst(g) end
    Group.Filter = function(g, f, ...)
        if depth > 0 then return raw.Group.Filter(g, guarded(f), ...) end
        if not owner[g] then return raw.Group.Clone(g) end
        depth = depth + 1; flow(false)
        local r = raw.Group.Filter(g, guarded(realOf[f] or f), ...)
        flow(true); depth = depth - 1
        return own(r, owner[g])
    end
    Group.FilterSelect = function(g, _, f, min, _, ex, ...) return pick(Group.Filter(g, f, ex, ...), min, owner[g]) end
    Group.IsExists = function(g, f, ...) if depth > 0 then return raw.Group.IsExists(g, guarded(f), ...) end return either() end
    Group.IsContains = function(g, c) if depth > 0 then return raw.Group.IsContains(g, c) end return either() end
    Group.GetClassCount = function(g, ...) if depth > 0 then return raw.Group.GetClassCount(g, ...) end return 5 end
    for _, name in ipairs({ 'CheckWithSumEqual', 'CheckWithSumGreater' }) do Group[name] = either end
    -- "add 1 card from your Deck or GY" asks this for the GY only
    aux.NecroValleyFilter = function(f) return f or aux.TRUE end
    if Effect.GetChainData then local data = setmetatable({}, { __mode = 'k' }); Effect.GetChainData = function(e) data[e] = data[e] or {}; return data[e] end end
    for name, f in pairs(raw.Card) do
        if type(f) == 'function' and (name:match('^Is') or name:match('^Has') or name:match('^Check')) then
            -- `f` in there makes each one its own function: Lua shares equal closures, and realOf needs to tell them apart
            asCard[name] = function() tick(); return f and either() end
            realOf[asCard[name]] = f
        end
    end
    local yes = function() return true end
    asCard.IsRelateToEffect, asCard.IsRelateToBattle, asCard.IsCanBeEffectTarget = yes, yes, yes
end

local installed = false
function PROBE(code)
    if not installed then installed = true; install() end
    local all, errs = {}, {}
    errors, depth, stopped, cache, lookups, tests = errs, 0, false, {}, 0, 0
    local function run(e, level)
        pass = 0
        repeat
            calls, stopped = 0, tests > MAX_TESTS
            choices, options, nested, current, queries, owner, later = false, 1, 0, e, {}, setmetatable({}, { __mode = 'k' }), {}
            handler = e:GetHandler() or handler
            local eg = Group.CreateGroup()
            eg:AddCard(handler)
            for _, part in ipairs({ { e:GetCost(), 0 }, { e:GetCost(), 1 }, { e:GetTarget(), 0 }, { e:GetTarget(), 1 }, { e:GetOperation() } }) do
                local f, chk = part[1], part[2]
                if type(f) == 'function' then
                    depth = 0
                    flow(true)
                    local ok, err = pcall(f, e, 0, eg, 1, 1, e, 0, 1, chk)
                    flow(false)
                    if not ok and #errs < 3 then errs[#errs + 1] = tostring(err) end
                end
            end
            local again, extra, wanted = choices, later, math.min(PASSES, 2 * options)
            for _, q in ipairs(queries) do all[#all + 1] = q end
            if level < 2 and pass < 2 then
                local at = pass
                for i, l in ipairs(extra) do if i <= 4 then run(l, level + 1) end end
                pass = at
            end
            pass = pass + 1
        until not again or pass >= wanted or stopped or (level > 0 and pass >= 2)
    end
    for _, e in ipairs(EFFECTS[code] or {}) do
        local ok, err = pcall(run, e, 0)
        if not ok and #errs < 3 then errs[#errs + 1] = tostring(err) end
    end
    -- One line per different result: kinds|count|codes
    local seen, out = {}, {}
    for _, q in ipairs(all) do
        local kinds = {}
        for k in pairs(q.kinds) do kinds[#kinds + 1] = k end
        table.sort(kinds)
        local line = table.concat(kinds, ',') .. '|' .. q.n .. '|' .. table.concat(q.codes, ' ')
        if not seen[line] then seen[line] = true; out[#out + 1] = line end
    end
    Debug.Message('@' .. code .. '\n' .. #(EFFECTS[code] or {}) .. '|' .. table.concat(errs, ' // '):gsub('\n', ' ') .. '\n' .. table.concat(out, '\n'))
end

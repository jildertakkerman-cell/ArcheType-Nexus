-- ============================================================================
-- Side Deck counter reviews: a moderator's decision on a card for the
-- "Counters" pop-up on the deck pages (Side Deck cards that work against an
-- archetype).
--
-- scripts/build-side-deck-counters.js (weekly GitHub Action) lists the cards
-- it can't judge by itself in assets/data/side-deck-counters/candidates.json:
-- cards many decks side whose text doesn't say clearly what they stop, cards
-- that name another card, cards that only hit one Type or Attribute, and new
-- releases that read like an answer. The admin page's "Side Deck Counters"
-- mode shows them, and also every card on the pages now.
--
--   approved  the card is on the pages with these hits (weak spots it stops,
--             the builder's keys: search, gyEffect, race:Dragon, general, ...)
--             and this note, the line readers see
--   ignored   the card is never listed; reason says why
--
-- A decision overrides assets/data/side-deck-counters/rules.json for that card.
-- The next weekly run copies the table into reviews.json in the same folder and
-- rebuilds the pop-up's data. Deleting a row (Undo) hands the card back to
-- rules.json and the builder's own reading on the next run.
--
-- Anyone can read the table: the GitHub Action reads it with the anon key, and
-- it only holds card names, weak-spot keys and short lines. Only moderators can
-- write.
--
-- No migration tooling exists in this repo (schema lives only in the Supabase
-- dashboard) — run this file by hand in the Supabase SQL editor, once.
-- Depends on is_moderator(), defined in 001_synergy_tags_schema.sql.
-- ============================================================================

create table sidecounterreviews (
  passcode    bigint primary key,
  cardname    text not null,
  status      text not null,
  -- ["search", "gyEffect"], ["race:Dragon|Machine"], ["general"]; required when approved
  hits        jsonb,
  -- the line readers see; required when approved
  note        text,
  -- why it is never listed; optional when ignored
  reason      text,
  reviewedby  uuid references profiles(userid) default auth.uid(),
  reviewedon  timestamptz not null default now(),
  constraint sidecounterreviews_status_check check (status in ('approved', 'ignored')),
  constraint sidecounterreviews_approved_check check (
    status = 'ignored' or (
      jsonb_typeof(hits) = 'array' and jsonb_array_length(hits) > 0
      and coalesce(btrim(note), '') <> ''
    )
  )
);

alter table sidecounterreviews enable row level security;

create policy sidecounterreviews_select on sidecounterreviews
  for select using (true);

create policy sidecounterreviews_insert on sidecounterreviews
  for insert with check (is_moderator());

create policy sidecounterreviews_update on sidecounterreviews
  for update using (is_moderator()) with check (is_moderator());

create policy sidecounterreviews_delete on sidecounterreviews
  for delete using (is_moderator());

/**
 * Card texts in readable pieces: every effect on its own, choices as a list, and what has to happen first in bold.
 * Only the layout changes; the words are the card's own, all of them and in the same order.
 *
 * It goes by how card texts are written: a colon comes after when an effect can be used, a semicolon after its cost
 * or target, so a sentence with one of them starts an effect. Other sentences stay with the effect before them, unless
 * they clearly start something new.
 */
window.CardText = (function () {
    'use strict';

    const NORMAL = 0, FUSION = 3, LINK = 6; // kinds of cards, as in the data of the All cards page

    const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    const esc = text => text.replace(/[&<>"']/g, c => ENTITIES[c]);

    /** Splits a line into sentences: { lead, text, active }. The lead is what's before the first colon, colon included. */
    function sentences(line) {
        const list = [];
        let from = 0, colon = 0, active = false, quoted = false, deep = 0;
        for (let i = 0; i < line.length; i++) {
            const c = line[i], last = i === line.length - 1;
            const gap = last || line[i + 1] === ' ';
            // Some names have quotes in them ("K9-66X "Jacks"), so a quote opens or closes by where it stands
            if (c === '"') quoted = !gap && (i === 0 || ' (/['.includes(line[i - 1]));
            if (c === '(' && !quoted) deep++;
            if (c === ')' && !quoted) deep = Math.max(0, deep - 1);
            if (!last && (quoted || deep)) continue;
            if (c === ':' && gap && !colon) colon = i + 1;
            if (c === ':' && gap || c === ';') active = true;
            const stop = gap && (/[.!?]/.test(c) || (c === ')' && /[.!?]/.test(line[i - 1]))) && line.slice(i - 1, i + 1) !== ' ?'; // "? ATK"
            const short = /(^|\W)([A-Z]\.){2,}$/.test(line.slice(from, i + 1)); // "E.C. Counter"
            if (last || (stop && !short && /[A-Z0-9"(]/.test(line[i + 2] || ''))) {
                // A colon at the very end only introduces the list under it
                const lead = colon && colon <= i ? line.slice(from, colon) : '';
                list.push({ lead, text: line.slice(from + lead.length, i + 1).trim(), active });
                from = i + 2;
                colon = 0;
                active = false;
            }
        }
        return list;
    }

    const LIMIT = /^You can only |\bcan only be (used|activated)\b.* per /;
    const STARTS = /^(This card|Cannot|Gains|Unaffected|While|Once,|Once per|Twice per|All|Must|Your opponent cannot|Neither player|(If|When) (this card|you control|your opponent)|[^,.;]* you control (cannot|gain|are)) /;
    const FOLLOWS = /\b(this|that) (effect|way|target|turn)\b/;

    /**
     * The pieces of a card's text, in order: { type, sentences }.
     * type: head (Pendulum or Monster Effect), note (materials, what its name counts as), story, effect, choice, limit
     */
    function parts(text, kind) {
        const list = [];
        const add = (type, ...said) => list.push({ type, sentences: said });
        const whole = line => ({ lead: '', text: line, active: false });
        let story = kind === NORMAL, first = true; // first: the line where an Extra Deck monster has its materials
        for (const line of text.replace(/ +●/g, '\n●').split('\n').map(l => l.trim()).filter(Boolean)) {
            const head = /^\[ (.+) \]$/.exec(line);
            if (head) {
                add('head', whole(head[1]));
                story = kind === NORMAL && head[1] !== 'Pendulum Effect';
                first = head[1] !== 'Pendulum Effect';
                continue;
            }
            const materials = first && kind >= FUSION && kind <= LINK && !/\.\)?$/.test(line);
            first = false;
            if (story) add('story', whole(line));
            else if (materials || /^\([^()]*\)$/.test(line)) add('note', whole(line));
            else if (line[0] === '●') add('choice', ...sentences(line.slice(1).trim()));
            else {
                sentences(line).forEach((s, n) => {
                    const before = list[list.length - 1];
                    const summons = before && /^Cannot be Normal Summoned/.test(before.sentences[0].text) && /^(Must|Cannot) /.test(s.text);
                    if (LIMIT.test(s.lead + s.text)) add('limit', s);
                    else if (!n || before.type !== 'effect' || s.active || (STARTS.test(s.text) && !FOLLOWS.test(s.text) && !summons)) add('effect', s);
                    else before.sentences.push(s);
                });
            }
        }
        // "You can only use 1 of these effects per turn" over a list introduces it
        list.forEach((p, i) => { if (p.type === 'limit' && list[i + 1] && list[i + 1].type === 'choice') p.type = 'effect'; });
        return list;
    }

    /** A card's text as HTML; kind is its place in the kinds of the All cards page's data, 0 for a Normal Monster. */
    function html(text, kind) {
        const say = p => p.sentences.map(s => (s.lead ? `<b>${esc(s.lead)}</b> ` : '') + esc(s.text)).join(' ');
        const list = parts(text, kind);
        return list.map((p, i) => {
            if (p.type === 'head') return `<h3>${say(p)}</h3>`;
            if (p.type !== 'choice') return `<p class="is-${p.type}">${say(p)}</p>`;
            const opens = !i || list[i - 1].type !== 'choice', closes = !list[i + 1] || list[i + 1].type !== 'choice';
            return `${opens ? '<ul>' : ''}<li>${say(p)}</li>${closes ? '</ul>' : ''}`;
        }).join('');
    }

    return { parts, html };
})();

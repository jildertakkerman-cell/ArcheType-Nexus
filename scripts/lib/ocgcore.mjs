// scripts/lib/ocgcore.mjs
// The duel engine's package, @n1xx1/ocgcore-wasm, with a fault in it repaired, for climber.mjs. card-engine.mjs has the same repair,
// and one more that only matters to it.
//
// When several cards are Set at once, the engine says how they were shuffled: how many cards in one byte, then where they all were, and
// then where they all are. The package reads that number from four bytes and stops with "eof", and everything else that the engine
// said at that moment is lost with it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../node_modules/@n1xx1/ocgcore-wasm/dist/index.js');
const WRONG = 'case 36:return{type:t,location:e.u8(),cards:Array.from({length:e.u32()},()=>({from:p(e),to:p(e)}))};';
const RIGHT = 'case 36:{let l=e.u8(),n=e.u8(),f=Array.from({length:n},()=>p(e)),g=Array.from({length:n},()=>p(e));return{type:t,location:l,cards:f.map((x,i)=>({from:x,to:g[i]}))}}';

/** The package's exports; as they are when the fault isn't in there any more. */
export async function loadCore() {
    const url = pathToFileURL(INDEX).href, code = fs.readFileSync(INDEX, 'utf8');
    if (!code.includes(WRONG)) return import(url);
    const repaired = code.replace(WRONG, () => RIGHT).replace(/(["'])\.\//g, `$1${url.slice(0, url.lastIndexOf('/') + 1)}`);
    return import(`data:text/javascript;base64,${Buffer.from(repaired).toString('base64')}`);
}

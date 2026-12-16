// Which cuisines serve a dish? Learned, not listed:
//  1. Names and cuisine tags of real Canadian restaurants (data/cuisines.tsv, from OpenStreetMap):
//     places called "Pho ..." are nearly all tagged vietnamese.
//  2. Wikidata's dish list (data/dishes.tsv), for dishes too rare in names: jollof rice → Nigerian.
// Both files ship with the app, so nothing is looked up during a search. `npm run learn` refreshes them.
import fs from 'node:fs';
import path from 'node:path';
import { normalize } from './text.js';

const readData = file => fs.readFileSync(path.join(import.meta.dirname, 'data', file), 'utf8')
  .split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t'));

const stem = w => (w.length > 3 ? w.replace(/ies$/, 'y').replace(/([^s])s$/, '$1') : w);
export const stems = text => normalize(text).split(' ').filter(Boolean).map(stem).join(' ');
const contains = (text, phrase) => ` ${text} `.includes(` ${phrase} `);

// ---- what restaurants tell us ----
const ROWS = readData('cuisines.tsv').map(([name, cuisine = '']) => {
  const cuisines = [...new Set(cuisine.toLowerCase().split(/[;,]/).map(c => c.trim().replace(/ /g, '_')).filter(c => /^[a-z_&'-]+$/.test(c)))];
  return { name: stems(name), cuisines };
});
const NAMES = new Set(ROWS.map(r => r.name));
const USES = new Map(); // cuisine tag → number of places
for (const r of ROWS) for (const c of r.cuisines) USES.set(c, (USES.get(c) || 0) + 1);
const TAG_BY_WORDS = new Map(); // "fish and chip" → ["fish_and_chips"]
for (const [c, n] of USES) {
  if (n < 3) continue; // one-off spellings
  const k = stems(c.replace(/_/g, ' '));
  TAG_BY_WORDS.set(k, [...(TAG_BY_WORDS.get(k) || []), c]);
}

const tagged = t => ROWS.filter(r => r.cuisines.includes(t));

/** Cuisine tags clearly over-represented in `rows`, most common first. */
function typical(rows, minShare) {
  const counts = new Map();
  for (const r of rows) for (const c of r.cuisines) counts.set(c, (counts.get(c) || 0) + 1);
  return [...counts]
    .filter(([c, n]) => n >= 2 && USES.get(c) >= 3 && n / rows.length >= minShare && (n / rows.length) / (USES.get(c) / ROWS.length) >= 2)
    .sort((a, b) => b[1] - a[1])
    .filter(([, n], _, all) => n >= all[0][1] * 0.3) // drop stragglers behind a clear favourite
    .slice(0, 6)
    .map(([c]) => c);
}

/**
 * {cuisines, places, topShare, isTag} for a phrase, from restaurants alone.
 * places: how many are named after it. topShare: how many of those share the main cuisine (0-1).
 * isTag: how many places carry the phrase itself as a cuisine tag.
 */
export function fromRestaurants(phrase) {
  const key = stems(phrase);
  const own = TAG_BY_WORDS.get(key) || [];
  const named = key ? ROWS.filter(r => contains(r.name, key)) : [];
  const related = named.length >= 3 ? typical(named, 0.15) : [];
  const isTag = own.reduce((n, c) => n + USES.get(c), 0);
  // Few places are tagged "poutine" itself, so include what those places are usually tagged with too.
  const wider = isTag && isTag < 300 ? typical(own.flatMap(tagged), 0.35).filter(c => !own.includes(c)).slice(0, 2) : [];
  const topShare = related.length ? named.filter(r => r.cuisines.includes(related[0])).length / named.length : 0;
  return { cuisines: [...new Set([...own, ...related, ...wider])], places: named.length, topShare, isTag };
}

/** Is this a restaurant's own name ("Burger King", "Tim Hortons") rather than a word in many names? */
export function isRestaurantName(phrase) {
  const key = stems(phrase);
  if (!NAMES.has(key)) return false;
  const named = ROWS.filter(r => contains(r.name, key));
  return named.filter(r => r.name === key).length / named.length >= 0.3;
}

/** "Jamaican" → jamaican, plus wider cuisines its restaurants usually carry as well (caribbean), but not dishes. */
function cuisinesFromWord(word) {
  const key = stems(word.replace(/ cuisine$/i, ''));
  const tags = TAG_BY_WORDS.get(key) || TAG_BY_WORDS.get(key.split(' ').pop()) || [];
  return tags.flatMap(t => [t, ...typical(tagged(t), 0.15).filter(c => !DISHES.has(squash(c.replace(/_/g, ' '))))]);
}

// ---- what Wikidata tells us ----
const squash = text => stems(text).replace(/ /g, ''); // "xiao long bao" = "xiaolongbao"
const DISHES = new Map();
for (const [name, words = ''] of readData('dishes.tsv')) {
  DISHES.set(squash(name), [...(DISHES.get(squash(name)) || []), ...words.split(';')]);
}

/** Cuisines of a dish Wikidata knows, or null if it isn't a known dish. */
export function fromWikidata(phrase) {
  const words = DISHES.get(squash(phrase));
  return words ? [...new Set(words.flatMap(cuisinesFromWord))] : null;
}

// Downloads dish → cuisine from Wikidata (CC0) into server/data/dishes.tsv. Run with `npm run learn`.
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../server/data/dishes.tsv', import.meta.url);
const NAMES = '?item rdfs:label|skos:altLabel ?w. FILTER(lang(?w) = "en")';

// Foods with a stated cuisine, leaving out branded products and actual restaurants.
const CUISINE = `SELECT ?item ?w ?c WHERE { hint:Query hint:optimizer "None".
  { SELECT DISTINCT ?item ?x WHERE { hint:SubQuery hint:optimizer "None". ?item wdt:P2012 ?x.
      ?item (wdt:P31|wdt:P279)/wdt:P279* wd:Q2095. FILTER NOT EXISTS { ?item wdt:P176|wdt:P127|wdt:P625 [] } } }
  ?x rdfs:label ?c. FILTER(lang(?c) = "en") ${NAMES} }`;
// Foods with a country of origin, as an adjective (Jamaica → Jamaican). In parts, because
// Wikidata stops any request after a minute.
const origin = which => `SELECT ?item ?w ?c WHERE { hint:Query hint:optimizer "None".
  { SELECT DISTINCT ?item ?x WHERE { hint:SubQuery hint:optimizer "None". ${which} ?item wdt:P495 ?x. } }
  ?x wdt:P1549 ?c. FILTER(lang(?c) = "en") ${NAMES} }`;
const ORIGINS = [
  '?item wdt:P279* wd:Q746549.', // kinds of dish
  '?k wdt:P279* wd:Q746549. ?item wdt:P31 ?k.', // particular dishes
  '?item wdt:P279/wdt:P279?/wdt:P279? wd:Q2095.', // other kinds of food, e.g. noodles
  '?k wdt:P279* wd:Q178. ?item wdt:P279|wdt:P31 ?k.', // pasta and noodles
].map(origin);

async function ask(query, tries = 3) {
  const res = await fetch('https://query.wikidata.org/sparql', {
    method: 'POST',
    body: new URLSearchParams({ query }),
    headers: { 'User-Agent': 'AlongTheWay/0.1 (small trip planner)', Accept: 'application/sparql-results+json' },
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    const wait = Number(res.headers.get('retry-after')) || 60;
    if (tries <= 1 || wait > 600) throw new Error(`Wikidata answered ${res.status}. Try again later.`);
    console.log(`Wikidata is limiting requests; waiting ${wait} s as it asks.`);
    await new Promise(r => setTimeout(r, wait * 1000));
    return ask(query, tries - 1);
  }
  let data;
  try {
    data = JSON.parse(await res.text());
  } catch {
    // Out of time: Wikidata cuts the reply off midway. Often works on another try.
    if (tries <= 1) throw new Error('Wikidata ran out of time on a request.');
    await new Promise(r => setTimeout(r, 30_000));
    return ask(query, tries - 1);
  }
  return data.results.bindings.map(b => ({ id: b.item.value, word: b.w.value, cuisine: b.c.value }));
}

let incomplete = false;
const part = query => ask(query).catch(e => {
  console.log(`Skipped one part, keeping what we had: ${e.message}`);
  incomplete = true;
  return [];
});
const stated = await part(CUISINE);
const hasCuisine = new Set(stated.map(r => r.id));
const origins = [];
for (const query of ORIGINS) origins.push(...(await part(query)).filter(r => !hasCuisine.has(r.id))); // only a stand-in

const clean = s => s.replace(/\s+/g, ' ').trim();
const dishes = new Map();
for (const { word, cuisine } of [...stated, ...origins]) {
  const name = clean(word).toLowerCase();
  if (name.length < 3) continue;
  if (!dishes.has(name)) dishes.set(name, new Set());
  dishes.get(name).add(clean(cuisine).replace(/ cuisine$/i, '').toLowerCase());
}
const fresh = dishes.size;
for (const line of (await readFile(OUT, 'utf8').catch(() => '')).split('\n')) {
  const [name, cuisines] = line.split('\t');
  // After a partial download, earlier entries are the better-informed ones.
  if (cuisines && (incomplete || !dishes.has(name))) dishes.set(name, new Set(cuisines.split(';')));
}
if (dishes.size < 8000) throw new Error(`Only ${dishes.size} dishes came back; keeping the old file.`);
const lines = [...dishes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, c]) => `${n}\t${[...c].sort().join(';')}`);
await writeFile(OUT, `# From Wikidata, CC0. Made by scripts/learn-dishes.js on ${new Date().toISOString().slice(0, 10)}\n${lines.join('\n')}\n`);
console.log(`Saved ${dishes.size} dish names, ${fresh} of them fresh.`);

// Downloads names + cuisine tags of Canadian places to eat from OpenStreetMap into
// server/data/cuisines.tsv, which dishes.js learns from. Run `npm run learn` now and then.
// Goes region by region, politely: the servers are shared and free.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';

const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const REGIONS = { // south, west, north, east
  'Toronto and Hamilton': '43.1,-80.1,44.1,-78.7',
  'Southwest Ontario': '41.9,-83.2,43.8,-80.1',
  'Niagara': '42.8,-80.1,43.1,-78.9',
  'Central and eastern Ontario': '44.1,-81.5,45.1,-75.9',
  'Ottawa': '45.1,-76.4,45.7,-75.0',
  'Montreal': '45.3,-74.3,45.8,-73.2',
  'Quebec City': '46.6,-71.7,47.0,-71.0',
  'Vancouver': '49.0,-123.4,49.45,-121.7',
  'Victoria': '48.3,-124.0,49.3,-123.4',
  'Calgary': '50.8,-114.4,51.3,-113.8',
  'Edmonton': '53.3,-113.8,53.8,-113.2',
  'Winnipeg': '49.7,-97.4,50.1,-96.9',
  'Saskatchewan': '50.3,-106.9,52.3,-104.4',
  'Atlantic': '43.4,-66.2,46.5,-60.0',
};
const OUT = new URL('../server/data/cuisines.tsv', import.meta.url);
const wait = s => new Promise(r => setTimeout(r, s * 1000));

async function region(box) {
  const query = `[out:json][timeout:60];nwr["amenity"~"^(restaurant|fast_food|cafe|pub|bar)$"]["cuisine"]["name"](${box});out tags;`;
  for (let i = 0; i < 9; i++) {
    try {
      const res = await fetch(MIRRORS[i % MIRRORS.length], {
        method: 'POST',
        body: new URLSearchParams({ data: query }),
        headers: { 'User-Agent': 'along-the-way-prototype/0.1' },
        signal: AbortSignal.timeout(75_000),
      });
      const data = await res.json(); // an error page isn't JSON
      if (data.remark || !data.elements.length) throw new Error(data.remark || 'empty');
      return data.elements.map(e => e.tags);
    } catch (e) {
      console.log(`  ${new URL(MIRRORS[i % MIRRORS.length]).host}: ${e.message.slice(0, 80)}`);
      await wait(5 + i * 5);
    }
  }
  return null;
}

// Each region is kept in .cache for a week, so a run that hits busy servers can be resumed.
const CACHE = new URL('../server/.cache/regions/', import.meta.url);
const clean = s => String(s).replace(/\s+/g, ' ').trim();
await mkdir(CACHE, { recursive: true });
const rows = new Map(); // a chain with the same name and cuisine counts once
const failed = [];
for (const [name, box] of Object.entries(REGIONS)) {
  const file = new URL(name.replace(/\W+/g, '-') + '.json', CACHE);
  const age = await stat(file).then(s => Date.now() - s.mtimeMs, () => Infinity);
  let places = age < 7 * 24 * 3600 * 1000 ? JSON.parse(await readFile(file, 'utf8')) : null;
  const source = places ? ' (already downloaded)' : '';
  if (!places) {
    places = (await region(box))?.map(t => [clean(t.name), clean(t.cuisine)]);
    if (places) await writeFile(file, JSON.stringify(places));
    await wait(2);
  }
  if (!places) failed.push(name);
  for (const p of places || []) rows.set(p.join('\t').toLowerCase(), p.join('\t'));
  console.log(`${name}: ${places ? places.length + source : 'servers busy, skipped'}`);
}
if (failed.length) console.log(`Missing: ${failed.join(', ')}. Run this again later to fetch just those.`);
if (rows.size < 10000) {
  console.error('Too little data, so the old file is kept.');
  process.exit(1);
}
const header = `# © OpenStreetMap contributors, ODbL 1.0 (openstreetmap.org/copyright). Made by scripts/learn-cuisines.js on ${new Date().toISOString().slice(0, 10)}${failed.length ? `, without ${failed.join(', ')}` : ''}\n`;
await writeFile(OUT, header + [...rows.values()].sort().join('\n') + '\n');
console.log(`Saved ${rows.size} places.`);

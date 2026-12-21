// Finds places in the app's own saved copy of Ontario's OpenStreetMap places (built by scripts/build-places.js),
// so most searches don't wait for the busy public servers. Anything it can't answer returns null,
// and the page then asks the public servers as before (web/places.js).
import { distanceToLine, inBox, inRing, tagsWanted } from './placefilter.js';

const BASE = '/tiles';
const MAX_PLACES = 800; // same cap as the Overpass query
const PARALLEL = 12;
const TYPES = { n: 'node', w: 'way', r: 'relation' };

let metaPromise = null;
const squares = new Map(); // key → places; recent squares are kept for repeat searches

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

/** Forget what was loaded (for tests). */
export function forget() {
  metaPromise = null;
  squares.clear();
}

/** {date, size, ring, squares: Set}, or null when this site has no saved copy. */
export function loadMeta() {
  metaPromise ??= getJSON(`${BASE}/meta.json`)
    .then(m => ({ ...m, squares: new Set(m.squares) }))
    .catch(() => null);
  return metaPromise;
}

/** Squares that could hold places within `radius` of the line. */
export function squaresFor(spec, meta) {
  const { size } = meta;
  const [s, w, n, e] = spec.box;
  const reach = spec.radius + Math.hypot(size * 111_000, size * 111_000) / 2;
  const keys = [];
  for (let y = Math.floor(s / size); y <= Math.floor(n / size); y++) {
    for (let x = Math.floor(w / size); x <= Math.floor(e / size); x++) {
      const key = `${y}_${x}`;
      if (meta.squares.has(key) && distanceToLine((y + 0.5) * size, (x + 0.5) * size, spec.line) <= reach) keys.push(key);
    }
  }
  return keys;
}

async function loadSquares(keys, size) {
  const todo = keys.filter(k => !squares.has(k));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const key = todo[next++];
      squares.set(key, await getJSON(`${BASE}/${size}/${key}.json`));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, worker));
  while (squares.size > 400) squares.delete(squares.keys().next().value);
  return keys.map(k => squares.get(k));
}

/**
 * Places for a search spec (see web/placefilter.js), in the same form as Overpass's answer,
 * or null if the saved copy can't answer (no spec, no copy, route leaves Ontario, or a square failed to load).
 * @returns {Promise<{elements: object[], date: string} | null>}
 */
export async function findLocal(spec) {
  if (!spec) return null;
  const meta = await loadMeta();
  if (!meta || !spec.line.every(([lat, lon]) => inRing(lat, lon, meta.ring))) return null;
  let lists;
  try {
    lists = await loadSquares(squaresFor(spec, meta), meta.size);
  } catch {
    return null;
  }
  const found = [];
  for (const list of lists) {
    for (const [id, lat, lon, tags] of list) {
      if (!inBox(lat, lon, spec.box) || !tagsWanted(tags, spec)) continue;
      const dist = distanceToLine(lat, lon, spec.line);
      if (dist <= spec.radius) found.push({ dist, el: { type: TYPES[id[0]], id: +id.slice(1), lat, lon, tags } });
    }
  }
  found.sort((a, b) => a.dist - b.dist);
  return { elements: found.slice(0, MAX_PLACES).map(f => f.el), date: meta.date };
}

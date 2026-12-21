// Builds the app's saved copy of Ontario's places from OpenStreetMap (ODbL), into web/tiles/.
// Run with `npm run places` (about 15 minutes; needs Python 3 and ~3 GB of free disk), then deploy.
//
//   1. downloads Geofabrik's Ontario extract (~1 GB) into .cache/places/, skipped if already current
//   2. pulls out the places and tags the app uses (scripts/places/extract.py, with pyosmium)
//   3. cuts them into squares of 0.05° (about 5 × 4 km), one JSON file each, plus tiles/meta.json
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import presets from '@openstreetmap/id-tagging-schema/dist/presets.json' with { type: 'json' };
import { isSkipped } from '../web/placefilter.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REGION = 'north-america/canada/ontario';
const SOURCE = `https://download.geofabrik.de/${REGION}-latest.osm.pbf`;
const POLY = `https://download.geofabrik.de/${REGION}.poly`;
const SIZE = 0.05;
const CACHE = path.join(ROOT, '.cache/places');
const OUT = path.join(ROOT, 'web/tiles');
const PBF = path.join(CACHE, 'region.osm.pbf');
const VENV = path.join(CACHE, 'venv');
const HEADERS = { 'User-Agent': 'AlongTheWay-places-builder' };

const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

async function fetchOk(url, method = 'GET') {
  const r = await fetch(url, { method, headers: HEADERS, redirect: 'follow' });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r;
}

async function md5Of(file) {
  const h = createHash('md5');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

/** Download the extract unless the copy here is already the latest. Returns its date (YYYY-MM-DD). */
async function download() {
  await mkdir(CACHE, { recursive: true });
  const { url } = await fetchOk(SOURCE, 'HEAD'); // follows to a dated name, e.g. ontario-261220.osm.pbf
  const [, yy, mm, dd] = url.match(/-(\d\d)(\d\d)(\d\d)\.osm\.pbf$/) || [];
  if (!yy) throw new Error(`Unexpected file name: ${url}`);
  const want = (await (await fetchOk(`${url}.md5`)).text()).split(/\s/)[0];
  if (existsSync(PBF) && (await md5Of(PBF)) === want) {
    log('Map file is already the latest.');
  } else {
    log(`Downloading ${url} …`);
    await pipeline(Readable.fromWeb((await fetchOk(url)).body), createWriteStream(PBF));
    if ((await md5Of(PBF)) !== want) throw new Error('Download is corrupted (checksum mismatch). Run again.');
  }
  return `20${yy}-${mm}-${dd}`;
}

/** Geofabrik's outline of the region: rings of [lon, lat], rounded (it's only used to tell if a route is inside). */
async function outline() {
  const text = await (await fetchOk(POLY)).text();
  const rings = [];
  let ring = null;
  for (const line of text.split('\n').slice(1)) {
    const t = line.trim();
    if (t === 'END') { if (ring) rings.push(ring); ring = null; continue; }
    if (!ring && t) { if (t.startsWith('!')) throw new Error('Outline has holes; not supported.'); ring = []; continue; }
    if (ring && t) ring.push(t.split(/\s+/).map(v => +(+v).toFixed(4)));
  }
  if (rings.length !== 1) throw new Error(`Expected one outline ring, got ${rings.length}.`);
  return rings[0];
}

function python() {
  if (!existsSync(path.join(VENV, 'bin/python'))) {
    log('Setting up the map-file reader (pyosmium) …');
    execFileSync('python3', ['-m', 'venv', VENV], { stdio: 'inherit' });
  }
  execFileSync(path.join(VENV, 'bin/pip'), ['install', '-q', '-r', path.join(ROOT, 'scripts/places/requirements.txt')], { stdio: 'inherit' });
  return path.join(VENV, 'bin/python');
}

/** The tags worth keeping: every key the dictionary's place types use, plus what result cards show. */
async function keepKeys() {
  const keys = new Set();
  for (const p of Object.values(presets)) for (const k of Object.keys(p.tags || {})) keys.add(k);
  ['name', 'brand', 'cuisine', 'addr:housenumber', 'addr:street', 'addr:city', 'website', 'contact:website', 'phone', 'contact:phone',
    'opening_hours', 'diet:vegetarian', 'diet:vegan', 'diet:halal', 'diet:gluten_free', 'drive_through'].forEach(k => keys.add(k));
  const file = path.join(CACHE, 'keep-keys.json');
  await writeFile(file, JSON.stringify([...keys]));
  return file;
}

async function tiles(ndjson, date, ring) {
  const squares = new Map();
  let kept = 0, skipped = 0;
  for await (const line of createInterface({ input: createReadStream(ndjson) })) {
    if (!line) continue;
    const p = JSON.parse(line);
    if (isSkipped(p.tags)) { skipped++; continue; }
    const key = `${Math.floor(p.lat / SIZE)}_${Math.floor(p.lon / SIZE)}`;
    if (!squares.has(key)) squares.set(key, []);
    squares.get(key).push([p.t + p.id, p.lat, p.lon, p.tags]);
    kept++;
  }
  await rm(OUT, { recursive: true, force: true });
  await mkdir(path.join(OUT, String(SIZE)), { recursive: true });
  let bytes = 0;
  for (const [key, list] of squares) {
    const s = JSON.stringify(list);
    bytes += s.length;
    await writeFile(path.join(OUT, String(SIZE), `${key}.json`), s);
  }
  const meta = { date, size: SIZE, source: '© OpenStreetMap contributors, ODbL', ring, squares: [...squares.keys()].sort() };
  await writeFile(path.join(OUT, 'meta.json'), JSON.stringify(meta));
  log(`${kept} places in ${squares.size} squares (${(bytes / 1e6).toFixed(1)} MB); left out ${skipped} unnamed parking spots, benches and the like.`);
}

const started = Date.now();
const date = await download();
const ring = await outline();
const py = python();
const ndjson = path.join(CACHE, 'places.ndjson');
log('Pulling out places (about 13 minutes) …');
execFileSync(py, ['-I', path.join(ROOT, 'scripts/places/extract.py'), PBF, await keepKeys(), ndjson], { stdio: 'inherit' });
await tiles(ndjson, date, ring);
log(`Done in ${Math.round((Date.now() - started) / 60000)} min. Places as of ${date}. Deploy to publish them.`);

// What the app needs from the computer it runs on. worker/platform.js is the Cloudflare version;
// the "imports" entry in package.json picks between them.
import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';

const read = file => fs.readFileSync(path.join(import.meta.dirname, 'data', file), 'utf8');
export const cuisinesText = read('cuisines.tsv');
export const dishesText = read('dishes.tsv');

export const addressesOf = async host => (await dns.lookup(host, { all: true })).map(a => a.address);

// Menu answers, kept in a file between restarts.
const CACHE_FILE = path.join(import.meta.dirname, '.cache', 'menu.json');
let cache = new Map();
try {
  cache = new Map(Object.entries(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))));
} catch {}
let saveTimer = null;

export const menuCache = {
  async get(key, ttlMs) {
    const hit = cache.get(key);
    return hit && Date.now() - hit.at < ttlMs ? hit.result : null;
  },
  async set(key, result) {
    cache.set(key, { at: Date.now(), result });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      fs.writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(cache)));
    }, 1000);
  },
};

/** Map servers that don't work well from here. */
export const tryLast = [];

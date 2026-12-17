// Cloudflare version of server/platform.js.
import dns from 'node:dns/promises';
import cuisinesText from '../server/data/cuisines.tsv';
import dishesText from '../server/data/dishes.tsv';

export { cuisinesText, dishesText };

export async function addressesOf(host) {
  const found = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)]);
  return found.flatMap(f => (f.status === 'fulfilled' ? f.value : []));
}

// Menu answers, kept in Cloudflare's cache for the data centre that looked them up.
const urlFor = key => `https://map.mahnsi.dev/_cache/menu?key=${encodeURIComponent(key)}`;

export const menuCache = {
  async get(key) {
    const hit = await caches.default.match(urlFor(key));
    return hit ? hit.json() : null;
  },
  async set(key, result, ttlMs) {
    await caches.default.put(urlFor(key), Response.json(result, { headers: { 'Cache-Control': `max-age=${ttlMs / 1000}` } }));
  },
};

/** Refuses most connections from Cloudflare, after a long wait. */
export const tryLast = ['overpass-api.de'];

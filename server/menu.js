// Checks whether a dish appears on a restaurant's own website menu.
// Only reads public http(s) sites; refuses private/local network addresses.
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { extractText, getDocumentProxy } from 'unpdf';
import { USER_AGENT } from './http.js';
import { normalize } from './match.js';

const MAX_BYTES = 4_000_000;
const TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
const CACHE_FILE = path.join(import.meta.dirname, '.cache', 'menu.json');

// ---------- Safe fetching ----------

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
}

async function assertPublicUrl(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('not http(s)');
  if (u.port && !['80', '443'].includes(u.port)) throw new Error('unusual port');
  const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some(a => isPrivateAddress(a.address))) throw new Error('private address');
  return u;
}

async function safeFetch(url, redirects = 3) {
  await assertPublicUrl(url);
  const r = await fetch(url, {
    redirect: 'manual',
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/pdf;q=0.9,*/*;q=0.5' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
    if (!redirects) throw new Error('too many redirects');
    return safeFetch(new URL(r.headers.get('location'), url).href, redirects - 1);
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const reader = r.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return { url: r.url || url, type: r.headers.get('content-type') || '', buf: Buffer.concat(chunks) };
}

// ---------- Reading pages ----------

async function pageText({ url, type, buf }) {
  if (/pdf/i.test(type) || /\.pdf($|\?)/i.test(url)) {
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: true });
    return { text, links: [] };
  }
  const $ = cheerio.load(buf.toString('utf8'));
  const links = [];
  $('a[href]').each((_, a) => {
    const label = `${$(a).text()} ${$(a).attr('href')}`;
    if (/menu|food|eat|dinner|lunch|carte/i.test(label)) {
      try {
        links.push(new URL($(a).attr('href'), url).href);
      } catch {}
    }
  });
  $('script,style,noscript,svg,iframe').remove();
  return { text: $('body').text().replace(/\s+/g, ' '), links };
}

const sameSite = (a, b) => {
  const h = u => new URL(u).hostname.replace(/^www\./, '');
  try {
    return h(a) === h(b);
  } catch {
    return false;
  }
};

// ---------- Matching ----------

const stem = w => (w.length > 4 ? w.replace(/(es|s)$/, '') : w);

/**
 * Find all dish words close together in text (within a ~100-character window).
 * @returns snippet string or null
 */
export function findDish(text, dishWords) {
  const norm = normalize(text);
  const words = dishWords.map(normalize).filter(Boolean);
  if (!words.length) return null;
  const re = w => new RegExp(`\\b${stem(w)}(s|es)?\\b`, 'g');
  const [first, ...rest] = [...words].sort((a, b) => b.length - a.length);
  for (const m of norm.matchAll(re(first))) {
    const start = Math.max(0, m.index - 100);
    const window = norm.slice(start, m.index + 100);
    if (rest.every(w => re(w).test(window))) {
      return norm.slice(Math.max(0, m.index - 50), m.index + 70).trim();
    }
  }
  return null;
}

const looksLikeMenu = text => (text.match(/\$?\b\d{1,3}[.,]\d{2}\b/g) || []).length >= 5 || /\bmenu\b/i.test(text);

// ---------- Cache ----------

let cache = new Map();
try {
  cache = new Map(Object.entries(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))));
} catch {}
let saveTimer = null;
function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(cache)));
  }, 1000);
}

// ---------- Main ----------

/**
 * @returns {{status: 'on'|'not_found'|'unknown', snippet?, source?, reason?}}
 */
export async function checkMenu(website, dishWords) {
  const key = `${website}|${dishWords.join(' ')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;

  let result;
  try {
    result = await checkMenuUncached(website, dishWords);
  } catch (e) {
    result = { status: 'unknown', reason: "Couldn't read the website" };
    console.warn('[menu]', website, e.message);
  }
  cache.set(key, { at: Date.now(), result });
  saveCache();
  return result;
}

async function checkMenuUncached(website, dishWords) {
  const startUrl = /^https?:\/\//i.test(website) ? website : `https://${website}`;
  const home = await safeFetch(startUrl);
  const first = await pageText(home);
  const pages = [{ url: home.url, text: first.text }];

  // Follow up to 3 menu-looking links on the same site (or PDFs anywhere).
  const menuLinks = [...new Set(first.links)]
    .filter(l => sameSite(l, home.url) || /\.pdf($|\?)/i.test(l))
    .sort((a, b) => (/menu|carte/i.test(b) ? 1 : 0) - (/menu|carte/i.test(a) ? 1 : 0))
    .slice(0, 3);
  const more = await Promise.allSettled(menuLinks.map(async l => ({ url: l, text: (await pageText(await safeFetch(l))).text })));
  for (const m of more) if (m.status === 'fulfilled') pages.push(m.value);

  for (const p of pages) {
    const snippet = findDish(p.text, dishWords);
    if (snippet) return { status: 'on', snippet, source: p.url };
  }
  const all = pages.map(p => p.text).join(' ');
  if (all.replace(/\s/g, '').length < 400) return { status: 'unknown', reason: 'Menu may be a photo or load with scripts' };
  if (menuLinks.length || looksLikeMenu(all)) return { status: 'not_found', source: pages[pages.length - 1].url };
  return { status: 'unknown', reason: 'No menu found on the website' };
}

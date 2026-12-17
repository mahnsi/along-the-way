// Asks OpenStreetMap's place servers (Overpass) directly from the browser, with the app's own server as backup.
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const BACKUP_AFTER_MS = 4000;
const RETRY_WAITS_MS = [2000, 4000, 8000, 16000]; // doubling, as Overpass asks
const CACHE_MS = 15 * 60_000;
const BUSY = 'The free place-search servers are busy right now. Try again in a minute.';

const cache = new Map(); // changing only a filter or the time reuses the same places

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

async function askOne(url, query, signal) {
  const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
  if (!r.ok) throw new Error(`${r.status}`);
  const j = await r.json();
  // Overloaded servers can answer with no places and an error in a remark.
  if (!Array.isArray(j.elements) || (!j.elements.length && /error/i.test(j.remark || ''))) throw new Error('no data');
  return j.elements;
}

async function askFromBrowser(query, signal, onTrouble) {
  for (let round = 0; ; round++) {
    for (const url of SERVERS) {
      try {
        return await askOne(url, query, signal);
      } catch (e) {
        if (signal.aborted) throw e;
        onTrouble();
      }
    }
    if (round >= RETRY_WAITS_MS.length) throw new Error(BUSY);
    await pause(RETRY_WAITS_MS[round], signal);
  }
}

/**
 * @param askServer (signal) => Promise<elements>: asks through the app's own server
 * @param onNote    (text) => void: progress for the person waiting
 */
export async function findElements(query, askServer, onNote = () => {}) {
  const hit = cache.get(query);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.elements;

  const stop = new AbortController();
  let startBackup;
  const backupDue = new Promise(resolve => { startBackup = resolve; });
  const timer = setTimeout(startBackup, BACKUP_AFTER_MS);
  const backup = async () => {
    await backupDue;
    if (stop.signal.aborted) throw stop.signal.reason;
    onNote('The main place server is busy, so trying another way too…');
    return askServer(stop.signal);
  };
  try {
    // Whichever answers first wins; the other is cancelled.
    const elements = await Promise.any([askFromBrowser(query, stop.signal, startBackup), backup()]);
    cache.set(query, { at: Date.now(), elements });
    if (cache.size > 20) cache.delete(cache.keys().next().value);
    return elements;
  } catch {
    throw new Error(BUSY);
  } finally {
    clearTimeout(timer);
    stop.abort();
    startBackup(); // let a backup that never started finish
  }
}

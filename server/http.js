// Outgoing requests to public map services.

export const USER_AGENT = 'AlongTheWay/0.1 (small trip planner for a group of friends)';

/** An error a user can be shown as-is. */
export class ServiceError extends Error {}

export async function fetchJSON(url, { method = 'GET', body, headers = {}, timeout = 30000 } = {}) {
  const host = new URL(url).host;
  let r;
  try {
    r = await fetch(url, {
      method,
      body,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new ServiceError(`${host} did not respond`);
  }
  if (r.status === 429) throw new ServiceError(`${host} is busy (rate limited)`);
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    // Log details for us; keep the user-facing message short.
    if (detail) console.warn(`[${host}] ${r.status}: ${detail.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300)}`);
    throw new ServiceError(`${host} error ${r.status}`);
  }
  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new ServiceError(`${host} sent an unexpected reply`);
  }
}

/**
 * Try each URL in turn until one works.
 * `onFallback(next, total)` is called before moving on to the next server (1-based).
 */
export async function firstWorking(urls, makeRequest, onFallback = () => {}) {
  let last;
  for (let i = 0; i < urls.length; i++) {
    try {
      return await makeRequest(urls[i]);
    } catch (e) {
      last = e;
      console.warn('[fallback]', urls[i], e.message);
      if (i + 1 < urls.length) onFallback(i + 2, urls.length);
    }
  }
  throw last;
}

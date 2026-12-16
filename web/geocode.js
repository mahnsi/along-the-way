// Address lookup with Photon (OpenStreetMap data). Called from the browser, because Photon
// refuses connections from Cloudflare, where the server part of the app runs.
const PHOTON = 'https://photon.komoot.io';
const CANADA_BBOX = '-141.1,41.6,-52.5,83.2';

function label(p) {
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  return [...new Set([p.name, street, p.city || p.county, p.state].filter(Boolean))].join(', ');
}

async function ask(path, params, signal) {
  const timeout = AbortSignal.timeout(10000);
  let r;
  try {
    r = await fetch(`${PHOTON}${path}?${new URLSearchParams({ ...params, lang: 'en' })}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  if (!r?.ok) throw new Error('Address lookup is not responding. Try again in a minute.');
  return (await r.json()).features || [];
}

/** Matching places in Canada, closest to `near` first: [{label, lat, lon}] */
export async function geocode(q, near, signal) {
  const params = { q: q.slice(0, 120), limit: 6, bbox: CANADA_BBOX, ...(near && { lat: near.lat, lon: near.lon }) };
  return (await ask('/api/', params, signal)).map(f => ({
    label: label(f.properties),
    lat: f.geometry.coordinates[1],
    lon: f.geometry.coordinates[0],
  }));
}

/** The address at a point. */
export async function reverse(lat, lon) {
  const [f] = await ask('/reverse', { lat, lon });
  return { label: f ? label(f.properties) : `${lat.toFixed(5)}, ${lon.toFixed(5)}`, lat, lon };
}

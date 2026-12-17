// Geometry helpers. Points are [lat, lon] arrays unless noted.

const R_EARTH = 6371000;
const rad = d => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversine(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

/** Keep roughly one point every `step` metres (always keeps the first and last point). */
export function resample(coords, step) {
  if (coords.length < 2) return coords.slice();
  const out = [coords[0]];
  let acc = 0;
  for (let i = 1; i < coords.length; i++) {
    acc += haversine(coords[i - 1], coords[i]);
    if (acc >= step) {
      out.push(coords[i]);
      acc = 0;
    }
  }
  const last = coords[coords.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

/**
 * Nearest point on a polyline (local flat-earth approximation).
 * @returns {{dist: number, index: number}} distance in metres and the segment index
 */
export function nearestOnLine(p, line) {
  const k = Math.cos(rad(p[0]));
  const xy = q => [q[1] * k * 111320, q[0] * 110540];
  const P = xy(p);
  if (line.length === 1) {
    const A = xy(line[0]);
    return { dist: Math.hypot(P[0] - A[0], P[1] - A[1]), index: 0 };
  }
  let best = Infinity, index = 0;
  for (let i = 1; i < line.length; i++) {
    const A = xy(line[i - 1]);
    const B = xy(line[i]);
    const dx = B[0] - A[0];
    const dy = B[1] - A[1];
    const L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / L2)) : 0;
    const d = Math.hypot(P[0] - (A[0] + t * dx), P[1] - (A[1] + t * dy));
    if (d < best) { best = d; index = i - 1; }
  }
  return { dist: best, index };
}

/** Shortest distance in metres from point p to a polyline. */
export function distToLine(p, line) {
  return nearestOnLine(p, line).dist;
}

/**
 * Pick up to `n` items spread along the route: split the route into `buckets` stretches,
 * sort each by distance from the route, then take from each stretch in turn.
 * Items need {crow, along} where along is 0..1 position on the route.
 */
export function spreadAlong(items, n, buckets = 8) {
  const groups = Array.from({ length: buckets }, () => []);
  for (const it of items) groups[Math.min(buckets - 1, Math.floor(it.along * buckets))].push(it);
  groups.forEach(g => g.sort((a, b) => a.crow - b.crow));
  const out = [];
  for (let round = 0; out.length < n; round++) {
    let added = false;
    for (const g of groups) {
      if (g[round] && out.length < n) { out.push(g[round]); added = true; }
    }
    if (!added) break;
  }
  return out;
}

/** Bounding box [south, west, north, east] around a line, padded by `padMetres`. */
export function bbox(line, padMetres = 0) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const [lat, lon] of line) {
    s = Math.min(s, lat); n = Math.max(n, lat);
    w = Math.min(w, lon); e = Math.max(e, lon);
  }
  const dLat = padMetres / 110540;
  const dLon = padMetres / (111320 * Math.cos(rad((s + n) / 2)));
  return [s - dLat, w - dLon, n + dLat, e + dLon];
}

/**
 * Search corridor half-width in metres. A detour of D minutes means going out and back,
 * so a place can be at most ~D/2 minutes off the route; scaled by typical speed off the main road.
 */
export function corridorRadius(mode, maxDetourMin) {
  if (mode === 'walk') return Math.round(Math.min(1500, Math.max(150, maxDetourMin * 40)));
  // By transit you walk from a stop, but another line may pass closer.
  if (mode === 'transit') return Math.round(Math.min(3000, Math.max(500, maxDetourMin * 100)));
  return Math.round(Math.min(8000, Math.max(800, maxDetourMin * 400)));
}

/** Google encoded polyline format, for points [lat, lon]. */
export function encodePolyline(points) {
  let out = '';
  let pLat = 0, pLon = 0;
  const enc = v => {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (v >= 0x20) {
      s += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    return s + String.fromCharCode(v + 63);
  };
  for (const [lat, lon] of points) {
    const iLat = Math.round(lat * 1e5);
    const iLon = Math.round(lon * 1e5);
    out += enc(iLat - pLat) + enc(iLon - pLon);
    pLat = iLat;
    pLon = iLon;
  }
  return out;
}

/** The reverse: an encoded polyline back to points [lat, lon]. */
export function decodePolyline(text, precision = 5) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let value = 0, shift = 0, b;
    do {
      b = text.charCodeAt(i++) - 63;
      value |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < text.length) {
    lat += next();
    lon += next();
    out.push([lat / 10 ** precision, lon / 10 ** precision]);
  }
  return out;
}

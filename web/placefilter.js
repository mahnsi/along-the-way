// Which places a search wants, as rules that can be checked here or turned into an Overpass query.
// Used by the server (server/providers/osm.js builds the rules) and the browser (web/localplaces.js checks them).
//
// A spec:
//   sets:  { name: cond }        e.g. { am: ['amenity', '~', '^(restaurant|cafe)$'], sh: ['shop'] }
//   rules: [{ set?, conds }]     a place is wanted if it fits any rule; `set` = it must also fit that set
//   cond:  [key]                 key present
//          [key, '=', value]     exact value
//          [key, '~', pattern]   regular expression; '~i' ignores case
//   line, radius, box            within `radius` metres of the polyline [[lat, lon]…], inside [s, w, n, e]

/** Ontario-copy places that are left out when unnamed: too many, and not stops anyone plans a trip around. */
export const SKIPPED_UNNAMED = {
  amenity: ['parking', 'parking_space', 'parking_entrance', 'bench', 'waste_basket', 'bicycle_parking', 'grit_bin', 'hunting_stand', 'loading_dock'],
  leisure: ['picnic_table', 'outdoor_seating', 'swimming_pool', 'garden'],
  tourism: ['camp_pitch'],
};

export function isSkipped(tags) {
  if (tags.name || tags.brand) return false;
  return Object.entries(SKIPPED_UNNAMED).some(([k, values]) => values.includes(tags[k]));
}

const regexCache = new Map();
function regex(pattern, flags) {
  const key = flags + pattern;
  if (!regexCache.has(key)) regexCache.set(key, new RegExp(pattern, flags));
  return regexCache.get(key);
}

export function condHolds(tags, [key, op, value]) {
  const v = tags[key];
  if (v == null) return false;
  if (!op) return true;
  if (op === '=') return v === value;
  return regex(value, op === '~i' ? 'i' : '').test(v);
}

/** Does a place's tags fit the spec's rules? (Position is checked separately.) */
export function tagsWanted(tags, spec) {
  const inSet = {};
  const fits = name => (inSet[name] ??= condHolds(tags, spec.sets[name]));
  return spec.rules.some(r => (!r.set || fits(r.set)) && r.conds.every(c => condHolds(tags, c)));
}

const R = 6371000;
const rad = d => (d * Math.PI) / 180;

/** Metres from a point to the nearest part of a polyline [[lat, lon]…] (flat-earth, fine at these distances). */
export function distanceToLine(lat, lon, line) {
  const kx = Math.cos(rad(lat)) * rad(1) * R, ky = rad(1) * R;
  let best = Infinity;
  for (let i = 0; i < line.length; i++) {
    const ax = (line[i][1] - lon) * kx, ay = (line[i][0] - lat) * ky;
    if (i === line.length - 1) { best = Math.min(best, Math.hypot(ax, ay)); break; }
    const bx = (line[i + 1][1] - lon) * kx, by = (line[i + 1][0] - lat) * ky;
    const dx = bx - ax, dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export function inBox(lat, lon, [s, w, n, e]) {
  return lat >= s && lat <= n && lon >= w && lon <= e;
}

/** Is the point inside a ring of [lon, lat] points? */
export function inRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

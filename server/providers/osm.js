// OpenStreetMap-based providers: Photon (addresses), OSRM (routes), Overpass (places).
import { fetchJSON, firstWorking, ServiceError } from '../http.js';
import { FOOD_AMENITIES, NAME_SEARCH_KEYS, normalize } from '../match.js';

const PHOTON = 'https://photon.komoot.io';
const CANADA_BBOX = '-141.1,41.6,-52.5,83.2';

const OSRM = {
  drive: ['https://routing.openstreetmap.de/routed-car', 'https://router.project-osrm.org'],
  walk: ['https://routing.openstreetmap.de/routed-foot'],
};

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// ---------- Addresses ----------

function photonLabel(p) {
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const parts = [p.name, street, p.city || p.county, p.state].filter(Boolean);
  return [...new Set(parts)].join(', ');
}

export async function geocode(q, near) {
  const params = new URLSearchParams({ q, limit: '6', lang: 'en', bbox: CANADA_BBOX });
  if (near) {
    params.set('lat', near.lat);
    params.set('lon', near.lon);
  }
  const j = await fetchJSON(`${PHOTON}/api/?${params}`, { timeout: 10000 });
  return j.features.map(f => ({
    label: photonLabel(f.properties),
    lat: f.geometry.coordinates[1],
    lon: f.geometry.coordinates[0],
  }));
}

export async function reverse(lat, lon) {
  const j = await fetchJSON(`${PHOTON}/reverse?lat=${lat}&lon=${lon}&lang=en`, { timeout: 10000 });
  const f = j.features?.[0];
  return { label: f ? photonLabel(f.properties) : `${lat.toFixed(5)}, ${lon.toFixed(5)}`, lat, lon };
}

// ---------- Routes ----------

const ll = p => `${(+p.lon).toFixed(6)},${(+p.lat).toFixed(6)}`;

const busyNote = (what, onNote) => (n, total) => onNote(`${what} server is busy, trying server ${n} of ${total}…`);

export async function route(points, mode, onNote = () => {}) {
  const coords = points.map(ll).join(';');
  return firstWorking(OSRM[mode], async base => {
    const j = await fetchJSON(`${base}/route/v1/driving/${coords}?overview=full&geometries=geojson`);
    if (j.code !== 'Ok') throw new ServiceError('No route found between those places.');
    const r = j.routes[0];
    return {
      coords: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
      duration: r.duration,
      distance: r.distance,
      legs: r.legs.map(l => ({ duration: l.duration, distance: l.distance })),
    };
  }, busyNote('Routing', onNote));
}

/** Durations (s) from `from` to each place and from each place to `to`. */
export async function detourTable(from, to, places, mode, onNote = () => {}) {
  const pts = [from, to, ...places];
  const idx = places.map((_, i) => i + 2);
  const q = `sources=${[0, ...idx].join(';')}&destinations=${[1, ...idx].join(';')}&annotations=duration`;
  return firstWorking(OSRM[mode], async base => {
    const j = await fetchJSON(`${base}/table/v1/driving/${pts.map(ll).join(';')}?${q}`);
    if (j.code !== 'Ok') throw new ServiceError('Could not compute detours.');
    return places.map((_, k) => ({ toPlace: j.durations[0][k + 1], toEnd: j.durations[k + 1][0] }));
  }, busyNote('Routing', onNote));
}

// ---------- Places ----------

// Same trip and wants (e.g. only the time or filters changed) → reuse the last answer.
const PLACE_CACHE_MS = 15 * 60 * 1000;
const RETRY_WAITS_S = [5, 15];
const placeCache = new Map();

const triState = v => (v === 'yes' || v === 'only' ? true : v === 'no' ? false : undefined);

const CATEGORY_KEYS = ['amenity', 'shop', 'leisure', 'tourism', 'healthcare', 'office', 'craft', 'historic', 'club', 'attraction', 'highway', 'natural', 'railway', 'emergency', 'aeroway', 'waterway'];
const categoryOf = t => (CATEGORY_KEYS.map(k => t[k]).find(Boolean) || '').replace(/_/g, ' ');

function normalizePlace(el) {
  const t = el.tags || {};
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  const category = categoryOf(t);
  // Unnamed places (a park, washroom or rest area) get their type as a name.
  const name = t.name || t.brand || (category && category[0].toUpperCase() + category.slice(1));
  if (lat == null || !name) return null;
  return {
    id: `osm:${el.type}/${el.id}`,
    name,
    lat,
    lon,
    category,
    isFood: !!(t.amenity && new RegExp(`^(${FOOD_AMENITIES})$`).test(t.amenity)) || /^(bakery|pastry|confectionery|doughnut|tea)$/.test(t.shop || ''),
    cuisine: t.cuisine ? t.cuisine.replace(/_/g, ' ').replace(/;/g, ', ') : null,
    address: [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city']].filter(Boolean).join(', ') || null,
    website: t.website || t['contact:website'] || null,
    phone: t.phone || t['contact:phone'] || null,
    hours: t.opening_hours ? { osm: t.opening_hours, text: t.opening_hours } : null,
    diet: {
      vegetarian: triState(t['diet:vegetarian']) ?? (triState(t['diet:vegan']) === true ? true : undefined),
      vegan: triState(t['diet:vegan']),
      halal: triState(t['diet:halal']),
      gluten_free: triState(t['diet:gluten_free']),
    },
    driveThrough: triState(t.drive_through),
    _tags: t,
  };
}

/** Does the name or cuisine contain the want's own words (not just a related cuisine)? "chicken" isn't "jerk chicken". */
function exactFor(t, w) {
  const hay = `${t.name || ''} ${t.cuisine || ''}`.toLowerCase().replace(/_/g, ' ');
  const words = w.dishWords.filter(d => d.length > 2);
  return words.length > 0 && words.every(d => hay.includes(d.length > 4 ? d.replace(/(es|s)$/, '') : d));
}

const hasValue = (t, k, v) => (t[k] || '').split(';').some(x => x.trim() === v);
const nameHas = (t, w) => !!w.term && normalize(`${t.name || ''} ${t.brand || ''}`).includes(w.term);

/** Match against dictionary types, e.g. {leisure: 'sports_centre', sport: 'climbing'}. */
export function typeMatch(t, w) {
  for (const { label, tags } of w.types) {
    const pairs = Object.entries(tags);
    if (pairs.every(([k, v]) => hasValue(t, k, v))) return label;
    // Detail tags are often missing: a fitness centre *named* "Moksha Yoga" counts as yoga.
    if (pairs.length > 1 && hasValue(t, ...pairs[0]) && nameHas(t, w)) return label;
  }
  return null;
}

/** Why a place matched a want, or null if it doesn't. `exact: false` = only a related cuisine. */
function whyMatched(t, w) {
  if (w.cuisines && t.cuisine && t.amenity && new RegExp(`^(${FOOD_AMENITIES})$`).test(t.amenity)) {
    if (new RegExp(`(^|;) *(${w.cuisines}) *(;|$)`, 'i').test(t.cuisine.replace(/ (?=[a-z])/gi, '_').replace(/;_/g, ';'))) {
      const exact = exactFor(t, w);
      return { text: `${exact ? 'Cuisine' : 'Related cuisine'}: ${t.cuisine.replace(/_/g, ' ').replace(/;/g, ', ')}`, exact };
    }
  }
  if (w.shops && t.shop && new RegExp(`^(${w.shops})$`).test(t.shop)) {
    return { text: t.shop.replace(/_/g, ' ') + ' store', warn: w.kind === 'item' ? 'stock not confirmed: call ahead' : undefined };
  }
  if (w.amenities && t.amenity && new RegExp(`^(${w.amenities})$`).test(t.amenity)) {
    return { text: t.amenity.replace(/_/g, ' ') };
  }
  const label = typeMatch(t, w);
  if (label && w.kind === 'dish') return { text: label, exact: exactFor(t, w) };
  if (label) return { text: label, warn: w.kind === 'item' && t.shop ? 'stock not confirmed: call ahead' : undefined };
  if (nameHas(t, w)) return { text: `Name matches "${w.want}"` };
  if (w.term && t.cuisine && t.cuisine.toLowerCase().replace(/_/g, ' ').includes(w.term)) {
    return { text: 'Cuisine: ' + t.cuisine.replace(/_/g, ' ') };
  }
  return null;
}

/**
 * One Overpass query for all wants: first select places in the corridor with cheap key filters,
 * then narrow those sets. Returns places per want.
 */
export async function findPlaces({ wants, coarseLine, radius, box, onNote = () => {} }) {
  const lineStr = coarseLine.map(p => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(',');
  const around = `(around:${radius},${lineStr})`;
  const reSafe = s => s.replace(/["\\]/g, '');
  // Name regex that tolerates punctuation between words: "mcdonald s" matches "McDonald's".
  const nameRe = term => reSafe(term).split(' ').join('.{0,2}');

  const amenityTypes = [FOOD_AMENITIES, ...wants.map(w => w.amenities).filter(Boolean)].join('|');
  const needShops = wants.some(w => w.shops || w.nameSearch);
  const nameSearch = wants.some(w => w.nameSearch);
  const sets = [`nwr["amenity"~"^(${amenityTypes})$"]${around}->.am;`];
  if (needShops) sets.push(`nwr["shop"]${around}->.sh;`);
  // Words we don't know (e.g. a brand like "Fit4Less"): also look at names of gyms, hotels, clinics, offices…
  if (nameSearch) NAME_SEARCH_KEYS.forEach((k, i) => sets.push(`nwr["${k}"]${around}->.n${i};`));

  const keep = [];
  for (const w of wants) {
    if (w.cuisines) keep.push(`nwr.am["cuisine"~"${reSafe(w.cuisines)}",i];`);
    if (w.amenities) keep.push(`nwr.am["amenity"~"^(${w.amenities})$"];`);
    for (const { tags } of w.types) {
      const pairs = Object.entries(tags);
      const [k0, v0] = pairs[0];
      const has = ([k, v]) => `["${k}"~"(^|;) *${reSafe(v)} *(;|$)"]`;
      keep.push(`nwr["${k0}"="${reSafe(v0)}"]${pairs.slice(1).map(has).join('')}${around};`);
      if (pairs.length > 1 && w.term) keep.push(`nwr["${k0}"="${reSafe(v0)}"]["name"~"${nameRe(w.term)}",i]${around};`);
    }
    if (w.term) {
      keep.push(`nwr.am["name"~"${nameRe(w.term)}",i];`);
      keep.push(`nwr.am["cuisine"~"${reSafe(w.term.replace(/ /g, '_'))}",i];`);
    }
    if (needShops && w.shops) keep.push(`nwr.sh["shop"~"^(${w.shops})$"];`);
    if (needShops && w.term && (w.kind === 'item' || w.nameSearch)) keep.push(`nwr.sh["name"~"${nameRe(w.term)}",i];`);
    if (w.nameSearch && w.term) {
      NAME_SEARCH_KEYS.forEach((_, i) => {
        keep.push(`nwr.n${i}["name"~"${nameRe(w.term)}",i];`, `nwr.n${i}["brand"~"${nameRe(w.term)}",i];`);
      });
    }
  }

  const bboxStr = box.map(v => v.toFixed(4)).join(',');
  const query = `[out:json][timeout:60][bbox:${bboxStr}];${sets.join('')}(${[...new Set(keep)].join('')});out center tags 800;`;

  const cached = placeCache.get(query);
  if (cached && Date.now() - cached.at < PLACE_CACHE_MS) onNote('Reusing places found a few minutes ago.');
  const fetchOnce = () =>
    firstWorking(OVERPASS, async url => {
      const j = await fetchJSON(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(query),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 70000,
      });
      if (!Array.isArray(j.elements)) throw new ServiceError('Place search returned no data.');
      return j.elements;
    }, busyNote('Place-search', onNote));

  let elements = cached && Date.now() - cached.at < PLACE_CACHE_MS ? cached.elements : null;
  // When every server is busy, back off and retry, as the Overpass servers ask.
  for (let round = 0; !elements; round++) {
    try {
      elements = await fetchOnce();
    } catch (e) {
      if (round >= RETRY_WAITS_S.length) {
        console.warn('[overpass] all servers failed:', e.message);
        throw new ServiceError('The free place-search servers are busy right now. Try again in a minute.');
      }
      const wait = RETRY_WAITS_S[round];
      onNote(`All place-search servers are busy. Trying again in ${wait} s (attempt ${round + 2} of ${RETRY_WAITS_S.length + 1})…`);
      await new Promise(r => setTimeout(r, wait * 1000));
    }
  }
  if (!cached || cached.elements !== elements) {
    placeCache.set(query, { at: Date.now(), elements });
    if (placeCache.size > 100) placeCache.delete(placeCache.keys().next().value);
  }

  const seen = new Set();
  const places = [];
  for (const el of elements) {
    const p = normalizePlace(el);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    places.push(p);
  }
  return wants.map(w => {
    const named = w.preferNames ? places.filter(p => nameHas(p._tags, w)) : [];
    if (named.length) return named.map(p => ({ ...p, why: { text: `Name matches "${w.want}"` } }));
    return places
      .map(p => {
        const why = whyMatched(p._tags, w);
        return why ? { ...p, why } : null;
      })
      .filter(Boolean);
  });
}

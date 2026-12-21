// OpenStreetMap-based providers: OSRM (routes), Overpass (places). Addresses are looked up in the browser: web/geocode.js.
import { tryLast } from '#platform';
import { fetchJSON, firstWorking, ServiceError } from '../http.js';
import { FOOD_AMENITIES, NAME_SEARCH_KEYS, normalize } from '../match.js';
import { SKIPPED_UNNAMED, condHolds, tagsWanted } from '../../web/placefilter.js';

const OSRM = {
  drive: ['https://routing.openstreetmap.de/routed-car', 'https://router.project-osrm.org'],
  walk: ['https://routing.openstreetmap.de/routed-foot'],
};

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
].sort((a, b) => tryLast.includes(new URL(a).host) - tryLast.includes(new URL(b).host));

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
 * What to look for, for all wants at once (see web/placefilter.js): first sets of places picked
 * with cheap key filters, then rules that narrow those sets.
 */
export function placeSpec({ wants, coarseLine, radius, box }) {
  const reSafe = s => s.replace(/["\\]/g, '');
  // Name regex that tolerates punctuation between words: "mcdonald s" matches "McDonald's".
  const nameRe = term => reSafe(term).split(' ').join('.{0,2}');

  const amenityTypes = [FOOD_AMENITIES, ...wants.map(w => w.amenities).filter(Boolean)].join('|');
  const needShops = wants.some(w => w.shops || w.nameSearch);
  const nameSearch = wants.some(w => w.nameSearch);
  const sets = { am: ['amenity', '~', `^(${amenityTypes})$`] };
  if (needShops) sets.sh = ['shop'];
  // Words we don't know (e.g. a brand like "Fit4Less"): also look at names of gyms, hotels, clinics, offices…
  if (nameSearch) NAME_SEARCH_KEYS.forEach((k, i) => { sets[`n${i}`] = [k]; });

  const rules = [];
  const add = (set, ...conds) => rules.push(set ? { set, conds } : { conds });
  for (const w of wants) {
    if (w.cuisines) add('am', ['cuisine', '~i', reSafe(w.cuisines)]);
    if (w.amenities) add('am', ['amenity', '~', `^(${w.amenities})$`]);
    for (const { tags } of w.types) {
      const pairs = Object.entries(tags);
      const [k0, v0] = pairs[0];
      add(null, [k0, '=', reSafe(v0)], ...pairs.slice(1).map(([k, v]) => [k, '~', `(^|;) *${reSafe(v)} *(;|$)`]));
      if (pairs.length > 1 && w.term) add(null, [k0, '=', reSafe(v0)], ['name', '~i', nameRe(w.term)]);
    }
    if (w.term) {
      add('am', ['name', '~i', nameRe(w.term)]);
      add('am', ['cuisine', '~i', reSafe(w.term.replace(/ /g, '_'))]);
    }
    if (needShops && w.shops) add('sh', ['shop', '~', `^(${w.shops})$`]);
    if (needShops && w.term && (w.kind === 'item' || w.nameSearch)) add('sh', ['name', '~i', nameRe(w.term)]);
    if (w.nameSearch && w.term) {
      NAME_SEARCH_KEYS.forEach((_, i) => {
        add(`n${i}`, ['name', '~i', nameRe(w.term)]);
        add(`n${i}`, ['brand', '~i', nameRe(w.term)]);
      });
    }
  }
  const unique = [...new Map(rules.map(r => [JSON.stringify(r), r])).values()];
  const line = coarseLine.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]);
  return { sets, rules: unique, line, radius, box: box.map(v => +v.toFixed(4)) };
}

/** Can the saved Ontario copy answer this? Not if it asks for a kind of place the copy leaves out. */
export function copyCovers(spec) {
  for (const [k, values] of Object.entries(SKIPPED_UNNAMED)) {
    for (const v of values) {
      const place = { [k]: v };
      if (tagsWanted(place, spec) || spec.rules.some(r => r.conds.some(c => c[0] === k && condHolds(place, c)))) return false;
    }
  }
  return true;
}

const qlCond = ([k, op, v]) => (!op ? `["${k}"]` : op === '=' ? `["${k}"="${v}"]` : `["${k}"~"${v}"${op === '~i' ? ',i' : ''}]`);

/** The same spec as one Overpass query. */
export function placeQuery(args) {
  const { sets, rules, line, radius, box } = placeSpec(args);
  const around = `(around:${radius},${line.map(p => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(',')})`;
  const setQl = Object.entries(sets).map(([name, c]) => `nwr${qlCond(c)}${around}->.${name};`);
  const ruleQl = rules.map(r => (r.set ? `nwr.${r.set}${r.conds.map(qlCond).join('')};` : `nwr${r.conds.map(qlCond).join('')}${around};`));
  return `[out:json][timeout:60][bbox:${box.map(v => v.toFixed(4)).join(',')}];${setQl.join('')}(${ruleQl.join('')});out center tags 800;`;
}

/** Run a place query from here. The page normally does this itself (web/places.js); this is the backup. */
export async function fetchElements(query, onNote = () => {}) {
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
      // Overloaded servers can answer with no places and an error in a remark.
      if (!Array.isArray(j.elements) || (!j.elements.length && /error/i.test(j.remark || ''))) throw new ServiceError('Place search returned no data.');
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

  return elements;
}

/** Sort raw Overpass results into places per want. */
export function matchPlaces(elements, wants) {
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

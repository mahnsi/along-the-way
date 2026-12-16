// Everyday words → OpenStreetMap place types, using the community-maintained dictionary behind
// OpenStreetMap's own map editor (npm: @openstreetmap/id-tagging-schema, ISC licence).
// Each entry has a name ("Climbing Gym"), aliases, search terms, and the tags it stands for.
import presets from '@openstreetmap/id-tagging-schema/dist/presets.json' with { type: 'json' };
import enCA from '@openstreetmap/id-tagging-schema/dist/translations/en-CA.json' with { type: 'json' };
import en from '@openstreetmap/id-tagging-schema/dist/translations/en.json' with { type: 'json' };
import enGB from '@openstreetmap/id-tagging-schema/dist/translations/en-GB.json' with { type: 'json' };
import { normalize } from './text.js';

// Canadian words first (used for display), then general and British English.
const WORDS = [enCA, en, enGB].map(file => Object.values(file)[0].presets?.presets || {});

// The dictionary also describes walls, pipelines, road markings... keep places you could stop at.
const PLACE_KEYS = ['amenity', 'shop', 'leisure', 'tourism', 'healthcare', 'craft', 'office', 'historic', 'club', 'attraction'];
const EXTRA_IDS = new Set(['highway/rest_area', 'highway/services', 'natural/beach', 'railway/station', 'emergency/defibrillator']);

const stem = w => (w.length > 3 ? w.replace(/s$/, '') : w);
const stems = text => normalize(text).replace(/\bcenter\b/g, 'centre').split(' ').filter(Boolean).map(stem);

const ENTRIES = Object.entries(presets)
  .filter(([id, p]) => {
    if (p.searchable === false || !p.tags || !Object.keys(p.tags).length) return false;
    if (Object.values(p.tags).includes('*')) return false; // "any shop", "any office"
    return EXTRA_IDS.has(id) || PLACE_KEYS.some(k => k in p.tags);
  })
  .map(([id, p]) => {
    const words = WORDS.map(w => w[id]).filter(Boolean);
    const list = v => (Array.isArray(v) ? v : String(v || '').split(/[,\n]/));
    // "Gym / Fitness Centre" is two names.
    const names = words.flatMap(w => [w.name, ...(w.name || '').split('/'), ...list(w.aliases)]);
    const terms = words.flatMap(w => list(w.terms));
    const uniq = a => [...new Set(a.filter(Boolean).map(x => stems(x).join(' ')).filter(Boolean))];
    return { id, label: words[0]?.name || id, tags: p.tags, names: uniq(names), terms: uniq(terms) };
  });

const contains = (phrase, part) => ` ${phrase} `.includes(` ${part} `);

// Best kind of match first; only the first level with any hits is used.
const LEVELS = [
  { by: 'name', test: (e, q) => e.names.includes(q) },
  { by: 'name', test: (e, q) => e.names.some(n => contains(n, q)) },
  { by: 'term', test: (e, q) => e.terms.includes(q) },
  { by: 'term', test: (e, q) => e.terms.some(t => contains(t, q)) },
];

/** Drop "Climbing Gym"-style entries when the broader type is already in the list. */
function dropNarrower(entries) {
  const covers = (a, b) => a !== b && Object.keys(a.tags).length < Object.keys(b.tags).length &&
    Object.entries(a.tags).every(([k, v]) => b.tags[k] === v);
  return entries.filter(e => !entries.some(o => covers(o, e)));
}

const tidy = entries => {
  const real = entries.filter(e => e.tags.amenity !== 'vending_machine');
  return dropNarrower(real.length ? real : entries).slice(0, 25);
};

// On their own these say nothing about the type of place ("Dollar Store", "Union Station").
const VAGUE = new Set(['store', 'shop', 'station', 'centre', 'house', 'place', 'service', 'office', 'room', 'area', 'public', 'city', 'new', 'big', 'open']);

// Where the dictionary's own answer is missing, too narrow or off for a traveller. Keep this short.
const FIXES = {
  'workout|weights|work out': ['leisure/fitness_centre'],
  'vet|veterinarian|animal hospital': ['amenity/veterinary'],
  'doctor|walk in clinic|walk in|clinic': ['amenity/clinic', 'amenity/doctors'],
  'church': ['amenity/place_of_worship/christian'],
  'mosque|masjid': ['amenity/place_of_worship/muslim'],
  'synagogue': ['amenity/place_of_worship/jewish'],
  'gurdwara': ['amenity/place_of_worship/sikh'],
  'temple': ['amenity/place_of_worship/hindu', 'amenity/place_of_worship/buddhist', 'amenity/place_of_worship/sikh'],
  'cash|cash machine': ['amenity/atm', 'amenity/bank'],
  'bike rental|bicycle rental|bike share': ['amenity/bicycle_rental'],
  'ev charger|ev charging|car charger station': ['amenity/charging_station'],
  'onroute|service centre|rest area|rest stop': ['highway/rest_area', 'highway/services'],
  'barber|haircut|hair salon|hairdresser': ['shop/hairdresser'],
  'laundromat|laundry': ['shop/laundry'],
  'coffee shop|cafe': ['amenity/cafe'],
  'gallery|art gallery': ['tourism/gallery', 'shop/art'],
  'picnic|picnic spot': ['tourism/picnic_site', 'leisure/picnic_table'],
  'movie|movie theatre|movie theater': ['amenity/cinema'],
  'mail': ['amenity/post_office'],
  'lookout|scenic|scenic view': ['tourism/viewpoint'],
  'hotel|motel|inn': ['tourism/hotel', 'tourism/motel', 'tourism/guest_house'],
  'train station': ['railway/station'],
  'bus station|bus terminal': ['amenity/bus_station'],
  'school': ['amenity/school'],
  'college': ['amenity/college'],
  'university': ['amenity/university'],
  'airport': ['aeroway/aerodrome'],
  'waterfall': ['waterway/waterfall'],
};
const byId = new Map(Object.entries(presets).map(([id, p]) => [id, {
  id, label: WORDS.map(w => w[id]?.name).find(Boolean) || id, tags: p.tags,
}]));
const FIX_MAP = new Map(Object.entries(FIXES).flatMap(([words, ids]) =>
  words.split('|').map(w => [stems(w).join(' '), ids.map(id => byId.get(id)).filter(Boolean)])));
export const missingFixIds = Object.values(FIXES).flat().filter(id => !byId.has(id)); // checked by a test

/**
 * @returns {{by: 'name'|'term', exact: boolean, whole?: boolean, fixed?: boolean, entries: {id, label, tags}[]} | null}
 *   exact: the whole phrase is in the dictionary; otherwise only part of it is ("planet fitness").
 *   whole: the phrase is exactly an entry's name. fixed: it's one of the corrections above.
 */
export function lookup(words) {
  const q = stems(words).join(' ');
  if (!q) return null;
  if (FIX_MAP.has(q)) return { by: 'name', exact: true, whole: true, fixed: true, entries: FIX_MAP.get(q) };
  for (const { by, test } of LEVELS) {
    const found = ENTRIES.filter(e => test(e, q));
    if (found.length) return { by, exact: true, whole: test === LEVELS[0].test, entries: tidy(found) };
  }
  // Only part of the phrase is known: use the longest known part.
  const parts = q.split(' ');
  for (let len = parts.length - 1; len > 0; len--) {
    for (let i = parts.length - len; i >= 0; i--) {
      const part = parts.slice(i, i + len).join(' ');
      if (part.length < 3 || VAGUE.has(part)) continue;
      for (const { by, test } of LEVELS.slice(0, 3)) {
        const found = ENTRIES.filter(e => test(e, part));
        if (found.length) return { by, exact: false, entries: tidy(found) };
      }
    }
  }
  return null;
}

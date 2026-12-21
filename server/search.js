// The search pipeline: route → places in a corridor → real detour times → hours, filters.
import * as osm from './providers/osm.js';
import * as transit from './providers/transit.js';
import * as google from './providers/google.js';
import { bbox, corridorRadius, nearestOnLine, resample, spreadAlong } from './geo.js';
import { interpret } from './match.js';
import { openOnArrival } from './hours.js';
import { ServiceError } from './http.js';

const DIETS = ['vegetarian', 'vegan', 'halal', 'gluten_free'];
const MAX_TABLE = 80;
const MAX_TRANSIT = 300; // transit times are worked out here, so more places can be compared
const MAX_RESULTS = 20;

export class InputError extends Error {}

const modeOf = m => (['walk', 'transit'].includes(m) ? m : 'drive');
const MODE_NAME = { drive: 'driving', walk: 'walking', transit: 'transit' };
const isPoint = p => p && Number.isFinite(+p.lat) && Number.isFinite(+p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

export function validate(b) {
  if (!isPoint(b.from) || !isPoint(b.to)) throw new InputError('Choose both a start and a destination.');
  const mode = modeOf(b.mode);
  const maxDetourMin = Math.min(30, Math.max(2, Math.round(+b.maxDetourMin || 10)));
  const wants = (Array.isArray(b.wants) ? b.wants : [])
    .map(w => String(w).trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 5);
  if (!wants.length) throw new InputError('Add at least one thing to look for.');
  const leaveAt = b.leaveAt ? new Date(b.leaveAt) : new Date();
  if (isNaN(leaveAt)) throw new InputError('That departure time is not valid.');
  const diet = (b.filters?.diet || []).filter(d => DIETS.includes(d));
  const provider = b.provider === 'google' ? 'google' : 'osm';
  if (provider === 'google' && !google.enabled()) throw new InputError('Google Places is not set up on this server.');
  return {
    from: { lat: +b.from.lat, lon: +b.from.lon },
    to: { lat: +b.to.lat, lon: +b.to.lon },
    mode,
    maxDetourMin,
    wants,
    leaveAt,
    tzOffset: Number.isFinite(+b.tzOffset) ? +b.tzOffset : new Date().getTimezoneOffset(),
    filters: { diet, driveThrough: !!b.filters?.driveThrough },
    provider,
  };
}

/**
 * Apply filters. Drive-through applies to any place; dietary filters only to places that serve food
 * (and never to store searches for items). Returns {kept, hidden}.
 */
export function applyFilters(places, filters, kind) {
  const dietApplies = filters.diet.length && kind !== 'item';
  if (!dietApplies && !filters.driveThrough) return { kept: places, hidden: 0 };
  const kept = places.filter(p => {
    if (filters.driveThrough && p.driveThrough !== true) return false;
    if (dietApplies && p.isFood) return filters.diet.every(d => p.diet?.[d] === true);
    return true;
  });
  return { kept, hidden: places.length - kept.length };
}

const km = m => `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
const dur = s => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`);

/** Places the page already fetched from OpenStreetMap, if it sent any. */
function givenElements(body) {
  if (!Array.isArray(body.elements)) return null;
  return body.elements.slice(0, 800).filter(e => e && typeof e === 'object' && (!e.tags || Object.values(e.tags).every(v => typeof v === 'string')));
}

/**
 * The page searches in parts, so that the visitor's browser can ask OpenStreetMap for places itself
 * (the main place server refuses connections from Cloudflare):
 *   step 'query'  → {query, spec, leaveAt}: what to ask for, as an Overpass query and as rules the
 *                   page can check against the saved Ontario copy (spec is null if the copy can't answer)
 *   step 'places' → {elements}: ask from here instead, when the browser gets no answer
 *   `elements`    → the rest of the search, with places already found
 * With none of these, it does the whole search.
 *
 * Progress events: {step: 'route'|'places'|'detours', state: 'active'|'note'|'done', message?, note?, detail?}
 */
export async function runSearch(body, progress = () => {}) {
  const q = validate(body);
  const step = (id, state, extra = {}) => progress({ step: id, state, ...extra });
  const noteFor = id => note => step(id, 'note', { note });

  step('route', 'active', { message: `Planning the ${MODE_NAME[q.mode]} route` });
  const byTransit = q.mode === 'transit';
  const base = byTransit ? await transit.route(q.from, q.to, q.leaveAt) : await osm.route([q.from, q.to], q.mode, noteFor('route'));
  step('route', 'done', { detail: `${km(base.distance)} · ${dur(base.duration)}` });
  const line = base.coords;
  const sampled = resample(line, Math.max(30, base.distance / 400));
  const coarse = resample(line, Math.max({ walk: 150, transit: 300, drive: 1000 }[q.mode], base.distance / 60));
  const radius = corridorRadius(q.mode, q.maxDetourMin);
  const box = bbox(line, radius * 1.2);
  const wants = q.wants.map(interpret);

  step('places', 'active', {
    message: `Finding ${q.wants.map(w => `"${w}"`).join(', ')} within ${km(radius)} of the route`,
  });
  let perWant;
  if (q.provider === 'google') {
    perWant = await google.findPlaces({ wants, line: sampled });
  } else {
    const args = { wants, coarseLine: coarse, radius, box };
    const query = osm.placeQuery(args);
    if (body.step === 'query') {
      const spec = osm.placeSpec(args);
      return { query, spec: osm.copyCovers(spec) ? spec : null, leaveAt: q.leaveAt.toISOString() };
    }
    const elements = givenElements(body) || (await osm.fetchElements(query, noteFor('places')));
    if (body.step === 'places') return { elements };
    perWant = osm.matchPlaces(elements, wants);
  }

  // Closest candidates per want (straight-line distance to the route), then one shared detour table.
  const limit = q.provider === 'google' ? radius * 2 : radius * 1.2;
  const maxPlaces = byTransit ? MAX_TRANSIT : MAX_TABLE;
  const perWantCap = Math.max(15, Math.floor(maxPlaces / wants.length));
  // Long trips: spread candidates along the route so they don't all come from the two cities at the ends.
  const buckets = Math.min(10, Math.max(1, Math.round(base.distance / 30000)));
  const nearest = perWant.map(list => {
    const near = list
      .map(p => {
        const { dist, index } = nearestOnLine([p.lat, p.lon], sampled);
        return { ...p, crow: dist, along: index / Math.max(1, sampled.length - 1) };
      })
      .filter(p => p.crow <= limit);
    return spreadAlong(near, perWantCap, buckets);
  });
  const unique = [...new Map(nearest.flat().map(p => [p.id, p])).values()]
    .sort((a, b) => a.crow - b.crow)
    .slice(0, maxPlaces);

  const found = new Set(perWant.flat().map(p => p.id)).size;
  step('places', 'done', {
    detail: found
      ? `${found} matching place${found === 1 ? '' : 's'}${unique.length < found ? `, checking the best ${unique.length}` : ''}`
      : 'none found',
  });

  let times = new Map();
  if (unique.length) {
    step('detours', 'active', { message: `Working out the real extra time for ${unique.length} place${unique.length === 1 ? '' : 's'}` });
    const table = byTransit
      ? await transit.detourTable(q.from, q.to, unique, { leaveAt: q.leaveAt, base, maxDetourMin: q.maxDetourMin })
      : await osm.detourTable(q.from, q.to, unique, q.mode, noteFor('detours'));
    unique.forEach((p, i) => {
      const { toPlace, toEnd } = table[i];
      if (toPlace == null || toEnd == null) return;
      times.set(p.id, { reachSec: toPlace, detourSec: Math.max(0, toPlace + toEnd - base.duration) });
    });
  }

  const results = wants.map((w, i) => {
    let places = nearest[i]
      .filter(p => times.has(p.id))
      .map(p => {
        const t = times.get(p.id);
        const arrival = new Date(q.leaveAt.getTime() + t.reachSec * 1000);
        const { _tags, crow, along, hours, ...rest } = p;
        return {
          ...rest,
          ...t,
          hoursText: hours?.text || null,
          arrival: arrival.toISOString(),
          open: openOnArrival(hours, arrival, q.tzOffset, p),
          menu: (w.kind === 'dish' || w.kind === 'other') && p.isFood
            ? p.website ? { status: 'pending' } : { status: 'unknown', reason: 'No website listed' }
            : null,
        };
      })
      .sort((a, b) => a.detourSec - b.detourSec);

    const { kept, hidden } = applyFilters(places, q.filters, w.kind);
    places = kept;
    let note = null;
    let fit = places.filter(p => p.detourSec <= q.maxDetourMin * 60);
    if (!fit.length && places.length) {
      fit = places.slice(0, 3);
      note = `Nothing within ${q.maxDetourMin} min, so here are the closest.`;
    } else if (!places.length) {
      note = hidden
        ? 'Nothing left after filters.'
        : `No places matching "${w.want}" found near this route. Try a broader word or a bigger detour.`;
    }
    return { want: w.want, kind: w.kind, places: fit.slice(0, MAX_RESULTS), hiddenByFilters: hidden, note };
  });

  const fitting = results.reduce((n, w) => n + w.places.filter(p => p.detourSec <= q.maxDetourMin * 60).length, 0);
  step('detours', 'done', { detail: unique.length ? `${fitting} within ${q.maxDetourMin} min` : 'nothing to check' });

  return {
    provider: q.provider,
    route: { coords: line, duration: base.duration, distance: base.distance },
    timetableDays: base.days || 0, // transit: another day's timetable was used
    leaveAt: q.leaveAt.toISOString(),
    wants: results,
  };
}

/** Route through chosen stops (already in order). */
export async function runTrip(body) {
  const from = body.from, to = body.to;
  if (!isPoint(from) || !isPoint(to)) throw new InputError('Missing start or destination.');
  const stops = (body.stops || []).filter(isPoint).slice(0, 8);
  const mode = modeOf(body.mode);
  if (mode === 'transit') {
    const leaveAt = body.leaveAt ? new Date(body.leaveAt) : new Date();
    if (isNaN(leaveAt)) throw new InputError('That departure time is not valid.');
    return transit.routeVia([from, ...stops, to], leaveAt);
  }
  const r = await osm.route([from, ...stops, to], mode);
  return { coords: r.coords, duration: r.duration, distance: r.distance };
}

export { ServiceError };

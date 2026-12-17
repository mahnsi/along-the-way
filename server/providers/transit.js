// Public transit, from Transitous (https://transitous.org): a free, community-run planner that uses
// transit agencies' own schedules. Its rules: open-source and non-commercial apps only, well under
// 720 requests a day, and a visible link to https://transitous.org/sources/.
import { fetchJSON, ServiceError } from '../http.js';
import { decodePolyline, haversine } from '../geo.js';

const API = 'https://api.transitous.org/api';
const CONTACT = 'AlongTheWay/0.1 (https://map.mahnsi.dev)'; // Transitous asks apps to say who they are
const DAY = 86400_000;
const MAX_MINUTES = 90; // the longest the "times to every stop" request allows
const WALK_SPEED = 1.2; // m/s
const DETOUR_FACTOR = 1.3; // streets aren't straight lines
const MAX_WALK_M = 1500; // to or from a stop, or all the way
const CACHE_MS = 15 * 60_000;

const cache = new Map();
async function ask(path, params) {
  const url = `${API}${path}?${new URLSearchParams(params)}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.reply;
  const reply = fetchJSON(url, { headers: { 'User-Agent': CONTACT } }).catch(e => {
    cache.delete(url);
    console.warn('[transit]', e.message);
    throw new ServiceError('The free transit planner is not responding. Try again in a minute, or use Drive or Walk.');
  });
  cache.set(url, { at: Date.now(), reply });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return reply;
}

const at = p => `${(+p.lat).toFixed(5)},${(+p.lon).toFixed(5)}`;
// Whole minutes, so that repeated searches can reuse answers.
const iso = ms => new Date(Math.ceil(ms / 60_000) * 60_000).toISOString();

/** Minutes between a point and every stop within reach: [{lat, lon, minutes}] */
async function stopTimes(point, ms, maxMinutes, arriveBy) {
  const j = await ask('/v1/one-to-all', { one: at(point), time: iso(ms), maxTravelTime: Math.min(MAX_MINUTES, Math.ceil(maxMinutes)), arriveBy });
  return (j.all || []).map(s => ({ lat: s.place.lat, lon: s.place.lon, minutes: s.duration }));
}

/** Use another day's timetable only if it reaches far more stops than the real day's does. */
export function pickDay(counts) {
  const [today, ...others] = counts; // [{days, stops}], the real day first
  const best = others.reduce((a, b) => (b.stops > a.stops ? b : a), today);
  return best.stops > today.stops * 1.7 + 10 ? best.days : 0;
}

/**
 * Agencies sometimes publish next season's timetable early, which leaves the current days empty.
 * Then the same weekday and time a week later (or earlier) is the best guide.
 * @returns days to add to the real date: 0, 7 or -7
 */
const dayCache = new Map();
async function timetableDay(from, ms) {
  const key = `${(+from.lat).toFixed(1)},${(+from.lon).toFixed(1)},${Math.floor(ms / (3 * 3600_000))}`;
  if (!dayCache.has(key)) {
    const counts = await Promise.all([0, 7, -7].map(async days => ({ days, stops: (await stopTimes(from, ms + days * DAY, 45, false)).length })));
    dayCache.set(key, pickDay(counts));
    if (dayCache.size > 500) dayCache.delete(dayCache.keys().next().value);
  }
  return dayCache.get(key);
}

function readLeg(l, shift) {
  const coords = l.legGeometry?.points ? decodePolyline(l.legGeometry.points, l.legGeometry.precision) : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
  return {
    mode: l.mode,
    line: l.mode === 'WALK' ? null : l.routeShortName || l.displayName || l.routeLongName || '',
    agency: l.agencyName || null,
    headsign: l.headsign || null,
    from: l.from.name,
    to: l.to.name,
    depart: new Date(Date.parse(l.startTime) - shift).toISOString(),
    arrive: new Date(Date.parse(l.endTime) - shift).toISOString(),
    coords,
  };
}

/** The trip that arrives first when leaving at `leaveMs`. */
async function plan(from, to, leaveMs, days) {
  const shift = days * DAY;
  const j = await ask('/v5/plan', { fromPlace: at(from), toPlace: at(to), time: iso(leaveMs + shift), numItineraries: 3 });
  const trips = [...(j.itineraries || []), ...(j.direct || [])]
    .map(t => ({ legs: t.legs, end: Date.parse(t.endTime) - shift }))
    .sort((a, b) => a.end - b.end);
  const best = trips[0];
  // A wait of hours means nothing runs then.
  if (!best || best.end - leaveMs > 5 * 3600_000) throw new ServiceError('No transit trip found between those places at that time.');
  const legs = best.legs.map(l => readLeg(l, shift));
  const coords = legs.flatMap(l => l.coords);
  return { legs, coords, arriveMs: best.end, duration: Math.max(0, (best.end - leaveMs) / 1000), distance: lengthOf(coords) };
}
const lengthOf = coords => coords.reduce((sum, p, i) => (i ? sum + haversine(coords[i - 1], p) : 0), 0);

/** Trip from A to B, waiting included. `days` says which day's timetable was used (0 = the real one). */
export async function route(from, to, leaveAt) {
  const days = await timetableDay(from, leaveAt.getTime());
  return { ...(await plan(from, to, leaveAt.getTime(), days)), days };
}

/** Trip through stops, in order, each part leaving when the last one arrives. */
export async function routeVia(points, leaveAt) {
  const days = await timetableDay(points[0], leaveAt.getTime());
  const parts = [];
  let ms = leaveAt.getTime();
  for (let i = 1; i < points.length; i++) {
    const part = await plan(points[i - 1], points[i], ms, days);
    parts.push(part);
    ms = part.arriveMs;
  }
  return {
    days,
    coords: parts.flatMap(p => p.coords),
    duration: (ms - leaveAt.getTime()) / 1000,
    distance: parts.reduce((n, p) => n + p.distance, 0),
    parts: parts.map(p => ({ arrive: new Date(p.arriveMs).toISOString(), legs: p.legs.map(({ coords, ...l }) => l) })),
  };
}

/** Quickest time in seconds between a place and the far end, by walking to or from one of the stops, or all the way. */
export function viaStops(place, stops, end) {
  const p = [place.lat, place.lon];
  const walk = q => (haversine(p, q) * DETOUR_FACTOR) / WALK_SPEED;
  const limit = (MAX_WALK_M * DETOUR_FACTOR) / WALK_SPEED;
  const dLat = MAX_WALK_M / 110540;
  const dLon = dLat / Math.cos((place.lat * Math.PI) / 180);
  const direct = walk([+end.lat, +end.lon]);
  let best = direct <= limit ? direct : Infinity;
  for (const s of stops) {
    if (Math.abs(s.lat - p[0]) > dLat || Math.abs(s.lon - p[1]) > dLon) continue; // cheap check first
    const w = walk([s.lat, s.lon]);
    if (w <= limit) best = Math.min(best, s.minutes * 60 + w);
  }
  return best === Infinity ? null : Math.round(best);
}

// Giving the way back a little slack matches exact trips best: none misses buses, more counts waiting as travel.
const SLACK_MIN = 5;

/** Estimated seconds from `from` to each place and from each place to `to`, around the time of the trip. */
export async function detourTable(from, to, places, { leaveAt, base, maxDetourMin }) {
  const shift = base.days * DAY;
  const minutes = base.duration / 60 + maxDetourMin;
  const [out, back] = await Promise.all([
    stopTimes(from, leaveAt.getTime() + shift, minutes, false),
    stopTimes(to, base.arriveMs + SLACK_MIN * 60_000 + shift, minutes, true),
  ]);
  return places.map(p => ({ toPlace: viaStops(p, out, from), toEnd: viaStops(p, back, to) }));
}

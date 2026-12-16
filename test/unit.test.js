import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from '../server/match.js';
import { missingFixIds } from '../server/dictionary.js';
import { typeMatch } from '../server/providers/osm.js';
import { pickDay, viaStops } from '../server/providers/transit.js';
import { findDish, isPrivateAddress } from '../server/menu.js';
import { openOnArrival, googlePeriodsOpen } from '../server/hours.js';
import { haversine, distToLine, resample, corridorRadius, decodePolyline, encodePolyline, spreadAlong } from '../server/geo.js';
import { applyFilters, validate } from '../server/search.js';
import { score, ordered, defaultPicks, tripStops } from '../web/rank.js';

// ---------- want matching ----------
test('dishes, items and unknown wants are classified', () => {
  assert.equal(interpret('birria tacos').kind, 'dish');
  assert.match(interpret('birria tacos').cuisines, /mexican/);
  assert.equal(interpret('Ibuprofen').kind, 'item');
  assert.match(interpret('ibuprofen').shops, /pharmacy/);
  assert.equal(interpret('phone charger').kind, 'item');
  assert.equal(interpret('zxqv widget').kind, 'other');
});

const labels = want => interpret(want).types.map(t => t.label);

test('place types come from the OpenStreetMap dictionary', () => {
  assert.deepEqual(missingFixIds, []);
  assert.equal(interpret('gym').kind, 'place');
  assert.deepEqual(interpret('gym').types[0].tags, { leisure: 'fitness_centre' });
  assert.deepEqual(interpret('climbing wall').types[0].tags, { leisure: 'sports_centre', sport: 'climbing' });
  assert.deepEqual(labels('a good tailor near me'), ['Tailor']);
  assert.deepEqual(labels('washroom'), ['Washroom']); // Canadian English
  assert.deepEqual(labels('dog park'), ['Dog Park']); // not every park
  // a full dictionary match beats one word from the short item list ("bike", "shoe")
  assert.deepEqual(labels('bike rental'), ['Bicycle Rental']);
  assert.deepEqual(labels('shoe repair'), ['Shoe Repair Shop']);
});

test('everyday place words all resolve to some type', () => {
  const words = ('yoga,pool,park,playground,ice rink,bowling,arcade,golf,library,bank,atm,post office,parking,car wash,' +
    'hospital,clinic,doctor,dentist,vet,movie,church,mosque,temple,haircut,barber,laundromat,dry cleaner,museum,gallery,' +
    'hotel,lookout,picnic,rest area,gas,gas station,ev charger,drinking water,school,airport,bus station,train station').split(',');
  for (const w of words) assert.ok(interpret(w).types.length, w);
});

test('food and items keep their kinds; brands are searched by name first', () => {
  assert.equal(interpret('cake').kind, 'dish');
  assert.equal(interpret('tamales').kind, 'dish'); // only in the dictionary
  assert.equal(interpret('glasses').kind, 'item');
  assert.equal(interpret('Fit4Less').kind, 'other');
  assert.equal(interpret('Fit4Less').nameSearch, true);
  assert.equal(interpret('Planet Fitness').preferNames, true);
  assert.equal(interpret('Canadian Tire').preferNames, true);
  assert.equal(interpret('gym').nameSearch, false);
});

test('dish cuisines are learned from restaurants and Wikidata', () => {
  const has = (want, cuisine) => {
    const r = interpret(want);
    assert.equal(r.kind, 'dish', want);
    assert.ok(r.cuisines.split('|').includes(cuisine), `${want}: ${r.cuisines}`);
  };
  has('pho', 'vietnamese'); // restaurants named after it
  has('shawarma', 'kebab');
  has('lamb shawarma', 'shawarma');
  has('korean bbq', 'korean');
  has('jollof rice', 'nigerian'); // Wikidata
  has('jerk chicken', 'jamaican');
  assert.ok(!/chicken/.test(interpret('jerk chicken').cuisines)); // KFC doesn't serve it
  has('xiao long bao', 'chinese'); // Wikidata writes it as one word
  has('spaghetti', 'italian'); // not a pasta shop
  has('bulgogi', 'korean'); // correction
});

test('restaurant brands and places are not mistaken for dishes', () => {
  assert.equal(interpret('Tim Hortons').kind, 'other');
  assert.equal(interpret('Burger King').preferNames, true);
  for (const w of ['pub', 'coffee shop', 'mexican restaurant', 'library']) assert.equal(interpret(w).kind, 'place', w);
});

test('detail tags: all must match, or the name must say so', () => {
  const yoga = interpret('yoga');
  assert.ok(typeMatch({ leisure: 'fitness_centre', sport: 'pilates;yoga' }, yoga));
  assert.ok(typeMatch({ leisure: 'fitness_centre', name: 'Moksha Yoga' }, yoga));
  assert.equal(typeMatch({ leisure: 'fitness_centre', name: 'Fit4Less' }, yoga), null);
});

test('plurals match and stopwords are dropped from dish words', () => {
  assert.equal(interpret('dumplings').kind, 'dish');
  assert.deepEqual(interpret('some good birria tacos').dishWords, ['birria', 'tacos']);
});

// ---------- menu text ----------
test('finds dish words close together, allowing plurals and accents', () => {
  const menu = 'Starters ... Tacos de Birria (3) with consommé $14.99 ... Desserts';
  assert.ok(findDish(menu, ['birria', 'tacos']));
  assert.ok(findDish('Our famous birria taco plate', ['birria', 'tacos']));
  assert.ok(findDish('Crème brûlée 9.00', ['creme', 'brulee']));
  assert.equal(findDish('Birria ... ' + 'x '.repeat(200) + ' fish tacos', ['birria', 'tacos']), null);
  assert.equal(findDish('Chicken tacos 12.00', ['birria', 'tacos']), null);
});

test('private network addresses are refused for menu fetching', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.10', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '142.250.72.14', '2607:f8b0::1']) assert.equal(isPrivateAddress(ip), false, ip);
});

// ---------- opening hours ----------
test('OSM hours are checked at the arrival time in the user time zone', () => {
  const offset = new Date('2026-12-14T12:00:00Z').getTimezoneOffset(); // evaluate in this machine's zone
  const at = (h, m = 0) => {
    const d = new Date(2026, 11, 14, h, m); // Monday 14 Dec 2026, local time
    return d;
  };
  const hours = { osm: 'Mo-Fr 09:00-17:00' };
  assert.equal(openOnArrival(hours, at(10), offset), true);
  assert.equal(openOnArrival(hours, at(18), offset), false);
  assert.equal(openOnArrival(null, at(10), offset), null);
  assert.equal(openOnArrival({ osm: 'not real hours !!' }, at(10), offset), null);
});

test('Google periods, including past midnight and 24/7', () => {
  const periods = [{ open: { day: 5, hour: 18, minute: 0 }, close: { day: 6, hour: 2, minute: 0 } }]; // Fri 18:00 → Sat 02:00
  assert.equal(googlePeriodsOpen(periods, new Date(2026, 11, 18, 23, 0)), true); // Fri 23:00
  assert.equal(googlePeriodsOpen(periods, new Date(2026, 11, 19, 1, 30)), true); // Sat 01:30
  assert.equal(googlePeriodsOpen(periods, new Date(2026, 11, 19, 3, 0)), false);
  assert.equal(googlePeriodsOpen([{ open: { day: 0, hour: 0, minute: 0 } }], new Date()), true);
});

// ---------- geometry ----------
test('distances and corridor maths', () => {
  const toronto = [43.6532, -79.3832], ottawa = [45.4215, -75.6972];
  const d = haversine(toronto, ottawa);
  assert.ok(d > 350000 && d < 360000, `Toronto–Ottawa ${d}`);
  const line = [[43.0, -79.0], [43.0, -78.0]];
  const off = distToLine([43.01, -78.5], line);
  assert.ok(off > 1000 && off < 1200, `~1.1 km off the line, got ${off}`);
  assert.ok(resample([[43, -79], [43, -78.99], [43, -78.98], [43, -78]], 5000).length <= 3);
  assert.equal(corridorRadius('walk', 10), 400);
  assert.equal(corridorRadius('drive', 10), 4000);
  assert.equal(corridorRadius('drive', 30), 8000);
});

test('candidates are spread along the route, not bunched at one end', () => {
  const items = [
    ...Array.from({ length: 20 }, (_, i) => ({ id: `start${i}`, crow: i, along: 0.01 })),
    { id: 'middle', crow: 500, along: 0.5 },
    { id: 'end', crow: 300, along: 0.99 },
  ];
  const picked = spreadAlong(items, 5, 4).map(x => x.id);
  assert.ok(picked.includes('middle') && picked.includes('end'));
  assert.equal(picked.length, 5);
});

test('Google polyline encoding matches the reference example', () => {
  assert.equal(encodePolyline([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
});

// ---------- search helpers ----------
test('filters hide restaurants without the info, never stores', () => {
  const places = [
    { id: 'a', isFood: true, diet: { vegan: true }, driveThrough: true },
    { id: 'b', isFood: true, diet: {}, driveThrough: undefined },
    { id: 'c', isFood: false, diet: {} },
  ];
  const r = applyFilters(places, { diet: ['vegan'], driveThrough: false }, 'dish');
  assert.deepEqual(r.kept.map(p => p.id), ['a', 'c']);
  assert.equal(r.hidden, 1);
  assert.equal(applyFilters(places, { diet: ['vegan'], driveThrough: false }, 'item').hidden, 0);
});

test('input validation', () => {
  const ok = validate({ from: { lat: 43.6, lon: -79.4 }, to: { lat: 45.4, lon: -75.7 }, wants: ['pho', ' ', 'x'.repeat(100)], maxDetourMin: 99 });
  assert.equal(ok.maxDetourMin, 30);
  assert.equal(ok.wants.length, 2);
  assert.equal(ok.wants[1].length, 60);
  assert.throws(() => validate({ from: { lat: 43.6, lon: -79.4 }, to: { lat: 45.4, lon: -75.7 }, wants: [] }));
  assert.throws(() => validate({ from: null, to: { lat: 1, lon: 1 }, wants: ['pho'] }));
});

// ---------- ranking ----------
const P = (id, min, extra = {}) => ({ id, detourSec: min * 60, reachSec: 0, open: true, ...extra });

test('smart ranking prefers confirmed menus and open places', () => {
  const a = P('a', 3, { menu: { status: 'not_found' } });
  const b = P('b', 6, { menu: { status: 'on' } });
  const c = P('c', 1, { open: false });
  assert.deepEqual(ordered([a, b, c]).map(p => p.id), ['b', 'a']); // c hidden: closed
  assert.deepEqual(ordered([a, b, c], 'detour', true).map(p => p.id), ['c', 'a', 'b']);
  assert.ok(score(b) < score(a));
});

test('one place serving two wants is picked for both', () => {
  const shared = P('s', 3);
  const lists = [[P('x', 1), shared], [P('y', 1), { ...shared }]];
  assert.deepEqual(defaultPicks(lists), ['s', 's']);
  // ...unless the user picked by hand
  assert.deepEqual(defaultPicks(lists, { 0: 'x' }), ['x', 'y']);
  const stops = tripStops(lists, ['s', 's']);
  assert.equal(stops.length, 1);
  assert.deepEqual(stops[0].wants, [0, 1]);
});

test('encoded lines survive a round trip', () => {
  const line = [[43.65, -79.4], [43.6612, -79.4234], [43.7, -79.5]];
  assert.deepEqual(decodePolyline(encodePolyline(line)), line);
});

test('transit borrows another week only when the real day is missing', () => {
  assert.equal(pickDay([{ days: 0, stops: 49 }, { days: 7, stops: 1794 }, { days: -7, stops: 49 }]), 7);
  assert.equal(pickDay([{ days: 0, stops: 1500 }, { days: 7, stops: 1794 }, { days: -7, stops: 1600 }]), 0);
  assert.equal(pickDay([{ days: 0, stops: 0 }, { days: 7, stops: 0 }, { days: -7, stops: 0 }]), 0);
});

test('transit time is the best stop plus the walk, and unknown when out of reach', () => {
  const place = { lat: 43.65, lon: -79.4 }, far = { lat: 43.9, lon: -79.9 };
  const stops = [{ lat: 43.651, lon: -79.4, minutes: 20 }, { lat: 43.65, lon: -79.4, minutes: 25 }];
  const s = viaStops(place, stops, far);
  assert.ok(s > 20 * 60 && s < 23 * 60, String(s));
  assert.equal(viaStops(place, [{ ...far, minutes: 5 }], far), null);
  assert.ok(viaStops(place, [], { lat: 43.651, lon: -79.4 }) < 180); // close enough to walk
});

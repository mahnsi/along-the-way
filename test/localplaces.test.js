import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { copyCovers, placeSpec } from '../server/providers/osm.js';
import { interpret } from '../server/match.js';
import { distanceToLine, inRing, isSkipped, tagsWanted } from '../web/placefilter.js';
import { findLocal, forget } from '../web/localplaces.js';

const line = [[43.6547, -79.4005], [43.6465, -79.4637]]; // Kensington Market → High Park
const box = [43.62, -79.49, 43.68, -79.37];
const specFor = (...wants) => placeSpec({ wants: wants.map(interpret), coarseLine: line, radius: 1000, box });

test('rules pick the same kinds of places the Overpass query asks for', () => {
  const gym = specFor('gym');
  assert.ok(tagsWanted({ leisure: 'fitness_centre', name: 'Fit4Less' }, gym));
  assert.ok(!tagsWanted({ shop: 'clothes', name: 'Gap' }, gym));
  const ramen = specFor('ramen');
  assert.ok(tagsWanted({ amenity: 'restaurant', cuisine: 'ramen', name: 'Kinton Ramen' }, ramen));
  assert.ok(!tagsWanted({ amenity: 'pharmacy', name: 'Ramen Pharmacy' }, ramen), 'a name alone counts only within food places');
  const brand = specFor('Fit4Less');
  assert.ok(tagsWanted({ leisure: 'fitness_centre', name: 'Fit4Less Dundas' }, brand));
  assert.ok(tagsWanted({ leisure: 'fitness_centre', brand: 'FIT4LESS' }, brand), 'names ignore case');
});

test('the copy is not used for kinds of places it leaves out', () => {
  assert.equal(copyCovers(specFor('gym')), true);
  assert.equal(copyCovers(specFor('pizza', 'washroom')), true);
  assert.equal(copyCovers(specFor('parking')), false);
  assert.equal(copyCovers(specFor('coffee', 'bench')), false);
  assert.ok(isSkipped({ amenity: 'parking' }));
  assert.ok(!isSkipped({ amenity: 'parking', name: 'Green P' }));
});

test('distance to a route and inside an outline', () => {
  assert.ok(distanceToLine(43.6506, -79.432, line) < 100, 'on the line');
  assert.ok(Math.abs(distanceToLine(43.6596, -79.432, line) - 1000) < 60, 'about 1 km north of it');
  const square = [[-80, 43], [-79, 43], [-79, 44], [-80, 44]];
  assert.ok(inRing(43.5, -79.5, square));
  assert.ok(!inRing(45, -79.5, square));
});

// A tiny saved copy: one square holding three places.
const META = { date: '2026-12-20', size: 0.05, ring: [[-80, 43], [-79, 43], [-79, 44], [-80, 44]], squares: ['873_-1589'] };
const SQUARE = [
  ['n1', 43.6506, -79.432, { leisure: 'fitness_centre', name: 'Near Gym' }],
  ['w2', 43.668, -79.432, { leisure: 'fitness_centre', name: 'Too Far Gym' }], // ~2 km off the route
  ['n3', 43.651, -79.44, { shop: 'clothes', name: 'Not a gym' }],
];
let requests;
function serve(files) {
  requests = [];
  globalThis.fetch = async url => {
    requests.push(url);
    return url in files ? new Response(JSON.stringify(files[url])) : new Response('', { status: 404 });
  };
}
beforeEach(() => forget());

test('finds wanted places near the route from the saved squares', async () => {
  serve({ '/tiles/meta.json': META, '/tiles/0.05/873_-1589.json': SQUARE });
  const got = await findLocal(specFor('gym'));
  assert.equal(got.date, '2026-12-20');
  assert.deepEqual(got.elements, [{ type: 'node', id: 1, lat: 43.6506, lon: -79.432, tags: { leisure: 'fitness_centre', name: 'Near Gym' } }]);
  await findLocal(specFor('gym'));
  assert.equal(requests.filter(u => u.includes('873_')).length, 1, 'squares are reused');
});

test('falls back (null) when the copy cannot answer', async () => {
  assert.equal(await findLocal(null), null, 'the server said the copy leaves this out');
  serve({});
  assert.equal(await findLocal(specFor('gym')), null, 'no saved copy on this site');
  forget();
  serve({ '/tiles/meta.json': { ...META, ring: [[-76, 45], [-75, 45], [-75, 46], [-76, 46]] } });
  assert.equal(await findLocal(specFor('gym')), null, 'route outside the outline');
  forget();
  serve({ '/tiles/meta.json': META });
  assert.equal(await findLocal(specFor('gym')), null, 'a square failed to load');
});

// Google Places (New) Text Search with "search along route".
// Only place search uses Google; addresses and routes stay on OpenStreetMap.
// Billed per request: see PLAN.md. The key never leaves the server.
import { fetchJSON, ServiceError } from '../http.js';
import { encodePolyline, resample } from '../geo.js';

const URL_ = 'https://places.googleapis.com/v1/places:searchText';
const FIELDS = [
  'places.id',
  'places.displayName',
  'places.location',
  'places.shortFormattedAddress',
  'places.primaryType',
  'places.primaryTypeDisplayName',
  'places.regularOpeningHours',
  'places.websiteUri',
  'places.nationalPhoneNumber',
  'places.servesVegetarianFood',
].join(',');

const FOODISH = /restaurant|cafe|coffee|bakery|bar|food|meal|ice_cream|dessert|pizza|sandwich/;

export function enabled() {
  return !!process.env.GOOGLE_API_KEY;
}

export async function findPlaces({ wants, line }) {
  if (!enabled()) throw new ServiceError('Google Places is not set up on this server.');
  // Keep the polyline short enough for the request.
  let pts = line;
  for (let step = 200; pts.length > 400; step *= 2) pts = resample(line, step);
  const encodedPolyline = encodePolyline(pts);

  return Promise.all(
    wants.map(async w => {
      const j = await fetchJSON(URL_, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': process.env.GOOGLE_API_KEY,
          'X-Goog-FieldMask': FIELDS,
        },
        body: JSON.stringify({
          textQuery: w.want,
          regionCode: 'CA',
          languageCode: 'en',
          pageSize: 20,
          searchAlongRouteParameters: { polyline: { encodedPolyline } },
        }),
      });
      return (j.places || []).map(p => {
        const type = p.primaryType || '';
        return {
          id: `google:${p.id}`,
          name: p.displayName?.text || 'Unnamed place',
          lat: p.location.latitude,
          lon: p.location.longitude,
          category: p.primaryTypeDisplayName?.text || type.replace(/_/g, ' '),
          isFood: FOODISH.test(type),
          cuisine: null,
          address: p.shortFormattedAddress || null,
          website: p.websiteUri || null,
          phone: p.nationalPhoneNumber || null,
          hours: p.regularOpeningHours
            ? { periods: p.regularOpeningHours.periods || [], text: (p.regularOpeningHours.weekdayDescriptions || []).join('; ') }
            : null,
          diet: { vegetarian: p.servesVegetarianFood, vegan: undefined, halal: undefined, gluten_free: undefined },
          driveThrough: undefined,
          why: { text: `Google match for "${w.want}"`, warn: w.kind === 'item' ? 'stock not confirmed: call ahead' : undefined },
        };
      });
    }),
  );
}

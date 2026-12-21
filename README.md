# Along the Way

Find stops on a trip from A to B that don't take you far out of your way:
a restaurant that serves a particular dish, or a store that would carry a particular item.

- [REQUIREMENTS.md](REQUIREMENTS.md): what v1 must do
- [PLAN.md](PLAN.md): design and decisions

## Run it

Needs Node 22 or newer.

```bash
npm install
npm run dev        # http://localhost:3000, restarts on changes
npm test           # unit tests
```

Optional: copy `.env.example` to `.env` to change the port or add a Google key.

## How it works

1. **Route**: OSRM (OpenStreetMap Germany servers for car and foot).
   For transit, trips and times come from Transitous (`server/providers/transit.js`), which uses the agencies' schedules.
   Extra time is estimated from its "times to every stop" lookups; the chosen trip is looked up exactly.
   If an agency hasn't published that day, the same weekday a week away is used and the page says so.
2. **Places**: matching places in a corridor around the route; its width depends on travel mode and max extra time.
   In Ontario, the browser looks them up in the app's own saved copy of OpenStreetMap's places (`web/localplaces.js`),
   which takes a second or two. The server turns the search into rules (`web/placefilter.js`) that the browser
   checks against the squares along the route.
   Elsewhere, or for kinds of places the copy leaves out (unnamed parking spots, benches, backyard pools and the like),
   the same search goes as one Overpass query to the public place servers. The visitor's browser sends it to the main
   server (`web/places.js`), because that server refuses Cloudflare. If there's no answer within 4 seconds, the app's
   server also tries, and the first answer wins.
   Place types ("gym", "tailor", "climbing wall") are looked up in OpenStreetMap's community dictionary
   (`@openstreetmap/id-tagging-schema`); `npm update` brings in new entries.
   Dishes are matched to cuisines learned from about 21,000 Canadian restaurant names and tags (OpenStreetMap)
   and about 13,700 dish names (Wikidata). Both lists ship in `server/data/`, so searches don't look them up online.
   `npm run learn` downloads fresh copies; the free servers are often busy, so it can take a while, and can be re-run to resume.
3. **Real detours**: one OSRM table call gives time start→place and place→end for each candidate.
4. **Menus**: for dishes, the server reads the restaurant's own website (and linked menu pages / PDFs)
   and looks for the dish words. Cached 7 days in `server/.cache/`.
5. **Hours**: OpenStreetMap `opening_hours`, checked at your arrival time.

All lookups are free public services with fair-use limits. They can be slow or busy;
the app retries mirrors and says so when they are.

## Deploy

Runs as a Cloudflare Worker at https://map.mahnsi.dev (settings in `wrangler.jsonc`).

```bash
npm run deploy
```

### Ontario places copy

The saved copy lives in `web/tiles/` and is not in git. Build it before the first deploy, and refresh it
about once a month (it then shows places as of the download date):

```bash
npm run places
```

This downloads Geofabrik's Ontario extract (about 1 GB, kept in `.cache/places/`), pulls out the places with
pyosmium (installed into `.cache/places/venv`), and cuts them into about 6,700 small files of 5 × 4 km.
It takes about 15 minutes and 1.5 GB of memory, and needs Python 3. Deploy afterwards to publish the new copy.
Without `web/tiles/`, the app still works, using only the public place servers.

On Cloudflare, found menus are cached in each data centre instead of `server/.cache/`, and each visitor
can start about 15 searches a minute so the free map services aren't overloaded.

## Google Places (optional)

Set `GOOGLE_API_KEY` in `.env` (Places API (New) enabled). A "Place data" picker then appears
with OpenStreetMap, Google, and Compare. Only place search uses Google; routes stay on OSRM.
Before turning this on for friends, set a daily quota on the key and add a shared password
(the app link is open). The Google provider is written but has not been tested with a real key yet.

## Layout

```
server/
  index.js            runs the app on this computer
  app.js              the API
  platform.js         files, DNS and menu cache (worker/platform.js on Cloudflare)
  search.js           search pipeline
  match.js            want → what to look for (short list for store items and corrections)
  dictionary.js       place types from OpenStreetMap's own dictionary, plus a few corrections
  dishes.js           dish → cuisine, learned from data/
  data/               restaurant and dish lists made by `npm run learn`
  menu.js             website menu check (public sites only)
  hours.js            open on arrival
  geo.js              geometry helpers
  providers/osm.js    OSRM, Overpass, and the place search as rules
  providers/transit.js Transitous
  providers/google.js Google Places "search along route"
scripts/              the `npm run learn` downloads, and `npm run places` (build-places.js, places/extract.py)
worker/               Cloudflare version of the server's entry point
web/                  static front end (Leaflet map); also looks up addresses with Photon
  localplaces.js      places from the saved Ontario copy
  placefilter.js      search rules, shared with the server
  places.js           places from the public Overpass servers
  tiles/              the saved Ontario copy (built, not in git)
test/                 unit tests (node --test)
```

## Licence

The code is [MIT](LICENSE). The data files have their own terms: `server/data/cuisines.tsv` is from
OpenStreetMap ([ODbL](https://opendatacommons.org/licenses/odbl/), © OpenStreetMap contributors) and
`server/data/dishes.tsv` is from Wikidata (CC0). The saved places in `web/tiles/` are from OpenStreetMap
via Geofabrik ([ODbL](https://opendatacommons.org/licenses/odbl/), © OpenStreetMap contributors). Transit data comes from
[Transitous](https://transitous.org/sources/), which allows only open-source, non-commercial apps with light use.
If you run your own copy, change the contact address in `server/providers/transit.js`.

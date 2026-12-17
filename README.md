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
2. **Places**: one Overpass query finds matching places in a corridor around the route.
   The visitor's browser sends it to the main OpenStreetMap place server (`web/places.js`), because that server
   refuses Cloudflare. If there's no answer within 4 seconds, the app's server also tries, and the first answer wins.
   Its width depends on travel mode and max extra time.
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
  providers/osm.js    OSRM, Overpass
  providers/transit.js Transitous
  providers/google.js Google Places "search along route"
scripts/              the `npm run learn` downloads
worker/               Cloudflare version of the server's entry point
web/                  static front end (Leaflet map); also looks up addresses with Photon
test/                 unit tests (node --test)
```

## Licence

The code is [MIT](LICENSE). The data files have their own terms: `server/data/cuisines.tsv` is from
OpenStreetMap ([ODbL](https://opendatacommons.org/licenses/odbl/), © OpenStreetMap contributors) and
`server/data/dishes.tsv` is from Wikidata (CC0). Transit data comes from
[Transitous](https://transitous.org/sources/), which allows only open-source, non-commercial apps with light use.
If you run your own copy, change the contact address in `server/providers/transit.js`.

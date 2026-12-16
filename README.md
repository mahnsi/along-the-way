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
2. **Places**: one Overpass query finds matching places in a corridor around the route.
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

## Google Places (optional)

Set `GOOGLE_API_KEY` in `.env` (Places API (New) enabled). A "Place data" picker then appears
with OpenStreetMap, Google, and Compare. Only place search uses Google; routes stay on OSRM.
Before turning this on for friends, set a daily quota on the key and add a shared password
(the app link is open). The Google provider is written but has not been tested with a real key yet.

## Layout

```
server/
  index.js            Express app and API
  search.js           search pipeline
  match.js            want → what to look for (short list for store items and corrections)
  dictionary.js       place types from OpenStreetMap's own dictionary, plus a few corrections
  dishes.js           dish → cuisine, learned from data/
  data/               restaurant and dish lists made by `npm run learn`
  menu.js             website menu check (public sites only)
  hours.js            open on arrival
  geo.js              geometry helpers
  providers/osm.js    Photon, OSRM, Overpass
  providers/google.js Google Places "search along route"
scripts/              the `npm run learn` downloads
web/                  static front end (Leaflet map)
test/                 unit tests (node --test)
```

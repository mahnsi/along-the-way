# Along the Way: plan

Find stops on a trip from A to B that don't take you far out of your way.

## Decisions so far

| Topic | Choice |
|---|---|
| Platform | Web app (works on phone and computer) |
| Place data | Free OpenStreetMap now. Google Places can be switched on with one setting for testing |
| Menus | Check the dish against the restaurant's own website menu (free text search) |
| Stock | Match by store type only ("pharmacy carries ibuprofen"), labelled "call ahead" |
| Audience | Friends / small group, shared by link |
| Travel | Driving and walking |
| Searches | Several wants per trip (e.g. "ramen, ibuprofen") |
| Extras | Use my location, open-now filter, address autocomplete |
| Server | A small Node server: reads restaurant websites and will hold the Google key later |
| Hosting | Decide later; run locally first |
| Region | Canada: kilometres, Canadian addresses. English only (no French matching) |
| Trip time | Leaving now by default, with an optional "Leave at" time |
| Ranking | Smart mix of added time, "On menu" and open on arrival; sort menu to switch |
| Layout | Map on top, list below (phone and computer) |
| Filters | Dietary (vegetarian, vegan, halal, gluten-free) and drive-through |
| Access | Open link, no password or accounts (revisit before turning Google on) |
| Saving | Share-a-trip link only; nothing stored on a server |

## What a user does

1. Enters **From** (or taps "Use my location") and **To**, with suggestions as they type.
2. Picks **Drive** or **Walk**, a **max extra time** (e.g. 10 min), and optionally **Leave at** (default: now).
3. Adds one or more **wants**: "birria tacos", "ibuprofen", "phone charger".
   Optional filters for restaurants: **vegetarian / vegan / halal / gluten-free**, **drive-through**.
4. Sees the route on the map (top of the screen) and, for each want, a short list below,
   ordered by a smart mix of added minutes, menu match and being open on arrival
   (a sort menu switches to "least added time" or "best match").
   Restaurants get a menu badge: **"On menu"** (dish found on their website), **"Menu checked, not found"**,
   or **"Menu unknown"** (no website, or the menu is a photo).
   Places closed when you'd arrive are hidden unless "Show closed" is ticked.
5. Picks one place per want (the best is preselected). The app shows the full trip
   through all chosen stops, the **total added time**, and an "Open in Google Maps" link.
6. Taps **Share trip** to copy a link that reopens the same trip, wants, filters and chosen stops
   (all stored in the link itself).

## How it works

1. **Address lookup:** Photon (komoot) for autocomplete as you type; it permits that use, unlike Nominatim.
2. **Route:** OSRM. Driving uses the public car server; walking uses the OpenStreetMap
   Germany foot server, since the main demo server only does cars.
3. **Understanding a want:** a word list maps each want to place tags
   (dish → cuisine, item → store types, e.g. "charger" → electronics / phone shops).
   Anything unknown falls back to matching the place's name or cuisine text.
4. **Finding places:** one Overpass query per trip fetches places in a corridor around the route,
   whose width depends on travel mode and max extra time. All wants share that query.
5. **Real detour:** for the closest ~40 candidates per want, one OSRM table call gets
   time A→place and place→B; added time = those two minus the normal trip.
6. **Menu check:** for the top ~10 restaurants per dish that list a website, the server opens the site,
   follows a link named "menu" if there is one, reads the text (and text-based PDF menus), and looks for the
   dish words, allowing for plurals and spelling variants ("tacos de birria"). Results are cached for a week.
   Restaurants with the dish on their menu move up the list.
7. **Open on arrival:** the `opening_hours` library checks each place's hours at your
   *arrival* time (departure time + time to reach it). Places with no hours listed are shown, marked "hours unknown".
8. **Filters:** dietary uses OpenStreetMap `diet:*` tags and the menu text (e.g. "vegan", "halal");
   drive-through uses the `drive_through=yes` tag. Untagged places are hidden when a filter is on,
   with a note saying how many were left out for missing info.
9. **Smart ranking:** score = added minutes, with bonuses for "On menu" and open on arrival,
   and a penalty for "Checked, not found" and unknown hours.
10. **Several wants:** best place per want, put in order along the route, one route call
   for the true total added time. If one place covers two wants (a supermarket with a pharmacy), prefer it.

## Switching to Google for testing

All place, address and route lookups go through "providers" with the same inputs and outputs.
A setting in the server's config file picks which ones are used:

```
PLACES_PROVIDER=osm        # or: google
GOOGLE_API_KEY=            # only needed for google; stays on the server, never sent to browsers
```

With `google`, place search uses Google's "search along route", with the same ranking, menu check and UI.
A **compare mode** runs both on the same trip side by side, so you can judge whether Google is worth it.
Expected cost for a small group: within Google's free monthly allowance (see the pricing notes in our chat).

## Code layout

```
server/
  index.js              serves the web app, small API: /api/search, /api/menu-check
  providers/osm.js      Photon + OSRM + Overpass
  providers/google.js   Google Places (off until a key is set)
  menu.js               fetch website, find menu page, extract text/PDF, match dish, cache
  .env                  provider choice and keys (not shared)
web/
  index.html, styles.css
  app.js                UI, map, state, results
  match.js              want → tags word list
  detour.js             corridor, distances, detour ranking, multi-stop
```

## Build order

1. Server skeleton; layout, map, From/To with autocomplete and "Use my location", Drive/Walk route.
2. Single want: corridor search, detour ranking, results list and map pins.
3. Menu check with badges and caching.
4. Open-on-arrival with "Leave at", dietary and drive-through filters, smart ranking.
5. Several wants, trip summary, Google Maps link, share-a-trip link.
6. Google provider and compare mode (tested once you have a key).
7. Error handling for busy public servers (mirrors, clear messages), mobile layout.
8. Test with real trips (driving between cities, a walk across town).

## Known limits (v1)

- Menu check only works for restaurants that list a website with a text or text-PDF menu.
  Photo menus, and menus only on delivery apps, show "Menu unknown".
- Some restaurant sites block automated reading or load menus with scripts; those also show "Menu unknown".
- Stock is never confirmed.
- English only: French-only menus in Quebec will often show "Checked, not found" or "Menu unknown".
- Dietary and drive-through info is often missing in OpenStreetMap, so filters can hide good places.
- The open link has no protection: add a shared password before turning on a Google key.
- Free public servers are slow at busy times (searches can take 20–40 s) and have fair-use limits:
  fine for a handful of friends, not for heavy use.

## Later

- **Read photo menus** with an AI model (small per-menu cost).
- **Real stock** for chains that publish it (e.g. Kroger).
- **Hosting** on a small host such as Render or Fly.io (needs to run the Node server).

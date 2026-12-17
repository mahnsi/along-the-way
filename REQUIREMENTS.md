# Along the Way: requirements (v1)

A web app for finding stops on a trip from A to B that don't take you far out of your way:
a place that serves a particular dish, a store that would carry a particular item, or a type of place
(a gym, park, bank, washroom…) or a named place ("Fit4Less").

See [PLAN.md](PLAN.md) for the design and build order. This file says **what** v1 must do.

## Users and context

- A small group of friends, sharing one link. No accounts, no password (v1).
- Mostly used in **Canada**, in **English**, on phones and computers.
- Runs locally first; must be deployable later to a small Node host.

## Functional requirements

### Trip input

- **FR-1 From / To.** Text fields with address suggestions as you type (after 3 characters),
  biased to Canada and to the user's location when known.
- **FR-2 Use my location.** A button fills **From** with the device's current location
  (browser location permission), shown as a readable address.
- **FR-3 Travel mode.** Drive, Walk or Transit. Route, detours and search area follow the mode.
- **FR-4 Max extra time.** A slider, 2–30 minutes (default 10).
- **FR-5 Leave at.** Defaults to "now"; the user can set a date and time instead.
- **FR-6 Wants.** One or more things to find, each a free-text entry
  (e.g. "birria tacos", "ibuprofen", "phone charger"). At least 1, at most 5.
- **FR-7 Filters.** Vegetarian, vegan, halal, gluten-free (apply to places that serve food), drive-through (any place).
  Off by default. "Show closed places" toggle, off by default.

### Search and results

- **FR-8 Route.** Show the route from From to To on the map, with trip time and distance in kilometres.
- **FR-9 Understanding a want.** Each want is classed as **food & drink** (places that serve it),
  an **item** (store search by store type), a **place** type (gym, tailor, library, washroom…, looked up in
  OpenStreetMap's community dictionary) or **other** (search by name or brand across all kinds of places).
- **FR-10 Candidates.** Find matching places within a corridor around the route.
  Corridor width depends on mode and max extra time.
- **FR-11 Real added time.** For each shown place, compute the real extra travel time:
  (time From→place + place→To) − normal trip time. Show it as "+N min".
- **FR-12 Results per want.** A list per want, up to 15 places within the max extra time.
  If none fit, show the 3 closest with a note.
- **FR-13 Place details.** Name, type, address (if known), added time, time into the trip,
  hours, website, phone, why it matched.
- **FR-14 Item caveat.** Store results for items always say "stock not confirmed: call ahead".

### Menus

- **FR-15 Menu check.** For food and drink wants, the top places (up to 10 per want) that list a website
  get their menu checked: the site, a linked "menu" page, and text-based PDF menus.
- **FR-16 Menu badge.** Each such place shows **On menu** (with a short text snippet),
  **Checked, not found**, **Menu unknown**, or **Checking…** while in progress.
  Results appear before menu checks finish; badges fill in as they complete.
- **FR-17 Menu cache.** Menu results are cached for 7 days per website and dish.

### Opening hours

- **FR-18 Open on arrival.** Use the Leave at time plus the time to reach each place
  to decide whether it is open on arrival: **Open**, **Closed on arrival**, or **Hours unknown**.
- **FR-19 Closed places** are hidden unless "Show closed places" is on.

### Filters and ranking

- **FR-20 Dietary and drive-through filters** use OpenStreetMap tags (`diet:*`, `drive_through`).
  Places without the information are hidden when a filter is on, and the list says how many were hidden.
- **FR-21 Smart ranking (default).** Order by added minutes, moved up for **On menu** and **Open**,
  moved down for **Checked, not found** and **Hours unknown**.
- **FR-22 Sort menu.** Switch between Smart, Least added time, and Best match.

### Several wants and the trip

- **FR-23 Default picks.** The best place for each want is picked automatically.
  If one place satisfies two wants nearly as well, it is used for both.
- **FR-24 Change picks.** Tapping a place makes it the pick for that want.
- **FR-25 Trip summary.** Show the stops in route order, the total trip time with stops,
  the total added time, and the route through the stops on the map.
- **FR-26 Open in Google Maps.** A link opening the trip with all stops in Google Maps,
  in the chosen travel mode.
- **FR-27 Share trip.** Copy a link that reopens the same trip, wants, filters and picks.
  All state lives in the link; nothing is stored on the server.

### Data source switch

- **FR-28 Providers.** Address lookup, routing and place search go through swappable providers.
  v1 default: OpenStreetMap (Photon, OSRM, Overpass).
- **FR-29 Google Places.** A server setting enables Google Places for place search.
  The Google key is kept on the server and never sent to the browser.
- **FR-30 Compare mode.** When Google is enabled, the user can pick the source:
  OpenStreetMap, Google, or Compare (both, shown in tabs).

## Non-functional requirements

- **NFR-1 Layout.** Map on top, list below, on phone and computer. Usable at 360 px wide.
- **NFR-2 Speed.** Results for a 150 km drive appear within 45 s on public servers;
  progress messages show each step.
- **NFR-3 Busy servers.** If a public map server fails, try mirrors, then show a clear
  "try again in a minute" message. No blank screens or raw errors.
- **NFR-4 Fair use.** Identify the app with a User-Agent, cache where possible, and keep
  requests to what a handful of users need.
- **NFR-5 Safety of menu fetching.** The server only fetches public http(s) websites
  (no private or local network addresses), with time and size limits.
- **NFR-6 Secrets.** API keys live in `.env`, which is not committed.
- **NFR-7 Tests.** Unit tests for want matching, menu text matching, opening hours on arrival,
  and detour/corridor maths.

## Out of scope for v1

- French matching and a French interface.
- Confirmed stock for items.
- Reading photo/image menus (AI) and delivery-app menus.
- Dietary info taken from menu text (tags only in v1).
- Accounts, passwords, saved favourites or history.
- Time zone differences along a trip (hours are checked in the user's time zone).

## Acceptance checks

1. Toronto → Ottawa, Drive, "shawarma": a list of shawarma places with "+N min", most within 10 min.
2. A walk across downtown Toronto with "coffee, ibuprofen": two lists, two picks, one trip summary.
3. A dish search shows at least one **On menu** badge for a place with a text menu on its site.
4. Setting Leave at to 3 a.m. hides places whose hours say they're closed; "Show closed places" brings them back.
7. "gym" finds gyms such as Fit4Less (tagged as fitness centres), and "Fit4Less" finds them by name.
5. Share trip link opened in a new tab reproduces the trip and picks.
6. With no Google key set, the source picker is hidden and the app works on OpenStreetMap alone.

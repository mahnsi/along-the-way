"""Pulls the places Along the Way searches for out of an OpenStreetMap file. Run by scripts/build-places.js.

Usage: python -I extract.py <file.osm.pbf> <keep-keys.json> <out.ndjson>
Keeps places with any key in PLACE_KEYS (as server/dictionary.js does), and only the tags in keep-keys.json.
Writes one place per line: {"t":"n|w|r","id":..,"lat":..,"lon":..,"tags":{..}}
Ways and relations get the centre of their bounding box, like Overpass's "out center".
"""
import json, sys, time
import osmium

src, keys_file, out_file = sys.argv[1:4]
KEEP = set(json.load(open(keys_file)))
PLACE_KEYS = ['amenity', 'shop', 'leisure', 'tourism', 'healthcare', 'craft', 'office', 'historic', 'club', 'attraction']
EXTRA = {('highway', 'rest_area'), ('highway', 'services'), ('natural', 'beach'), ('railway', 'station'), ('emergency', 'defibrillator')}

def wanted(tags):
    if any(k in tags for k in PLACE_KEYS):
        return True
    return any(tags.get(k) == v for k, v in EXTRA)

def slim(tags):
    return {t.k: t.v for t in tags if t.k in KEEP}

out = open(out_file, 'w')
counts = {'n': 0, 'w': 0, 'r': 0}
start = time.time()

class H(osmium.SimpleHandler):
    def node(self, n):
        if wanted(n.tags):
            out.write(json.dumps({'t': 'n', 'id': n.id, 'lat': round(n.location.lat, 6), 'lon': round(n.location.lon, 6), 'tags': slim(n.tags)}, ensure_ascii=False) + '\n')
            counts['n'] += 1

    def way(self, w):
        if not wanted(w.tags):
            return
        lats, lons = [], []
        for nd in w.nodes:
            if nd.location.valid():
                lats.append(nd.location.lat); lons.append(nd.location.lon)
        if not lats:
            return
        out.write(json.dumps({'t': 'w', 'id': w.id, 'lat': round((min(lats) + max(lats)) / 2, 6), 'lon': round((min(lons) + max(lons)) / 2, 6), 'tags': slim(w.tags)}, ensure_ascii=False) + '\n')
        counts['w'] += 1

class R(osmium.SimpleHandler):
    """Relations (multipolygons): centre of their member ways, using the ways' own nodes."""
    def area(self, a):
        if a.from_way() or not wanted(a.tags):
            return
        lats, lons = [], []
        for ring in a.outer_rings():
            for nd in ring:
                lats.append(nd.lat); lons.append(nd.lon)
        if not lats:
            return
        out.write(json.dumps({'t': 'r', 'id': a.orig_id(), 'lat': round((min(lats) + max(lats)) / 2, 6), 'lon': round((min(lons) + max(lons)) / 2, 6), 'tags': slim(a.tags)}, ensure_ascii=False) + '\n')
        counts['r'] += 1

H().apply_file(src, locations=True, idx='flex_mem')
print('nodes+ways done', counts, round(time.time() - start), 's', flush=True)
R().apply_file(src, locations=True, idx='flex_mem')
out.close()
print('done', counts, round(time.time() - start), 's')

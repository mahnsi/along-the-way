// Ordering results and choosing default stops. Pure functions (also used by tests).

/** Lower is better. */
export function score(p, sort = 'smart') {
  const min = p.detourSec / 60;
  if (sort === 'detour') return min;
  const menu = p.menu?.status;
  if (sort === 'match') {
    const tier = menu === 'on' ? 0 : menu === 'not_found' ? 3 : p.why?.exact === false ? 2 : 1;
    return tier * 1000 + (p.open === false ? 500 : 0) + min;
  }
  let s = min;
  if (p.why?.exact === false) s += 3; // only a related cuisine (e.g. "greek" for shawarma)
  if (menu === 'on') s -= 6;
  else if (menu === 'not_found') s += 8;
  if (p.open === true) s -= 1;
  else if (p.open === null || p.open === undefined) s += 2;
  else if (p.open === false) s += 30;
  return s;
}

/** Visible places for one want, best first. */
export function ordered(places, sort = 'smart', showClosed = false) {
  return places
    .filter(p => showClosed || p.open !== false)
    .map(p => ({ p, s: score(p, sort) }))
    .sort((a, b) => a.s - b.s || a.p.detourSec - b.p.detourSec)
    .map(x => x.p);
}

/**
 * Best place per want; if one place serves two wants nearly as well as two separate
 * stops, use it for both. `lists` are ordered arrays per want; `fixed` holds wants
 * the user picked by hand (index → id), which are never changed.
 */
export function defaultPicks(lists, fixed = {}) {
  const picks = lists.map((l, i) => fixed[i] ?? l[0]?.id ?? null);
  for (let i = 0; i < lists.length; i++) {
    for (let j = i + 1; j < lists.length; j++) {
      if (i in fixed || j in fixed || !lists[i][0] || !lists[j][0]) continue;
      const separate = score(lists[i][0]) + score(lists[j][0]);
      const inJ = new Map(lists[j].map(p => [p.id, p]));
      let best = null;
      let bestScore = Infinity;
      for (const p of lists[i]) {
        const q = inJ.get(p.id);
        if (!q) continue;
        const s = score(p) + score(q);
        if (s < bestScore) { best = p; bestScore = s; }
      }
      // One stop instead of two: accept a few minutes' worse score for the convenience.
      if (best && bestScore <= separate + 4) picks[i] = picks[j] = best.id;
    }
  }
  return picks;
}

/** Unique picked places, in the order you reach them. */
export function tripStops(lists, picks) {
  const byId = new Map();
  lists.forEach((l, i) => {
    const p = l.find(x => x.id === picks[i]);
    if (!p) return;
    if (!byId.has(p.id)) byId.set(p.id, { place: p, wants: [] });
    byId.get(p.id).wants.push(i);
  });
  return [...byId.values()].sort((a, b) => a.place.reachSec - b.place.reachSec);
}

// Is a place open when you get there?
import opening_hours from 'opening_hours';

/**
 * Return a Date whose *server-local* fields (getHours, getDay, …) equal the user's local
 * wall-clock time at `date`. `userOffsetMin` is the browser's Date#getTimezoneOffset().
 */
export function toUserWallClock(date, userOffsetMin) {
  const serverOffset = date.getTimezoneOffset();
  return new Date(date.getTime() + (serverOffset - userOffsetMin) * 60000);
}

/**
 * @param hours  {osm: "Mo-Fr 09:00-17:00"} or {periods: [...Google regularOpeningHours.periods]} or null
 * @param arrival Date (real instant)
 * @param userOffsetMin browser timezone offset (minutes)
 * @returns true (open), false (closed) or null (unknown)
 */
export function openOnArrival(hours, arrival, userOffsetMin, where = {}) {
  if (!hours) return null;
  const local = toUserWallClock(arrival, userOffsetMin);
  if (hours.osm) {
    try {
      const oh = new opening_hours(
        hours.osm,
        { lat: where.lat ?? 45, lon: where.lon ?? -75, address: { country_code: 'ca', state: '' } },
        { tag_key: 'opening_hours' },
      );
      if (oh.getUnknown(local)) return null;
      return oh.getState(local);
    } catch {
      return null; // unparseable hours text
    }
  }
  if (hours.periods) return googlePeriodsOpen(hours.periods, local);
  return null;
}

const WEEK = 7 * 1440;

/** Google Places `regularOpeningHours.periods`, evaluated at a wall-clock Date. */
export function googlePeriodsOpen(periods, local) {
  if (!periods.length) return null;
  const t = local.getDay() * 1440 + local.getHours() * 60 + local.getMinutes();
  for (const p of periods) {
    if (!p.close) return true; // open 24/7
    const o = p.open.day * 1440 + p.open.hour * 60 + (p.open.minute || 0);
    let c = p.close.day * 1440 + p.close.hour * 60 + (p.close.minute || 0);
    if (c <= o) c += WEEK;
    if ((t >= o && t < c) || (t + WEEK >= o && t + WEEK < c)) return true;
  }
  return false;
}

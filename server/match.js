// Turns a free-text "want" into what to look for in place data.
//
// Types of place (gym, tailor, climbing wall...) come from OpenStreetMap's own dictionary: dictionary.js.
// Dishes are learned from real restaurants and Wikidata: dishes.js.
// The short list here covers what neither knows: which stores carry an item, and the few foods
// also sold at places that don't have a cuisine tag (bakeries, ice cream shops).
//   c = cuisine tags, s = shop types, a = amenity types, item = a store that would carry it (stock never confirmed)

import { lookup } from './dictionary.js';
import { fromRestaurants, fromWikidata, isRestaurantName } from './dishes.js';
import { normalize } from './text.js';

export { normalize };

export const FOOD_AMENITIES = 'restaurant|fast_food|cafe|food_court|ice_cream|bar|pub|biergarten';

export const DICT = [
  // corrections, where restaurant names and Wikidata miss an obvious cuisine (added to what's learned)
  { t: ['shawarma', 'falafel', 'hummus'], c: 'lebanese|middle_eastern|mediterranean' },
  { t: ['fried rice'], c: 'chinese|asian|thai' },
  { t: ['cheeseburger'], c: 'burger' },
  { t: ['ribs', 'brisket'], c: 'barbecue|bbq|steak_house' },
  { t: ['bulgogi'], c: 'korean' },
  { t: ['patty', 'patties', 'jerk', 'jerk chicken'], c: 'jamaican|caribbean' },
  { t: ['egg tart'], c: 'chinese|portuguese|bakery', s: 'bakery|pastry' },
  // food also sold outside restaurants
  { t: ['donut', 'doughnut', 'timbit'], s: 'doughnut' },
  { t: ['ice cream', 'gelato', 'frozen yogurt', 'sundae'], a: 'ice_cream' },
  { t: ['coffee', 'espresso', 'latte', 'cappuccino'], a: 'cafe' },
  { t: ['boba', 'bubble tea', 'milk tea'], s: 'tea' },
  { t: ['cake', 'pastry', 'croissant', 'butter tart', 'cookie'], s: 'bakery|pastry|confectionery' },
  // items in stores
  { t: ['hammer', 'nail', 'screw', 'paint', 'drill', 'lumber', 'tool', 'duct tape', 'light bulb'], s: 'hardware|doityourself', item: true },
  { t: ['charger', 'cable', 'headphone', 'earbud', 'laptop', 'battery', 'batteries', 'usb'], s: 'electronics|mobile_phone|computer', item: true },
  { t: ['phone', 'phone case'], s: 'mobile_phone|electronics', item: true },
  { t: ['milk', 'egg', 'groceries', 'grocery', 'cheese', 'fruit', 'snack', 'water bottle', 'bread'], s: 'supermarket|convenience|grocery|greengrocer', item: true },
  { t: ['medicine', 'ibuprofen', 'advil', 'tylenol', 'bandage', 'band-aid', 'prescription', 'pharmacy', 'sunscreen', 'allergy pill'], s: 'chemist|pharmacy', a: 'pharmacy', item: true },
  { t: ['flower', 'bouquet'], s: 'florist', item: true },
  { t: ['book'], s: 'books', item: true },
  { t: ['shoe', 'sneaker', 'boot'], s: 'shoes', item: true },
  { t: ['clothes', 'jacket', 'shirt', 'sock', 'toque', 'mitten'], s: 'clothes', item: true },
  { t: ['wine', 'beer', 'liquor', 'vodka', 'whiskey', 'lcbo'], s: 'alcohol|wine|beverages', item: true },
  { t: ['tire', 'tyre', 'motor oil', 'car part', 'wiper', 'washer fluid'], s: 'car_parts|tyres', item: true },
  { t: ['bike', 'bicycle'], s: 'bicycle', item: true },
  { t: ['toy', 'lego'], s: 'toys', item: true },
  { t: ['pet food', 'dog food', 'cat food', 'cat litter'], s: 'pet', item: true },
  { t: ['tent', 'camping', 'sleeping bag'], s: 'outdoor|sports', item: true },
  { t: ['glasses', 'contacts'], s: 'optician', item: true },
  { t: ['gift'], s: 'gift', item: true },
];

/** Keys searched by name when a want isn't fully understood. */
export const NAME_SEARCH_KEYS = ['leisure', 'tourism', 'healthcare', 'office', 'craft'];

const STOPWORDS = new Set(['a', 'an', 'the', 'some', 'with', 'and', 'of', 'for', 'good', 'best', 'cheap', 'place', 'near', 'me']);

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True if `term` appears in `text` as whole words, allowing a plural ending. */
function hasTerm(text, term) {
  return new RegExp(`\\b${escapeRe(term)}(s|es)?\\b`).test(text);
}

const FOOD_SHOPS = /^(bakery|pastry|confectionery|doughnut|tea|coffee|ice_cream|deli)$/;
// Shops you visit for a service rather than to buy something off the shelf.
const SERVICE_SHOPS = /^(hairdresser|beauty|massage|tattoo|laundry|dry_cleaning|tailor|shoe_repair|locksmith|car_repair|motorcycle_repair|copyshop|travel_agency|funeral_directors|pawnbroker|rental|tool_hire|pet_grooming|photo_studio)$/;
const isFoodType = t => new RegExp(`^(${FOOD_AMENITIES})$`).test(t.amenity || '') || FOOD_SHOPS.test(t.shop || '');

function kindOfTypes(found) {
  // "tamales" is something on a menu; "pub" or "mexican restaurant" is the place itself.
  if (found.by === 'name') return 'place';
  if (found.entries.every(e => isFoodType(e.tags))) return 'dish';
  if (found.entries.some(e => e.tags.shop && !SERVICE_SHOPS.test(e.tags.shop))) return 'item';
  return 'place';
}

/** Longest part of the phrase that is a cuisine tag in its own right: "lamb shawarma" → shawarma. */
function cuisineInside(words, mustEnd) {
  for (let len = words.length - 1; len > 0; len--) {
    for (let i = words.length - len; i >= (mustEnd ? words.length - len : 0); i--) {
      const r = fromRestaurants(words.slice(i, i + len).join(' '));
      if (r.isTag) return r;
    }
  }
  return null;
}

/**
 * kind: 'dish' (food or drink: menus are checked), 'item' (a store that may stock it),
 *       'place' (a type of place, e.g. gym, park, bank), 'other' (unknown words: match by name)
 * types: [{label, tags}] from OpenStreetMap's dictionary
 * nameSearch: also look for the words in names of all kinds of places
 * preferNames: if any name matches, show only those ("Planet Fitness" means the brand, not every gym)
 */
export function interpret(want) {
  const text = normalize(want);
  const dishWords = text.split(' ').filter(w => w && !STOPWORDS.has(w));
  const phrase = dishWords.join(' ');
  const result = { want: String(want).trim(), kind: 'other', cuisines: '', shops: '', amenities: '', types: [], nameSearch: false, preferNames: false, term: text, dishWords };
  const typesOf = found => found.entries.map(({ label, tags }) => ({ label, tags }));
  const dish = (cuisines, extra) => ({ ...result, kind: 'dish', cuisines: [...new Set(cuisines)].join('|'), ...extra });

  // Longer phrases win: "pet food" shouldn't also pull in a shorter match.
  const matched = DICT.flatMap(h => h.t.map(normalize).filter(t => hasTerm(text, t)).map(term => ({ h, term })));
  const best = matched.filter(m => !matched.some(o => o.term !== m.term && o.term.includes(m.term)));
  const hits = [...new Set(best.map(m => m.h))];
  const leftover = dishWords.filter(w => !best.some(m => m.term.split(' ').some(t => hasTerm(w, t))));
  const join = key => [...new Set(hits.flatMap(h => (h[key] ? h[key].split('|') : [])))].join('|');
  const fromList = extra => {
    const stores = { shops: join('s'), amenities: join('a'), ...extra };
    if (hits.some(h => h.item)) return { ...result, kind: 'item', ...stores };
    const known = [phrase, ...best.map(m => m.term)].map(fromRestaurants);
    const learned = hits.some(h => h.c) ? known.filter(k => k.isTag) : known;
    return dish([...learned.flatMap(k => k.cuisines), ...join('c').split('|').filter(Boolean)], stores);
  };

  // 1. The short list explains every word ("phone charger").
  if (hits.length && !leftover.length) return fromList();

  // 2. The name of a type of place ("bike rental", "mexican restaurant")...
  const found = lookup(dishWords);
  const eaten = fromRestaurants(phrase);
  const foodTypes = found?.entries.filter(e => isFoodType(e.tags)) || [];
  // ...unless it's also a food: "barbecue" isn't the park grill, "chicken wings" isn't only one fast-food type.
  const justFoodPlace = foodTypes.length > 0 && foodTypes.every(e => !e.tags.cuisine); // "pub", "cafe"
  const alsoFood = (eaten.isTag >= 20 && !justFoodPlace) || (foodTypes.length && foodTypes.every(e => e.tags.cuisine && !/restaurant|fast food|cafe/.test(text)));
  if (found?.whole && !(alsoFood && !found.fixed)) return { ...result, kind: 'place', types: typesOf(found) };

  // 3. A food: restaurants are tagged with it ("shawarma"), Wikidata lists it ("jollof rice"),
  //    many restaurants are named after it ("pho"), or the place dictionary mentions it ("tamales").
  const listed = fromWikidata(phrase);
  const brand = dishWords.length > 1 && isRestaurantName(phrase); // "Burger King"
  const oftenNamed = !brand && (eaten.places >= 15 || (eaten.places >= 5 && eaten.topShare >= 0.5)) && eaten.cuisines.length > 0 && (!found?.exact || foodTypes.length > 0);
  const mentioned = found?.exact && kindOfTypes(found) === 'dish';
  if (eaten.isTag || listed || oftenNamed || mentioned || (found?.whole && alsoFood)) {
    const fromTypes = foodTypes.flatMap(e => (e.tags.cuisine ? e.tags.cuisine.split(';') : []));
    // Restaurants that mostly agree settle it. If they're a mixed bag, take only their favourite, unless
    // it's just a word of the dish ("chicken" for "jerk chicken"), and add what's said about the dish.
    const agreed = eaten.isTag || (eaten.places >= 5 && eaten.topShare >= 0.5);
    const favourite = eaten.cuisines.filter(c => dishWords.length < 2 || !hasTerm(phrase, c.replace(/s$/, ''))).slice(0, 1);
    const said = [...(listed || []), ...fromTypes];
    const cuisines = agreed ? eaten.cuisines : said.length ? [...favourite, ...said] : eaten.cuisines;
    if (cuisines.length) return dish(cuisines);
    if (mentioned) return dish([], { types: typesOf(found) });
    if (listed) return { ...dish([]), nameSearch: true };
  }

  // 4. Other full matches in the place dictionary ("golf", "mechanic").
  if (found?.exact) return { ...result, kind: kindOfTypes(found), types: typesOf(found) };

  // 5. Only part of the phrase is known.
  const names = { nameSearch: true, preferNames: true };
  const inside = cuisineInside(dishWords, true);
  if (inside && !hits.some(h => h.c)) return dish(inside.cuisines, brand ? names : {});
  if (brand) {
    const anywhere = cuisineInside(dishWords, false);
    return anywhere ? dish(anywhere.cuisines, names) : { ...result, nameSearch: true };
  }
  if (hits.length) return hits.some(h => h.item) ? fromList(names) : fromList();
  if (found) return { ...result, kind: kindOfTypes(found), types: typesOf(found), ...names };
  const anywhere = cuisineInside(dishWords, false);
  if (anywhere) return dish(anywhere.cuisines, names);
  return { ...result, nameSearch: true };
}

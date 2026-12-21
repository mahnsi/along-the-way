import { ordered, defaultPicks, tripStops } from './rank.js';
import { encodeState, decodeState } from './share.js';
import { geocode, reverse } from './geocode.js';
import { findElements } from './places.js';
import { findLocal } from './localplaces.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const COLORS = ['#2f6fde', '#d9480f', '#2b8a3e', '#9c36b5', '#c2255c'];
const MENU_CHECKS_PER_WANT = 10;
const MENU_CONCURRENCY = 4;

const state = {
  from: null, to: null, here: null,
  wants: [],
  googleEnabled: false,
  // last search
  query: null,          // the request body sent
  results: {},          // provider → result
  active: 'osm',
  picks: {},            // provider → [placeId per want]
  manual: {},           // provider → {wantIndex: placeId} picked by hand
  sort: 'smart',
  showClosed: false,
  tripSeq: 0,
  searchSeq: 0,         // bumped by each search and by New search; older searches stop updating the page
};

// ---------- formatting ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMin = s => (s < 60 ? '<1 min' : `${Math.round(s / 60)} min`);
const fmtDur = s => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : fmtMin(s));
const fmtKm = m => `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
const fmtTime = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const safeUrl = u => (/^https?:\/\//i.test(u) ? u : `https://${u}`);

function setStatus(msg, kind = '') {
  $('#status').textContent = msg || '';
  $('#status').className = kind;
}

async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

// ---------- map ----------
const map = L.map('map', { zoomControl: true }).setView([56, -96], 4);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors',
}).addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const pinLayer = L.layerGroup().addTo(map);
let tripLine = null;

const pinIcon = (html, cls, color) =>
  L.divIcon({ className: '', html: `<div class="pin ${cls}" style="background:${color}">${html}</div>`, iconSize: cls.includes('picked') ? [30, 30] : [24, 24] });

// ---------- autocomplete ----------
function setupAutocomplete(input, key) {
  const list = input.parentElement.querySelector('.ac-list');
  let items = [], active = -1, timer = null, ctrl = null;

  const hide = () => { list.hidden = true; active = -1; };
  const choose = i => {
    const it = items[i];
    if (!it) return;
    input.value = it.label;
    state[key] = it;
    hide();
  };
  const render = () => {
    list.innerHTML = items.map((it, i) => `<li data-i="${i}" class="${i === active ? 'active' : ''}">${esc(it.label)}</li>`).join('');
    list.hidden = !items.length;
  };

  input.addEventListener('input', () => {
    state[key] = null;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 3) return hide();
      ctrl?.abort();
      ctrl = new AbortController();
      const near = state.here || state.from;
      try {
        items = await geocode(q, near, ctrl.signal);
        active = -1;
        render();
      } catch {}
    }, 250);
  });
  input.addEventListener('keydown', e => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter') { choose(Math.max(0, active)); e.preventDefault(); }
    else if (e.key === 'Escape') hide();
  });
  list.addEventListener('mousedown', e => {
    const li = e.target.closest('li');
    if (li) { e.preventDefault(); choose(+li.dataset.i); }
  });
  input.addEventListener('blur', () => setTimeout(hide, 150));
}

/** Use the chosen suggestion, or look up the typed text. */
async function resolvePlace(key, input) {
  if (state[key]) return state[key];
  const q = input.value.trim();
  if (!q) throw new Error(`Enter a ${key === 'from' ? 'start' : 'destination'}.`);
  const near = state.here || state.from;
  const list = await geocode(q, near);
  if (!list.length) throw new Error(`Couldn't find "${q}".`);
  state[key] = list[0];
  input.value = list[0].label;
  return list[0];
}

// ---------- wants ----------
function renderChips() {
  $('#chips').innerHTML = state.wants
    .map((w, i) => `<span class="chip" style="background:${COLORS[i]}">${esc(w)}<button type="button" data-i="${i}" aria-label="Remove ${esc(w)}">×</button></span>`)
    .join('');
  $('#wantInput').placeholder = state.wants.length >= 5 ? 'Maximum 5' : state.wants.length ? 'Add another…' : 'e.g. birria tacos, gym, ibuprofen, phone charger';
  $('#wantInput').disabled = state.wants.length >= 5;
}
function addWant(text) {
  for (const part of text.split(',')) {
    const w = part.trim().slice(0, 60);
    if (w && state.wants.length < 5 && !state.wants.some(x => x.toLowerCase() === w.toLowerCase())) state.wants.push(w);
  }
  $('#wantInput').value = '';
  renderChips();
}
$('#wantInput').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault();
    addWant($('#wantInput').value);
  } else if (e.key === 'Backspace' && !$('#wantInput').value && state.wants.length) {
    state.wants.pop();
    renderChips();
  }
});
$('#addWant').onclick = () => addWant($('#wantInput').value);
$('#chips').addEventListener('click', e => {
  const b = e.target.closest('button[data-i]');
  if (b) { state.wants.splice(+b.dataset.i, 1); renderChips(); }
});

// ---------- other form controls ----------
$('#detour').oninput = e => ($('#detourVal').textContent = e.target.value);
$('#leaveMode').onchange = e => {
  const later = e.target.value === 'later';
  $('#leaveAt').hidden = !later;
  if (later && !$('#leaveAt').value) {
    const d = new Date(Date.now() + 3600e3);
    d.setMinutes(0, 0, 0);
    $('#leaveAt').value = toLocalInput(d);
  }
};
const toLocalInput = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const updateFilterCount = () => {
  const n = $$('input[name=diet]:checked').length + ($('#driveThrough').checked ? 1 : 0);
  $('#filterCount').textContent = n ? `(${n} on)` : '';
};
$$('.checks input').forEach(i => (i.onchange = updateFilterCount));

$('#here').onclick = () => {
  if (!navigator.geolocation) return setStatus('This browser cannot share your location.', 'err');
  setStatus('Finding your location…', 'busy');
  navigator.geolocation.getCurrentPosition(
    async pos => {
      const { latitude: lat, longitude: lon } = pos.coords;
      state.here = { lat, lon };
      try {
        const place = await reverse(lat, lon);
        state.from = { ...place, lat, lon };
        $('#from').value = place.label || 'My location';
      } catch {
        state.from = { label: 'My location', lat, lon };
        $('#from').value = 'My location';
      }
      setStatus('');
    },
    () => setStatus("Couldn't get your location. Check the browser's location permission.", 'err'),
    { enableHighAccuracy: true, timeout: 15000 },
  );
};

$('#swap').onclick = () => {
  [state.from, state.to] = [state.to, state.from];
  [$('#from').value, $('#to').value] = [$('#to').value, $('#from').value];
};

$('#edit').onclick = () => {
  $('#planner').hidden = false;
  $('#summaryBar').hidden = true;
};

/** Start over: empty form with default settings, no results. A search still running is dropped. */
$('#newSearch').onclick = () => {
  state.searchSeq++;
  state.tripSeq++;
  Object.assign(state, { from: null, to: null, wants: [], query: null, results: {}, picks: {}, manual: {}, sort: 'smart', showClosed: false });
  $('#go').disabled = false;
  $('#planner').reset(); // travel mode, extra time, leave time, filters and place data back to their defaults
  $('#detourVal').textContent = $('#detour').value;
  $('#leaveAt').hidden = true;
  $('#leaveAt').value = '';
  $('.filters').open = false;
  updateFilterCount();
  renderChips();

  clearInterval(progress.timer);
  progress.runs = {};
  $('#progress').hidden = true;
  clearMap();
  $('#trip').hidden = true;
  $('#results').innerHTML = '';
  setStatus('');
  history.replaceState(null, '', location.pathname); // drop a shared-trip link from the address bar

  $('#summaryBar').hidden = true;
  $('#planner').hidden = false;
  $('#from').focus();
};

// ---------- progress panel ----------
const STEPS = [
  { id: 'lookup', label: 'Look up your start and destination', done: 'Found your start and destination' },
  { id: 'route', label: 'Plan the route', done: 'Route planned' },
  { id: 'places', label: 'Find places along the route', done: 'Searched along the route' },
  { id: 'detours', label: 'Work out the extra time for each place', done: 'Extra times worked out' },
  { id: 'menus', label: 'Check menus', done: 'Menus checked' },
];
// [seconds into the step, message] — reassurance during slow steps
const HINTS = {
  route: [[8, 'The routing server is slow right now…']],
  places: [[12, 'Free map servers can be slow, especially for long trips.'], [45, 'Still working. If the servers are too busy, this will stop and say so.']],
  detours: [[10, 'Still working…']],
  menus: [[20, 'Some websites are slow. You can already use the results below.']],
};
const progress = { runs: {}, startedAt: 0, finishedAt: null, timer: null };

const fmtSecs = s => (s < 10 ? `${s.toFixed(1)} s` : s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

function startProgress(providers) {
  progress.runs = {};
  for (const p of providers) progress.runs[p] = Object.fromEntries(STEPS.map(s => [s.id, { state: 'pending', message: s.label }]));
  progress.startedAt = Date.now();
  progress.finishedAt = null;
  $('#progress').hidden = false;
  $('#progress').open = true;
  clearInterval(progress.timer);
  progress.timer = setInterval(renderProgress, 1000);
  renderProgress();
}

/** ev: {state: 'active'|'note'|'progress'|'done'|'failed'|'skipped', message?, note?, detail?, progress?: {done, total}} */
function stepUpdate(provider, id, ev) {
  const s = progress.runs[provider]?.[id];
  if (!s) return;
  const now = Date.now();
  if (ev.state === 'active') Object.assign(s, { state: 'active', startedAt: now, note: null });
  else if (ev.state === 'done' || ev.state === 'failed') Object.assign(s, { state: ev.state, endedAt: now, startedAt: s.startedAt || now, note: null });
  else if (ev.state === 'skipped') s.state = 'skipped';
  if (ev.message) s.message = ev.message;
  if (ev.note) s.note = ev.note;
  if ('detail' in ev) s.detail = ev.detail;
  if (ev.progress) s.progress = ev.progress;
  renderProgress();
  maybeFinishProgress();
}

/** Mark the running step as failed and the rest as not run. */
function failProgress(provider, message) {
  const run = progress.runs[provider];
  if (!run) return;
  for (const { id } of STEPS) {
    if (run[id].state === 'active') stepUpdate(provider, id, { state: 'failed', detail: message });
    else if (run[id].state === 'pending') stepUpdate(provider, id, { state: 'skipped', detail: '' });
  }
}

function maybeFinishProgress() {
  const steps = Object.values(progress.runs).flatMap(r => Object.values(r));
  if (!steps.length || steps.some(s => s.state === 'active' || s.state === 'pending')) return;
  progress.finishedAt = Date.now();
  clearInterval(progress.timer);
  renderProgress();
  const finished = progress.finishedAt;
  if (!steps.some(s => s.state === 'failed')) {
    setTimeout(() => { if (progress.finishedAt === finished) $('#progress').open = false; }, 2500);
  }
}

function stepHtml(s, def) {
  const secs = s.startedAt ? ((s.endedAt || Date.now()) - s.startedAt) / 1000 : 0;
  const icon = { pending: '', active: '', done: '✓', failed: '✕', skipped: '–' }[s.state];
  let hint = '';
  if (s.state === 'active') for (const [after, text] of HINTS[def.id] || []) if (secs >= after) hint = text;
  const msg = s.state === 'done' ? def.done : s.message;
  const count = s.progress && s.state === 'active' ? ` (${s.progress.done} of ${s.progress.total})` : '';
  const bar = s.progress && s.state === 'active'
    ? `<div class="bar"><span style="width:${(100 * s.progress.done) / Math.max(1, s.progress.total)}%"></span></div>`
    : '';
  return `<li class="step ${s.state}"><span class="icon">${icon}</span><div class="body">
    <div class="line"><span class="msg">${esc(msg)}${count}</span>${s.detail ? `<span class="detail">${esc(s.detail)}</span>` : ''}${
      s.startedAt && s.state !== 'skipped' ? `<span class="time">${fmtSecs(secs)}</span>` : ''}</div>
    ${s.note && s.state === 'active' ? `<div class="note">${esc(s.note)}</div>` : ''}
    ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}${bar}</div></li>`;
}

function renderProgress() {
  const providers = Object.keys(progress.runs);
  if (!providers.length) return;
  const total = ((progress.finishedAt || Date.now()) - progress.startedAt) / 1000;
  const steps = providers.flatMap(p => STEPS.map(d => progress.runs[p][d.id]));
  const failed = steps.some(s => s.state === 'failed');
  const current = steps.find(s => s.state === 'active');
  const summary = progress.finishedAt
    ? `${failed ? '<span class="step failed"><span class="icon">✕</span></span> Search stopped' : '<span class="step done"><span class="icon">✓</span></span> Search finished'} in ${fmtSecs(total)}`
    : `<span class="spin"></span> ${esc(current?.message || 'Searching')}… ${fmtSecs(total)}`;
  $('#progress').innerHTML = `<summary>${summary}</summary>` + providers.map(p => `
    ${providers.length > 1 ? `<h3>${label(p)}</h3>` : ''}
    <ol class="steps">${STEPS.map(d => stepHtml(progress.runs[p][d.id], d)).join('')}</ol>`).join('');
}

// ---------- search ----------
function readForm() {
  return {
    mode: $('input[name=mode]:checked').value,
    maxDetourMin: +$('#detour').value,
    leaveAt: $('#leaveMode').value === 'later' && $('#leaveAt').value ? new Date($('#leaveAt').value).toISOString() : null,
    filters: { diet: $$('input[name=diet]:checked').map(i => i.value), driveThrough: $('#driveThrough').checked },
    provider: state.googleEnabled ? $('#provider').value : 'osm',
  };
}

async function streamSearch(body, onProgress = () => {}, signal) {
  const r = await fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!r.ok || !r.body) throw new Error(`Search failed (${r.status})`);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.progress && typeof msg.progress === 'object') onProgress(msg.progress);
      if (msg.error) throw new Error(msg.error);
      if (msg.result) return msg.result;
    }
    if (done) throw new Error('The search stopped unexpectedly. Please try again.');
  }
}

const savedDate = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * One search. For OpenStreetMap, the browser finds the places between two requests to our server:
 * from the saved Ontario copy when it can, otherwise from the public place servers.
 */
async function runSearch(body, onProgress) {
  if (body.provider !== 'osm') return streamSearch(body, onProgress);
  const { query, spec, leaveAt } = await streamSearch({ ...body, step: 'query' }, onProgress);
  const rest = { ...body, leaveAt }; // "now" must mean the same moment throughout
  const saved = await findLocal(spec);
  if (saved) onProgress({ step: 'places', state: 'note', note: `Using the app's saved copy of Ontario's places (from ${savedDate(saved.date)}).` });
  const elements = saved?.elements ?? await findElements(
    query,
    async signal => (await streamSearch({ ...rest, step: 'places' }, undefined, signal)).elements,
    note => onProgress({ step: 'places', state: 'note', note }),
  );
  // The server repeats the route step; it's already shown as done.
  return streamSearch({ ...rest, elements }, ev => {
    if (ev.step !== 'route' && !(ev.step === 'places' && ev.state === 'active')) onProgress(ev);
  });
}

$('#planner').addEventListener('submit', async e => {
  e.preventDefault();
  if ($('#wantInput').value.trim()) addWant($('#wantInput').value);
  await search();
});

async function search(restore = null) {
  const seq = ++state.searchSeq;
  const current = () => seq === state.searchSeq;
  $('#go').disabled = true;
  const form = readForm();
  const providers = form.provider === 'compare' ? ['osm', 'google'] : [form.provider];
  try {
    if (!state.wants.length) throw new Error('Add at least one thing to look for.');
    setStatus('');
    startProgress(providers);
    providers.forEach(p => stepUpdate(p, 'lookup', { state: 'active' }));
    const from = await resolvePlace('from', $('#from'));
    const to = await resolvePlace('to', $('#to'));
    providers.forEach(p => stepUpdate(p, 'lookup', { state: 'done', detail: `${short(from.label)} → ${short(to.label)}` }));
    showSummaryBar(from, to, form); // fold the form away so the progress panel is in view
    $('#summaryBar').scrollIntoView({ block: 'start', behavior: 'smooth' });
    const body = {
      from: { lat: from.lat, lon: from.lon },
      to: { lat: to.lat, lon: to.lon },
      wants: [...state.wants],
      tzOffset: new Date().getTimezoneOffset(),
      ...form,
    };
    state.query = { ...body, fromLabel: from.label, toLabel: to.label };
    state.results = {};
    state.picks = {};
    state.manual = {};
    clearMap();
    $('#trip').hidden = true;
    $('#results').innerHTML = '';

    const settled = await Promise.allSettled(
      providers.map(p => runSearch({ ...body, provider: p }, ev => current() && stepUpdate(p, ev.step, ev))),
    );
    if (!current()) return;
    const errors = [];
    settled.forEach((s, i) => {
      if (s.status === 'fulfilled') state.results[providers[i]] = s.value;
      else {
        failProgress(providers[i], s.reason.message);
        errors.push(providers.length > 1 ? `${label(providers[i])}: ${s.reason.message}` : s.reason.message);
      }
    });
    if (!Object.keys(state.results).length) throw new Error(errors.join(' ') || 'Search failed.');

    state.active = restore?.active && state.results[restore.active] ? restore.active : Object.keys(state.results)[0];
    for (const p of Object.keys(state.results)) {
      state.manual[p] = {};
      if (restore?.picks && p === state.active) {
        restore.picks.forEach((id, i) => { if (id) state.manual[p][i] = id; });
      }
    }
    showSummaryBar(from, to, form);
    drawRoute();
    const r = state.results[state.active];
    setStatus(`Trip: ${fmtDur(r.route.duration)}, ${fmtKm(r.route.distance)} without stops.${timetableNote(r.timetableDays)}${errors.length ? ' ' + errors.join(' ') : ''}`);
    refresh();
    for (const p of Object.keys(state.results)) checkMenus(p, current);
  } catch (err) {
    if (!current()) return;
    providers.forEach(p => failProgress(p, err.message));
    setStatus(err.message, 'err');
  } finally {
    if (current()) $('#go').disabled = false;
  }
}

const label = p => (p === 'google' ? 'Google' : 'OpenStreetMap');

function showSummaryBar(from, to, form) {
  const leave = form.leaveAt ? `leave ${new Date(form.leaveAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'leave now';
  $('#summaryText').textContent = `${short(from.label)} → ${short(to.label)} · ${MODE_LABEL[form.mode]} · up to +${form.maxDetourMin} min · ${leave}`;
  $('#planner').hidden = true;
  $('#summaryBar').hidden = false;
}
const MODE_LABEL = { drive: 'Drive', walk: 'Walk', transit: 'Transit' };
const short = s => String(s || '').split(',')[0];

// ---------- transit ----------
const timetableNote = days => (days ? ` Some transit schedules for that day aren't published, so times come from the same weekday ${days > 0 ? 'a week later' : 'a week earlier'}. Check before you go.` : '');

const VEHICLE = { BUS: 'bus', COACH: 'bus', TRAM: 'streetcar/LRT', SUBWAY: 'subway', FERRY: 'ferry' };
function legHtml(l) {
  const mins = fmtMin((Date.parse(l.arrive) - Date.parse(l.depart)) / 1000);
  if (l.mode === 'WALK') return `<li>Walk ${mins}</li>`;
  return `<li><b>${esc(l.line)}</b> ${VEHICLE[l.mode] || 'train'} at ${fmtTime(l.depart)} from ${esc(l.from)} to ${esc(l.to)} (${mins})</li>`;
}

/** Step-by-step directions for a transit trip, one part per stop. */
function transitHtml(trip, q, stops) {
  const points = [{ ...q.from, name: q.fromLabel }, ...stops.map(s => s.place), { ...q.to, name: q.toLabel }];
  return trip.parts.map((part, i) => {
    const a = points[i], b = points[i + 1];
    const url = `https://www.google.com/maps/dir/?api=1&origin=${a.lat},${a.lon}&destination=${b.lat},${b.lon}&travelmode=transit`;
    return `<div class="part"><h3>To ${esc(short(b.name))} <span class="meta">arrive ${fmtTime(part.arrive)} · <a href="${esc(url)}" target="_blank" rel="noopener">Google Maps</a></span></h3>
      <ul>${part.legs.map(legHtml).join('')}</ul></div>`;
  }).join('') + `<p class="note">Time spent at each stop isn't included.${timetableNote(trip.days)} Transit data: <a href="https://transitous.org/sources/" target="_blank" rel="noopener">Transitous</a>.</p>`;
}

// ---------- menu checks ----------
async function checkMenus(provider, current) {
  const res = state.results[provider];
  const jobs = [];
  res.wants.forEach(w => {
    if (w.kind !== 'dish' && w.kind !== 'other') return;
    let n = 0;
    for (const p of w.places) {
      if (p.menu?.status !== 'pending') continue;
      if (n++ < MENU_CHECKS_PER_WANT) jobs.push({ p, want: w.want });
      else p.menu = { status: 'skipped' };
    }
  });
  if (!jobs.length) {
    const hasFood = res.wants.some(w => w.kind === 'dish');
    stepUpdate(provider, 'menus', { state: 'skipped', detail: hasFood ? 'no websites to check' : 'nothing on a menu in this search' });
    return;
  }
  const counts = { on: 0, not_found: 0, unknown: 0 };
  let done = 0;
  stepUpdate(provider, 'menus', {
    state: 'active',
    message: `Checking menus on each place's website`,
    progress: { done, total: jobs.length },
  });
  let i = 0;
  const worker = async () => {
    while (i < jobs.length) {
      const { p, want } = jobs[i++];
      if (!current()) return;
      try {
        p.menu = await api('/api/menu', { website: p.website, want });
      } catch {
        p.menu = { status: 'unknown', reason: "Couldn't check the menu" };
      }
      if (!current()) return;
      counts[p.menu.status in counts ? p.menu.status : 'unknown']++;
      done++;
      stepUpdate(provider, 'menus', {
        state: 'progress',
        progress: { done, total: jobs.length },
        note: counts.on ? `${counts.on} found on the menu so far` : undefined,
      });
      scheduleRefresh();
    }
  };
  await Promise.all(Array.from({ length: MENU_CONCURRENCY }, worker));
  if (!current()) return;
  const parts = [`${counts.on} on menu`, counts.not_found && `${counts.not_found} not found`, counts.unknown && `${counts.unknown} couldn't be read`];
  stepUpdate(provider, 'menus', { state: 'done', detail: parts.filter(Boolean).join(' · ') });
}

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 300);
}

// ---------- rendering ----------
function lists(provider = state.active) {
  return state.results[provider].wants.map(w => ordered(w.places, state.sort, state.showClosed));
}

function refresh() {
  if (!state.results[state.active]) return;
  const ls = lists();
  state.picks[state.active] = defaultPicks(ls, state.manual[state.active]);
  renderResults(ls);
  drawPins(ls);
  updateTrip(ls);
}

function clearMap() {
  routeLayer.clearLayers();
  pinLayer.clearLayers();
  if (tripLine) { map.removeLayer(tripLine); tripLine = null; }
}

function drawRoute() {
  routeLayer.clearLayers();
  const r = state.results[state.active];
  const q = state.query;
  const line = L.polyline(r.route.coords, { color: '#5b6b8c', weight: 5, opacity: 0.55 }).addTo(routeLayer);
  L.marker([q.from.lat, q.from.lon], { icon: pinIcon('A', 'end', '#1c2230') }).bindTooltip(q.fromLabel).addTo(routeLayer);
  L.marker([q.to.lat, q.to.lon], { icon: pinIcon('B', 'end', '#1c2230') }).bindTooltip(q.toLabel).addTo(routeLayer);
  map.fitBounds(line.getBounds(), { padding: [30, 30] });
}

function drawPins(ls) {
  pinLayer.clearLayers();
  const picks = state.picks[state.active];
  ls.forEach((list, wi) => {
    list.forEach((p, i) => {
      const picked = picks[wi] === p.id;
      L.marker([p.lat, p.lon], { icon: pinIcon(i + 1, picked ? 'picked' : '', COLORS[wi]), zIndexOffset: picked ? 1000 : 0 })
        .bindTooltip(`${esc(p.name)} · ${about(p.detourSec)}+${fmtMin(p.detourSec)}`)
        .on('click', () => pick(wi, p.id))
        .addTo(pinLayer);
    });
  });
}

function menuBadge(m) {
  if (!m) return '';
  switch (m.status) {
    case 'on': return `<span class="badge ok" title="Found on ${esc(m.source || 'their website')}">On menu</span>`;
    case 'not_found': return `<span class="badge warn" title="Their menu didn't mention it">Checked, not found</span>`;
    case 'pending': return `<span class="badge">Checking menu…</span>`;
    case 'skipped': return `<span class="badge" title="Only the closest ${MENU_CHECKS_PER_WANT} places are checked">Menu not checked</span>`;
    default: return `<span class="badge" title="${esc(m.reason || '')}">Menu unknown</span>`;
  }
}
function openBadge(p) {
  if (p.open === true) return `<span class="badge ok">Open on arrival</span>`;
  if (p.open === false) return `<span class="badge bad">Closed on arrival</span>`;
  return `<span class="badge">Hours unknown</span>`;
}
const DIET_LABEL = { vegetarian: 'Vegetarian', vegan: 'Vegan', halal: 'Halal', gluten_free: 'Gluten-free' };

/** Transit times in the list are estimates; the chosen trip is looked up exactly. */
const about = secs => (state.query.mode === 'transit' && !(secs < 60) ? '~' : '');

function placeHtml(p, i, wi, picked) {
  const min = p.detourSec / 60;
  const detCls = min <= 5 ? '' : min <= 12 ? 'mid' : 'far';
  const kind = [p.category, p.cuisine].filter(Boolean).join(' · ');
  const diets = Object.entries(p.diet || {}).filter(([, v]) => v === true).map(([k]) => `<span class="badge">${DIET_LABEL[k]}</span>`).join('');
  return `<div class="place ${picked ? 'picked' : ''}" style="--pick:${COLORS[wi]}" data-w="${wi}" data-id="${esc(p.id)}">
    <div class="head"><span class="name">${i + 1}. ${esc(p.name)}</span><span class="det ${detCls}">${about(p.detourSec)}+${fmtMin(p.detourSec)}</span></div>
    <div class="meta">${esc(kind)}${p.address ? ' · ' + esc(p.address) : ''}</div>
    <div class="meta">${fmtDur(p.reachSec)} into the trip · arrive ${about()}${fmtTime(p.arrival)}${p.hoursText ? ` · <span title="${esc(p.hoursText)}">hours</span>` : ''}</div>
    <div class="badges">${picked ? '<span class="badge pick">Your stop</span>' : ''}${menuBadge(p.menu)}${openBadge(p)}${diets}${p.driveThrough ? '<span class="badge">Drive-through</span>' : ''}</div>
    ${p.menu?.status === 'on' && p.menu.snippet ? `<div class="snippet">“…${esc(p.menu.snippet)}…”</div>` : ''}
    <div class="meta">${esc(p.why?.text || '')}${p.why?.warn ? ` · <b style="color:var(--warn)">${esc(p.why.warn)}</b>` : ''}</div>
    ${p.website || p.phone ? `<div class="meta">${p.website ? `<a href="${esc(safeUrl(p.website))}" target="_blank" rel="noopener">Website</a>` : ''}${p.website && p.phone ? ' · ' : ''}${p.phone ? `<a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : ''}</div>` : ''}
  </div>`;
}

function renderResults(ls) {
  const res = state.results[state.active];
  const picks = state.picks[state.active];
  const providers = Object.keys(state.results);
  const tabs = providers.length > 1
    ? `<div class="tabs">${providers.map(p => `<button type="button" data-tab="${p}" class="${p === state.active ? 'on' : ''}">${label(p)}</button>`).join('')}</div>`
    : '';
  const controls = `<div class="controls">
    <label>Sort <select id="sort">
      <option value="smart" ${state.sort === 'smart' ? 'selected' : ''}>Smart</option>
      <option value="detour" ${state.sort === 'detour' ? 'selected' : ''}>Least added time</option>
      <option value="match" ${state.sort === 'match' ? 'selected' : ''}>Best match</option>
    </select></label>
    <label><input type="checkbox" id="showClosed" ${state.showClosed ? 'checked' : ''}> Show closed places</label>
  </div>`;
  const sections = res.wants.map((w, wi) => {
    const list = ls[wi];
    const closed = state.showClosed ? 0 : w.places.filter(p => p.open === false).length;
    const notes = [
      w.note,
      closed ? `${closed} closed on arrival hidden.` : '',
      w.hiddenByFilters ? `${w.hiddenByFilters} hidden by filters (often because the info is missing).` : '',
    ].filter(Boolean).join(' ');
    const kindLabel = { dish: 'food & drink', item: 'stores that may carry it', place: 'places', other: 'matched by name' }[w.kind] || '';
    return `<section class="want">
      <h2><span class="dot" style="background:${COLORS[wi]}"></span>${esc(w.want)} <span class="kind">${kindLabel}</span></h2>
      ${notes ? `<p class="note">${esc(notes)}</p>` : ''}
      ${list.map((p, i) => placeHtml(p, i, wi, picks[wi] === p.id)).join('')}
    </section>`;
  });
  $('#results').innerHTML = tabs + controls + sections.join('');
}

$('#results').addEventListener('click', e => {
  const tab = e.target.closest('button[data-tab]');
  if (tab) {
    state.active = tab.dataset.tab;
    if (tripLine) { map.removeLayer(tripLine); tripLine = null; }
    drawRoute();
    refresh();
    return;
  }
  if (e.target.closest('a')) return;
  const card = e.target.closest('.place');
  if (card) pick(+card.dataset.w, card.dataset.id);
});
$('#results').addEventListener('change', e => {
  if (e.target.id === 'sort') state.sort = e.target.value;
  if (e.target.id === 'showClosed') state.showClosed = e.target.checked;
  refresh();
});

function pick(wi, id) {
  state.manual[state.active][wi] = id;
  refresh();
  const p = state.results[state.active].wants[wi].places.find(x => x.id === id);
  if (p) map.panTo([p.lat, p.lon]);
}

// ---------- trip ----------
let tripTimer = null;
let lastTripKey = '';
function updateTrip(ls) {
  const key = state.active + '|' + tripStops(ls, state.picks[state.active]).map(s => s.place.id + ':' + s.wants.join(',')).join('|');
  if (key === lastTripKey && !$('#trip').hidden) return; // same stops: keep the current trip
  lastTripKey = key;
  clearTimeout(tripTimer);
  tripTimer = setTimeout(() => buildTrip(ls), 250);
}

async function buildTrip(ls) {
  const res = state.results[state.active];
  const q = state.query;
  const stops = tripStops(ls, state.picks[state.active]);
  const seq = ++state.tripSeq;
  if (!stops.length) {
    $('#trip').hidden = true;
    if (tripLine) { map.removeLayer(tripLine); tripLine = null; }
    return;
  }
  let trip;
  try {
    trip = await api('/api/trip', { from: q.from, to: q.to, mode: q.mode, leaveAt: res.leaveAt, stops: stops.map(s => ({ lat: s.place.lat, lon: s.place.lon })) });
  } catch (e) {
    if (seq === state.tripSeq) setStatus(e.message, 'err');
    return;
  }
  if (seq !== state.tripSeq) return; // a newer pick superseded this one

  if (tripLine) map.removeLayer(tripLine);
  tripLine = L.polyline(trip.coords, { color: '#e0662b', weight: 4, dashArray: '7 7' }).addTo(map);

  const added = Math.max(0, trip.duration - res.route.duration);
  const transit = q.mode === 'transit';
  const travelmode = q.mode === 'walk' ? 'walking' : 'driving';
  const gmaps = `https://www.google.com/maps/dir/?api=1&origin=${q.from.lat},${q.from.lon}&destination=${q.to.lat},${q.to.lon}` +
    `&waypoints=${encodeURIComponent(stops.slice(0, 9).map(s => `${s.place.lat},${s.place.lon}`).join('|'))}&travelmode=${travelmode}`;
  $('#trip').innerHTML = `<h2>Your trip</h2>
    <p class="total"><b>${fmtDur(trip.duration)}</b> with stops (<b>+${fmtMin(added)}</b>) · ${fmtKm(trip.distance)}</p>
    <ol>${stops.map((s, i) => `<li>${s.wants.map(wi => `<span class="dot" style="background:${COLORS[wi]}"></span>`).join(' ')}
      <b>${esc(s.place.name)}</b>: ${s.wants.map(wi => esc(res.wants[wi].want)).join(' + ')} · arrive ${fmtTime(transit ? trip.parts[i].arrive : s.place.arrival)}</li>`).join('')}</ol>
    ${transit ? transitHtml(trip, q, stops) : ''}
    <div class="actions">
      ${transit ? '' : `<a class="go" href="${esc(gmaps)}" target="_blank" rel="noopener">Open in Google Maps</a>`}
      <button type="button" id="share">Share trip</button>
      <span class="copied" id="copied"></span>
    </div>`;
  $('#trip').hidden = false;
  $('#share').onclick = shareTrip;
}

// ---------- share ----------
async function shareTrip() {
  const q = state.query;
  const st = {
    v: 1,
    from: { label: q.fromLabel, lat: q.from.lat, lon: q.from.lon },
    to: { label: q.toLabel, lat: q.to.lat, lon: q.to.lon },
    mode: q.mode, max: q.maxDetourMin, leaveAt: q.leaveAt, wants: q.wants, filters: q.filters,
    provider: q.provider, active: state.active, sort: state.sort, showClosed: state.showClosed,
    picks: state.picks[state.active],
  };
  const url = `${location.origin}${location.pathname}#t=${encodeState(st)}`;
  history.replaceState(null, '', url);
  try {
    await navigator.clipboard.writeText(url);
    $('#copied').textContent = 'Link copied';
  } catch {
    $('#copied').textContent = 'Copy the link from the address bar';
  }
}

async function restoreFromLink() {
  const m = location.hash.match(/^#t=(.+)$/);
  if (!m) return;
  const st = decodeState(m[1]);
  if (!st || st.v !== 1) return setStatus('That trip link could not be read.', 'err');
  state.from = st.from; $('#from').value = st.from.label || '';
  state.to = st.to; $('#to').value = st.to.label || '';
  $$('input[name=mode]').forEach(i => (i.checked = i.value === st.mode));
  $('#detour').value = st.max; $('#detourVal').textContent = st.max;
  if (st.leaveAt) {
    $('#leaveMode').value = 'later';
    $('#leaveAt').hidden = false;
    $('#leaveAt').value = toLocalInput(new Date(st.leaveAt));
  }
  state.wants = st.wants || [];
  renderChips();
  $$('input[name=diet]').forEach(i => (i.checked = st.filters?.diet?.includes(i.value)));
  $('#driveThrough').checked = !!st.filters?.driveThrough;
  updateFilterCount();
  if (state.googleEnabled && st.provider) $('#provider').value = st.provider;
  state.sort = st.sort || 'smart';
  state.showClosed = !!st.showClosed;
  await search({ active: st.active, picks: st.picks });
}

// ---------- start ----------
setupAutocomplete($('#from'), 'from');
setupAutocomplete($('#to'), 'to');
renderChips();
try {
  const cfg = await api('/api/config');
  state.googleEnabled = cfg.googleEnabled;
  $('#providerField').hidden = !cfg.googleEnabled;
} catch {}
restoreFromLink();

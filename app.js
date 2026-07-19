/* =====================================================================
 * Ferieberegner — vanilla JS, no dependencies.
 *
 * Model: "samtidighedsferie" (new Danish Holiday Act, in force 1 Sep 2020)
 *
 * Holiday is earned continuously: a new *ferieår* begins every 1 September.
 *   - Ferieår y1:  earned 1 Sep y1 .. 31 Aug y1+1  (2.08 days/month, max 25)
 *   - Its days may be HELD 1 Sep y1 .. 31 Dec y1+1 (a 16-month window).
 *   - Because the holding windows overlap, in Sep–Dec you usually have TWO
 *     ferieår available at once: last year's tail + this year's fresh days.
 *   - Days from a ferieår that aren't held before 31 Dec y1+1 lapse (default).
 *
 * The calendar therefore spans several ferieår continuously; each pool is
 * tracked separately and holidays are drawn FIFO (oldest available first),
 * which is what makes the August→September transition make sense.
 *
 * Everything runs in the browser; the plan is stored in localStorage.
 * ===================================================================== */

'use strict';

/* ------------------------------ constants ------------------------------ */

const DAYS_PER_YEAR     = 25;                   // legal full-year entitlement
const ACCRUAL_PER_MONTH = DAYS_PER_YEAR / 12;   // = 2.0833.. (communicated as 2,08/md.)
const MAIN_HOLIDAY_DAYS = 15;                   // 3 weeks in the main period
const STORE = 'ferieplan.v2';

const MONTHS_DA = ['januar','februar','marts','april','maj','juni',
                   'juli','august','september','oktober','november','december'];
const DOW_DA = ['Ma','Ti','On','To','Fr','Lø','Sø'];   // Monday-first

// One colour per ferieår (cycled). Chosen to read on light + dark.
const AAR_COLORS = ['#2f6fed','#e0733a','#12a58c','#a24bd6','#c0396b'];

/* ------------------------------ state ---------------------------------- */

const state = {
  startYear: null,        // y1 of the first visible ferieår
  endYear: null,          // y1 of the last visible ferieår (inclusive)
  employmentStart: '',    // 'YYYY-MM-DD' or '' — start date / opgørelsesdato
  startMode: 'new',       // 'new' (saldo starts at 0) | 'existing' (seeded balance)
  startBalances: {},      // { [y1]: days already accrued at employmentStart } (existing mode)
  monthlySalary: '',      // string from <input>
  payScheme: 'loen',      // 'loen' (ferie med løn + 1%) | 'godt' (feriegodtgørelse 12,5%)
  forskudMode: 'forskud', // 'forskud' (advance holiday allowed, balance may go negative)
                          // | 'paycheck' (no advance holiday; excess days are unpaid leave)
  customDays: null,       // Set of enabled customary-day ids (see CUSTOM_DAYS)
  selected: new Set(),    // day keys 'YYYY-M-D' (month 0-based) planned as holiday
};

/* ------------------------------ date utils ----------------------------- */

const dayKey = (y, m, d) => `${y}-${m}-${d}`;           // m is 0-based
const keyFromDate = (dt) => dayKey(dt.getFullYear(), dt.getMonth(), dt.getDate());

function isWeekend(dt) { const g = dt.getDay(); return g === 0 || g === 6; }
function isoDow(dt) { return (dt.getDay() + 6) % 7; }    // Mon=0 .. Sun=6
function lastDayOfMonth(y, m) { return new Date(y, m + 1, 0).getDate(); }
function addDays(dt, n) { const c = new Date(dt); c.setDate(c.getDate() + n); return c; }

function parseISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// Anonymous Gregorian algorithm (computus) -> Easter Sunday for a year.
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const mm = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * mm + 114) / 31);      // 3=March, 4=April
  const day = ((h + l - 7 * mm + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

// Statutory Danish public holidays (helligdage) -> Map dayKey -> { name, custom:false }.
// This is the complete legal list; Store Bededag was abolished with effect from 2024.
function statutoryHolidays(year) {
  const map = new Map();
  const add = (dt, name) => map.set(keyFromDate(dt), { name, custom: false });
  const E = easterSunday(year);
  add(new Date(year, 0, 1),  'Nytårsdag');
  add(addDays(E, -3),        'Skærtorsdag');
  add(addDays(E, -2),        'Langfredag');
  add(E,                     'Påskedag');
  add(addDays(E, 1),         '2. påskedag');
  if (year < 2024) add(addDays(E, 26), 'Store bededag'); // abolished from 2024
  add(addDays(E, 39),        'Kristi himmelfartsdag');
  add(addDays(E, 49),        'Pinsedag');
  add(addDays(E, 50),        '2. pinsedag');
  add(new Date(year, 11, 25),'Juledag');
  add(new Date(year, 11, 26),'2. juledag');
  return map;
}

const holidayCache = new Map();
function statutoryFor(year) {
  if (!holidayCache.has(year)) holidayCache.set(year, statutoryHolidays(year));
  return holidayCache.get(year);
}

// Customary days off — NOT statutory helligdage, but commonly free (in whole or part).
// Fixed-date; each can be toggled on/off by the user.
const CUSTOM_DAYS = [
  { id: 'may1',  name: '1. maj',           month: 4,  day: 1,  note: 'ofte halv dag' },
  { id: 'jun5',  name: 'Grundlovsdag',     month: 5,  day: 5,  note: 'ofte halv/hel dag' },
  { id: 'dec24', name: 'Juleaftensdag',    month: 11, day: 24, note: 'fri de fleste steder' },
  { id: 'dec31', name: 'Nytårsaftensdag',  month: 11, day: 31, note: 'ofte fri/halv dag' },
];
const CUSTOM_DEFAULT = ['dec24', 'dec31'];   // enabled by default

function customDayFor(dt) {
  const m = dt.getMonth(), d = dt.getDate();
  return CUSTOM_DAYS.find(c => c.month === m && c.day === d) || null;
}

// Statutory first; then an enabled customary day. Returns { name, custom } or null.
function holidayInfo(dt) {
  const stat = statutoryFor(dt.getFullYear()).get(keyFromDate(dt));
  if (stat) return stat;
  const c = customDayFor(dt);
  if (c && state.customDays.has(c.id)) return { name: c.name, custom: true };
  return null;
}

/* --------------------------- ferieår helpers --------------------------- */

// Which ferieår (y1) a date accrues into: Sep–Dec -> that year, Jan–Aug -> prev.
function earningYearOf(dt) {
  const m = dt.getMonth(), y = dt.getFullYear();
  return m >= 8 ? y : y - 1;
}

// Holding window of a ferieår: 1 Sep y1 .. 31 Dec y1+1.
function holdWindow(y1) { return { start: new Date(y1, 8, 1), end: new Date(y1 + 1, 11, 31) }; }
// Earning window of a ferieår: 1 Sep y1 .. 31 Aug y1+1.
function earnWindow(y1) { return { start: new Date(y1, 8, 1), end: new Date(y1 + 1, 7, 31) }; }

// The ferieår currently tracked/visible (startYear .. endYear inclusive).
function trackedYears() {
  const out = [];
  for (let y = state.startYear; y <= state.endYear; y++) out.push(y);
  return out;
}

// Holding windows are 16 months long but open every 12, so on any date either
// one pool is open (Jan–Aug) or two overlap (Sep–Dec: the expiring previous
// ferieår + the new one). These are the pools a starting balance can seed.
function openPoolsAt(d) {
  const out = [];
  const y = d.getFullYear();
  for (let y1 = y - 2; y1 <= y + 1; y1++) {
    const w = holdWindow(y1);
    if (d >= w.start && d <= w.end) out.push(y1);
  }
  return out.sort((a, b) => a - b);
}

// The start date (opgørelsesdato), or null when none is set.
function startDate() { return state.employmentStart ? parseISO(state.employmentStart) : null; }

// Days already accrued into ferieår y1 at the start date (existing mode only).
function seedForYear(y1) {
  if (state.startMode !== 'existing') return 0;
  const v = state.startBalances[y1];
  return (typeof v === 'number' && v > 0) ? v : 0;
}

// Full continuous span of months rendered: from the start date's month (locked
// months before the start date are hidden) — or 1 Sep(startYear) when no start
// date is set — through 31 Dec(endYear+1).
function viewStart() {
  const d = startDate();
  const poolStart = new Date(state.startYear, 8, 1);
  if (d) {
    const monthStart = new Date(d.getFullYear(), d.getMonth(), 1);
    return monthStart > poolStart ? monthStart : poolStart;
  }
  return poolStart;
}
function viewEnd()   { return new Date(state.endYear + 1, 11, 31); }

function monthsInView() {
  const out = [];
  const start = viewStart(), end = viewEnd();
  let y = start.getFullYear(), m = start.getMonth();
  while (y < end.getFullYear() || (y === end.getFullYear() && m <= end.getMonth())) {
    out.push({ y, m });
    m++; if (m > 11) { m = 0; y++; }
  }
  return out;
}

function aarColor(y1) {
  const i = ((y1 % AAR_COLORS.length) + AAR_COLORS.length) % AAR_COLORS.length;
  return AAR_COLORS[i];
}
function aarLabel(y1) {
  return `${String(((y1 % 100) + 100) % 100).padStart(2, '0')}/${String((y1 + 1) % 100).padStart(2, '0')}`;
}

// A distinct SVG texture per ferieår (cycled) so overlapping ferieår read apart
// even in greyscale / for colour-blind users. `color` is baked in; on an 8×8 tile.
function texturePattern(id, color, idx) {
  const t = ((idx % 5) + 5) % 5;
  const bg = `<rect width="8" height="8" fill="${color}" opacity="0.20"/>`;
  const s = `stroke="${color}" stroke-width="1.2" stroke-opacity="0.7" stroke-linecap="square"`;
  // Each diagonal is drawn as three segments (main line + the two corner
  // continuations) so the hatch tiles seamlessly instead of breaking into
  // disconnected dashes where a line crosses an 8×8 tile boundary.
  const diagUp   = 'M0,8 L8,0 M-2,2 L2,-2 M6,10 L10,6';   // continuous /
  const diagDown = 'M0,0 L8,8 M6,-2 L10,2 M-2,6 L2,10';   // continuous \
  let fg;
  if (t === 0)      fg = `<path d="${diagUp}" ${s}/>`;                 // diagonal /
  else if (t === 1) fg = `<path d="${diagDown}" ${s}/>`;              // diagonal \
  else if (t === 2) fg = `<circle cx="4" cy="4" r="1.35" fill="${color}" opacity="0.72"/>`; // dots
  else if (t === 3) fg = `<path d="M0,4 L8,4" ${s}/>`;                 // horizontal
  else              fg = `<path d="${diagUp} ${diagDown}" ${s}/>`;     // cross-hatch
  return `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse">${bg}${fg}</pattern>`;
}

// A 16×16 standalone swatch echoing a ferieår's chart texture, for the legend.
// The border is a separate fill:none rect drawn on top of the texture so the
// outline reads as one continuous line instead of being broken by the hatching.
function textureSwatch(y1, idx) {
  const pid = `legpat-${y1}`;
  const c = aarColor(y1);
  return `<svg class="tex-swatch" width="16" height="16" aria-hidden="true">`
    + texturePattern(pid, c, idx)
    + `<rect x="1" y="1" width="14" height="14" rx="3" fill="url(#${pid})"/>`
    + `<rect x="1" y="1" width="14" height="14" rx="3" fill="none" `
    + `stroke="${c}" stroke-width="1" stroke-opacity="0.7"/></svg>`;
}

// A 16×16 swatch echoing the dashed "loft" reference line, for the legend.
function lineSwatch(varName) {
  return `<svg class="tex-swatch" width="16" height="16" aria-hidden="true">`
    + `<line x1="1" y1="8" x2="15" y2="8" stroke="var(${varName})" `
    + `stroke-width="1.6" stroke-dasharray="5 4"/></svg>`;
}

// Days earned in ferieår y1 as of date d, capped 25. A starting balance seeds
// the pool with days already accrued at the start date; only whole months
// *after* the start date accrue further (months before it are locked into the
// seed, so they are not recounted here).
function earnedInYear(y1, d) {
  const empStart = startDate();
  const seed = seedForYear(y1);
  let months = 0;
  for (let i = 0; i < 12; i++) {
    const ms = new Date(y1, 8 + i, 1);
    const me = new Date(ms.getFullYear(), ms.getMonth(), lastDayOfMonth(ms.getFullYear(), ms.getMonth()));
    if (empStart && empStart > ms) continue;   // locked (pre-start) month — folded into the seed
    if (me <= d) months++;
  }
  return Math.min(seed + months * ACCRUAL_PER_MONTH, DAYS_PER_YEAR);
}
// Full entitlement of a ferieår (earned by end of its earning window).
function entitlementYear(y1) { return earnedInYear(y1, earnWindow(y1).end); }

/* --------------------------- allocation -------------------------------- */

// Fund each planned holiday day (one whole day) from the ferieår pools FIFO:
// drain the oldest open pool down to its exact earned balance — which may be
// fractional — before spilling the remainder into the next pool. A single day
// can therefore split across the seam between two ferieår (e.g. 0.08 dg. from
// the old pool + 0.92 from the new), so the old pool's fraction is actually
// held instead of lapsing. Anything no active pool can cover is forskud.
function allocatePlan() {
  const tracked = trackedYears();
  const trackedSet = new Set(tracked);
  const alloc = new Map(tracked.map(y => [y, 0]));   // fractional days taken per pool
  const dayAlloc = new Map();                        // dayKey -> [{ y1, amount }] FIFO order
  const unpaidByDay = new Map();                     // dayKey -> fractional day taken as unpaid leave
  const paycheck = state.forskudMode === 'paycheck'; // no advance holiday: excess is unpaid

  const days = [...state.selected]
    .map(k => { const [y, m, d] = k.split('-').map(Number); return { key: k, dt: new Date(y, m, d) }; })
    .sort((a, b) => a.dt - b.dt);

  for (const { key, dt } of days) {
    // pools whose holding window is open on this date, oldest first
    const active = tracked.filter(y1 => { const w = holdWindow(y1); return dt >= w.start && dt <= w.end; });
    const parts = [];
    let need = 1;   // one whole holiday day to fund
    for (const y1 of active) {
      if (need <= 1e-9) break;
      const avail = earnedInYear(y1, dt) - alloc.get(y1);
      if (avail <= 1e-9) continue;                   // pool exhausted — try the next
      const take = Math.min(avail, need);
      alloc.set(y1, alloc.get(y1) + take);
      parts.push({ y1, amount: take });
      need -= take;
    }
    if (need > 1e-9) {
      if (paycheck) {
        // No advance holiday allowed: the uncovered part is taken as unpaid
        // leave (deducted from pay). It draws on no ferieår pool, so the saldo
        // never dips below zero — the day is simply recorded as unpaid.
        unpaidByDay.set(key, need);
      } else {
        // advance holiday (forskud) against the ferieår this month accrues into,
        // if tracked; else youngest active / last pool.
        const ey = earningYearOf(dt);
        const fb = trackedSet.has(ey) ? ey
          : (active.length ? active[active.length - 1] : tracked[tracked.length - 1]);
        alloc.set(fb, (alloc.get(fb) || 0) + need);
        parts.push({ y1: fb, amount: need });
      }
    }
    dayAlloc.set(key, parts);
  }
  return { alloc, dayAlloc, tracked, unpaidByDay };
}

/* --------------------------- persistence ------------------------------- */

function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify({
      startYear: state.startYear,
      endYear: state.endYear,
      employmentStart: state.employmentStart,
      startMode: state.startMode,
      startBalances: state.startBalances,
      monthlySalary: state.monthlySalary,
      payScheme: state.payScheme,
      forskudMode: state.forskudMode,
      customDays: [...state.customDays],
      selected: [...state.selected],
    }));
  } catch (e) {}
}
function load() {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return false;
    const d = JSON.parse(raw);
    state.startYear = d.startYear;
    state.endYear = (d.endYear != null) ? d.endYear
      : (d.spanYears ? d.startYear + d.spanYears - 1 : d.startYear + 1);
    state.employmentStart = d.employmentStart || '';
    state.startMode = (d.startMode === 'existing') ? 'existing' : 'new';
    state.startBalances = (d.startBalances && typeof d.startBalances === 'object') ? d.startBalances : {};
    state.monthlySalary = d.monthlySalary || '';
    state.payScheme = d.payScheme || 'loen';
    state.forskudMode = (d.forskudMode === 'paycheck') ? 'paycheck' : 'forskud';
    state.customDays = new Set(d.customDays || CUSTOM_DEFAULT);
    state.selected = new Set(d.selected || []);
    return true;
  } catch (e) { return false; }
}

/* --------------------------- formatting -------------------------------- */

const fmtDays = (n) => (Math.round(n * 100) / 100)
  .toLocaleString('da-DK', { maximumFractionDigits: 2 });
const fmtKr = (n) => Math.round(n).toLocaleString('da-DK') + ' kr.';

/* ============================ RENDERING ================================ */

const el = {
  startYear: document.getElementById('startYear'),
  endYear: document.getElementById('endYear'),
  rangeHint: document.getElementById('rangeHint'),
  employmentStart: document.getElementById('employmentStart'),
  startModeNew: document.getElementById('startModeNew'),
  startModeExisting: document.getElementById('startModeExisting'),
  startDateLabel: document.getElementById('startDateLabel'),
  startBalanceBox: document.getElementById('startBalanceBox'),
  startHint: document.getElementById('startHint'),
  monthlySalary: document.getElementById('monthlySalary'),
  payScheme: document.getElementById('payScheme'),
  forskudMode: document.getElementById('forskudMode'),
  customDaysList: document.getElementById('customDaysList'),
  clearPlan: document.getElementById('clearPlan'),
  getStarted: document.getElementById('getStarted'),
  goToCalendar: document.getElementById('goToCalendar'),
  calNav: document.getElementById('calNav'),
  stats: document.getElementById('stats'),
  moneyNote: document.getElementById('moneyNote'),
  breakdown: document.getElementById('ferieaarBreakdown'),
  warnings: document.getElementById('warnings'),
  chart: document.getElementById('chart'),
  chartLegend: document.getElementById('chartLegend'),
  calendar: document.getElementById('calendar'),
  calLegend: document.getElementById('calLegend'),
  themeToggle: document.getElementById('themeToggle'),
};

function currentFerieaar() {
  const now = new Date();
  return now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
}

// When a start date is set it drives the first tracked ferieår (and hides the
// months before it); "Fra ferieår" then just reflects that derived value.
// Existing mode anchors on the oldest open pool so an expiring *overført* pool
// stays tracked; new mode anchors on the ferieår the start date accrues into.
function normalizeStart() {
  const d = startDate();
  if (d) {                                  // drop any planned days before the start
    for (const k of [...state.selected]) {
      const [yy, mm, dd] = k.split('-').map(Number);
      if (new Date(yy, mm, dd) < d) state.selected.delete(k);
    }
  }
  if (!d) {                                 // no start date → classic behaviour
    // Mode is kept (so "Eksisterende" survives until a date is chosen), but a
    // balance can't be attributed to a pool without a date, so none is seeded.
    state.startBalances = {};
    if (state.startYear < currentFerieaar()) state.startYear = currentFerieaar();
    if (state.endYear < state.startYear) state.endYear = state.startYear;
    return;
  }
  const pools = openPoolsAt(d);
  state.startYear = (state.startMode === 'existing') ? pools[0] : earningYearOf(d);
  if (state.endYear < state.startYear) state.endYear = state.startYear;

  // Keep only balances for pools that are actually open at this start date.
  const next = {};
  if (state.startMode === 'existing') {
    for (const y1 of pools) {
      const v = state.startBalances[y1];
      if (typeof v === 'number' && v > 0) next[y1] = v;
    }
  }
  state.startBalances = next;
}

function renderYearOptions() {
  const cur = currentFerieaar();
  const opt = (y) => `<option value="${y}">Ferieår ${aarLabel(y)}</option>`;
  const dateDriven = !!startDate();

  // Start: the derived value when a start date drives it, else current+forward.
  const startLo = Math.min(state.startYear, cur);
  const starts = [];
  for (let y = startLo; y <= cur + 5; y++) starts.push(y);
  el.startYear.innerHTML = starts.map(opt).join('');
  el.startYear.value = String(state.startYear);
  el.startYear.disabled = dateDriven;
  el.startYear.title = dateDriven ? 'Styret af startdatoen' : '';

  // End: from the chosen start year forward.
  const ends = [];
  for (let y = state.startYear; y <= state.startYear + 5; y++) ends.push(y);
  el.endYear.innerHTML = ends.map(opt).join('');
  el.endYear.value = String(state.endYear);

  el.rangeHint.textContent =
    `Viser ferieår ${aarLabel(state.startYear)}–${aarLabel(state.endYear)}. ` +
    (dateDriven
      ? `Måneder før startdatoen er skjult; kan afholdes til 31. dec ${state.endYear + 1}.`
      : `Optjening 1. sep ${state.startYear} og frem; kan afholdes til 31. dec ${state.endYear + 1}.`);
}

// Mode radios, start-date label, and the per-open-pool starting-balance fields.
function renderStartConfig() {
  const existing = state.startMode === 'existing';
  el.startModeNew.checked = !existing;
  el.startModeExisting.checked = existing;
  el.employmentStart.value = state.employmentStart;
  el.startDateLabel.textContent = existing ? 'Startdato (opgørelsesdato)' : 'Ansættelsesstart';

  const d = startDate();
  if (!existing) {
    el.startBalanceBox.hidden = true;
    el.startBalanceBox.innerHTML = '';
    el.startHint.textContent = d
      ? 'Du optjener ferie fra denne dato; saldoen starter på 0. Måneder før datoen skjules.'
      : 'Du optjener først ferie fra denne dato. Måneder før datoen skjules. Lad stå tom = hele ferieåret.';
    return;
  }

  el.startBalanceBox.hidden = false;
  if (!d) {
    el.startBalanceBox.innerHTML =
      `<p class="hint muted">Vælg en startdato ovenfor for at indtaste allerede optjente feriedage.</p>`;
    el.startHint.textContent = 'Indtast de feriedage du allerede har optjent på startdatoen (fx fra lønsystemet).';
    return;
  }

  const pools = openPoolsAt(d);         // 1 (Jan–Aug) or 2 (Sep–Dec) open pools
  const two = pools.length > 1;
  const rows = pools.map((y1, idx) => {
    const seed = state.startBalances[y1];
    const oldest = idx === 0 && two;
    const label = two
      ? (oldest ? `Overført fra ${aarLabel(y1)}` : `Optjent i ${aarLabel(y1)}`)
      : `Optjent i ${aarLabel(y1)}`;
    const lapse = `bortfalder 31. dec ${y1 + 1}`;
    return `<label class="sub-field balance-row${oldest ? ' lapse-soon' : ''}">
        <span>${label} <small class="lapse">${lapse}</small></span>
        <input type="number" min="0" max="25" step="0.01" inputmode="decimal"
               data-y1="${y1}" value="${(typeof seed === 'number' && seed > 0) ? seed : ''}"
               placeholder="0">
      </label>`;
  }).join('');
  el.startBalanceBox.innerHTML = rows;
  el.startHint.textContent = two
    ? 'To ferieår er åbne på startdatoen. Fordel din saldo: den overførte del bortfalder først — hold øje med dens frist.'
    : 'Indtast de feriedage du allerede har optjent på startdatoen (fx fra lønsystemet).';
}

function statTile(val, lbl, cls = '') {
  return `<div class="stat ${cls}"><div class="val">${val}</div><div class="lbl">${lbl}</div></div>`;
}

function renderStats() {
  const tracked = trackedYears();
  const planned = state.selected.size;
  const entitle = tracked.reduce((a, y) => a + entitlementYear(y), 0);
  const remaining = entitle - planned;
  const salary = parseFloat(state.monthlySalary) || 0;
  const annual = salary * 12;

  let tiles = '';
  tiles += statTile(fmtDays(planned), 'Planlagte feriedage', 'accent');
  tiles += statTile(fmtDays(entitle), `Optjenes i ${tracked.length} ferieår`);
  if (state.forskudMode === 'paycheck') {
    const { unpaidByDay } = allocatePlan();
    const unpaid = [...unpaidByDay.values()].reduce((a, b) => a + b, 0);
    tiles += unpaid > 1e-9
      ? statTile(fmtDays(unpaid), 'Ubetalt frihed (trækkes i løn)', 'bad')
      : statTile(fmtDays(remaining), 'Rest til rådighed', 'good');
  } else {
    tiles += statTile(fmtDays(remaining),
      remaining < 0 ? 'Overtrukket (forskud)' : 'Rest til rådighed',
      remaining < 0 ? 'bad' : 'good');
  }
  tiles += statTile((Math.round(planned / 5 * 10) / 10) + ' uger', 'Svarer til ca.');
  const godt = state.payScheme === 'godt';
  if (salary > 0) {
    tiles += godt
      ? statTile(fmtKr(annual * 0.125), 'Feriegodtgørelse (12,5% / år, brutto)')
      : statTile(fmtKr(annual * 0.01), 'Ferietillæg (1% / år, brutto)');
  }
  el.stats.innerHTML = tiles;

  if (el.getStarted) el.getStarted.hidden = planned > 0;

  el.moneyNote.innerHTML = salary > 0
    ? (godt
        ? `<b>Feriegodtgørelse:</b> du får <b>12,5%</b> af din ferieberettigede løn i stedet for
           løn under ferien. Beløbet står på <b>FerieKonto</b> og udbetales, når du holder ferien.`
        : `<b>Ferie med løn:</b> du får din <b>almindelige løn under ferien</b> plus et
           <b>ferietillæg på 1%</b>. Tillægget udbetales typisk med <b>maj-</b> og <b>august-lønnen</b>
           (eller efterhånden som ferien holdes).`)
    : '';
}

function renderBreakdown() {
  const { alloc, dayAlloc, tracked } = allocatePlan();
  const today = new Date();

  const rows = tracked.map(y1 => {
    const earned = entitlementYear(y1);
    const used = alloc.get(y1) || 0;
    const w = holdWindow(y1);

    // main holiday: this ferieår's share of days that fall in 1 May–30 Sep (y1+1)
    let main = 0;
    for (const [key, parts] of dayAlloc) {
      const [yy, mm, dd] = key.split('-').map(Number);
      const dt = new Date(yy, mm, dd);
      if (dt.getMonth() < 4 || dt.getMonth() > 8) continue;
      for (const p of parts) if (p.y1 === y1) main += p.amount;
    }

    const unheld = Math.max(0, earned - used);
    const expired = today > w.end;
    const pct = earned > 0 ? Math.min(100, used / earned * 100) : 0;

    let note = '';
    if (used > earned + 1e-9) {
      note = `<span class="aar-note bad">${fmtDays(used - earned)} dg. forskud</span>`;
    } else if (unheld > 1e-9) {
      note = `<span class="aar-note ${expired ? 'bad' : 'muted'}">`
        + `${expired ? 'bortfaldt' : 'bortfalder'} ${fmtDays(unheld)} dg. `
        + `${expired ? '' : 'hvis ikke afholdt '}inden 31. dec ${y1 + 1}</span>`;
    } else {
      note = `<span class="aar-note good">fuldt planlagt</span>`;
    }

    const mainOk = main >= MAIN_HOLIDAY_DAYS - 1e-9;

    return `<div class="aar-row">
      <div class="aar-head">
        <span class="aar-dot" style="background:${aarColor(y1)}"></span>
        <b>Ferieår ${aarLabel(y1)}</b>
        <span class="aar-window">afh. 1. sep ${y1} – 31. dec ${y1 + 1}</span>
      </div>
      <div class="aar-bar"><span style="width:${pct}%;background:${aarColor(y1)}"></span></div>
      <div class="aar-meta">
        <span>Optjent <b>${fmtDays(earned)}</b></span>
        <span>Planlagt <b>${fmtDays(used)}</b></span>
        <span class="${mainOk ? 'good' : 'muted'}">Hovedferie ${fmtDays(main)}/${MAIN_HOLIDAY_DAYS}</span>
        ${note}
      </div>
    </div>`;
  });

  el.breakdown.innerHTML = rows.join('');
}

function renderWarnings() {
  const out = [];
  if (state.forskudMode === 'paycheck') {
    const { unpaidByDay } = allocatePlan();
    const unpaid = [...unpaidByDay.values()].reduce((a, b) => a + b, 0);
    if (unpaid > 0.001) {
      out.push(`<div class="warn alert">⚠️ <span>Du planlægger <b>${fmtDays(unpaid)} dage</b>
        mere, end du har optjent på det tidspunkt. Da forskudsferie er slået fra, afholdes de
        som <b>ubetalt frihed</b> og trækkes i lønnen.</span></div>`);
    }
  } else {
    const series = buildSeries();
    const minBal = series.reduce((a, p) => Math.min(a, p.balance), Infinity);
    if (minBal < -0.001) {
      out.push(`<div class="warn alert">⚠️ <span>På et tidspunkt afholder du
        <b>${fmtDays(-minBal)} dage</b> mere, end du har optjent på det tidspunkt.
        Det er <b>forskudsferie</b> og kræver aftale med din arbejdsgiver.</span></div>`);
    }
  }
  el.warnings.innerHTML = out.join('');
}

/* ------------------------- time series for chart ----------------------- */

// Daily total balance across all tracked ferieår (each pool drops out of the
// sum once its holding window closes — that downward step is a lapse).
function buildSeries() {
  const tracked = trackedYears();
  const start = viewStart(), end = viewEnd();
  const { dayAlloc } = allocatePlan();

  // per-pool allocation events (date + fractional amount drawn), chronological
  const poolEvents = new Map(tracked.map(y => [y, []]));
  for (const [key, parts] of dayAlloc) {
    const [yy, mm, dd] = key.split('-').map(Number);
    const dt = new Date(yy, mm, dd);
    for (const p of parts) {
      if (!poolEvents.has(p.y1)) poolEvents.set(p.y1, []);
      poolEvents.get(p.y1).push({ dt, amount: p.amount });
    }
  }
  for (const arr of poolEvents.values()) arr.sort((a, b) => a.dt - b.dt);

  const ptr = new Map([...poolEvents.keys()].map(y => [y, 0]));
  const cum = new Map([...poolEvents.keys()].map(y => [y, 0]));

  const pts = [];
  const total = Math.round((end - start) / 86400000);
  for (let i = 0; i <= total; i++) {
    const dt = addDays(start, i);
    for (const y1 of poolEvents.keys()) {
      const arr = poolEvents.get(y1);
      while (ptr.get(y1) < arr.length && arr[ptr.get(y1)].dt <= dt) {
        cum.set(y1, cum.get(y1) + arr[ptr.get(y1)].amount); ptr.set(y1, ptr.get(y1) + 1);
      }
    }
    let bal = 0, avail = 0;
    const per = new Map();   // y1 -> this ferieår's remaining balance (earned − taken) today
    for (const y1 of tracked) {
      const w = holdWindow(y1);
      // Drop an expiring ferieår from the totals ON its 31 Dec window-end day
      // (exclusive end) rather than the day after. That lines its −accrual
      // departure up with the next ferieår's December +accrual, so the seam
      // between two ferieår nets out instead of showing a one-day spike.
      // The last tracked ferieår has no successor and its window end is the
      // chart's right edge, so keep it inclusive to avoid a drop-to-zero there.
      const inWindow = dt >= w.start &&
        (y1 === state.endYear ? dt <= w.end : dt < w.end);
      let v = 0;
      if (inWindow) {
        const earned = earnedInYear(y1, dt);
        v = earned - (cum.get(y1) || 0);
        bal += v;
        avail += earned;
      }
      per.set(y1, v);
    }
    pts.push({ i, dt, balance: bal, available: avail, per });
  }
  return pts;
}

/* ------------------------------- chart --------------------------------- */

// Live geometry + data for the last-rendered chart, read by the hover handlers.
let chartCtx = null;

// Build a filled area polygon from a top edge and a bottom edge (both left→right).
function areaPath(tops, bots) {
  const up = tops.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const down = bots.slice().reverse().map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return `${up} ${down} Z`;
}

function renderChart() {
  const series = buildSeries();
  const tracked = trackedYears();
  const W = 900, H = 320;
  const padL = 34, padR = 12, padT = 22, padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // y-range must cover the tallest positive stack and deepest forskud stack.
  let maxStackPos = 0, minStackNeg = 0;
  for (const p of series) {
    let sp = 0, sn = 0;
    for (const y1 of tracked) { const v = p.per.get(y1) || 0; if (v > 0) sp += v; else sn += v; }
    if (sp > maxStackPos) maxStackPos = sp;
    if (sn < minStackNeg) minStackNeg = sn;
  }
  const maxAvail = Math.max(...series.map(p => p.available), DAYS_PER_YEAR);
  const yTop = Math.ceil(Math.max(maxAvail, maxStackPos) + 1);
  const yBot = Math.floor(Math.min(0, minStackNeg) - (minStackNeg < 0 ? 1 : 0));

  const n = series.length - 1 || 1;
  const startMs = series[0].dt.getTime();
  const X = (i) => padL + (i / n) * plotW;
  const Xd = (dt) => X(Math.round((dt.getTime() - startMs) / 86400000));
  const Y = (v) => padT + (yTop - v) / (yTop - yBot) * plotH;

  const parts = [];

  // <defs>: one colour+texture pattern per ferieår. Forskud (negative) portions
  // reuse the same pattern — they read as advance holiday purely by sitting
  // below the zero axis, keeping their ferieår's colour and texture.
  let defs = '';
  tracked.forEach((y1, idx) => {
    defs += texturePattern(`pat-${y1}`, aarColor(y1), idx);
  });
  parts.push(`<defs>${defs}</defs>`);

  // ferieår labels above the plot (no top bar band — the 1 Sep boundary lines
  // and per-ferieår textures already mark each holding period).
  tracked.forEach((y1) => {
    const w = holdWindow(y1);
    const x1 = Math.max(padL, Xd(w.start));
    const x2 = Math.min(W - padR, Xd(w.end));
    if (x2 <= x1) return;
    parts.push(`<text class="axis-text" x="${(x1 + 4).toFixed(1)}" y="${(padT - 6).toFixed(1)}" fill="${aarColor(y1)}">${aarLabel(y1)}</text>`);
  });

  // horizontal grid + y labels
  const yStep = (yTop - yBot) > 30 ? 10 : 5;
  for (let v = Math.ceil(yBot / yStep) * yStep; v <= yTop; v += yStep) {
    const y = Y(v);
    parts.push(`<line class="grid-line" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>`);
    parts.push(`<text class="axis-text" x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end">${v}</text>`);
  }

  // month ticks + 1 Sep ferieår boundaries
  monthsInView().forEach(({ y, m }, idx) => {
    const x = Xd(new Date(y, m, 1));
    if (m === 8) { // 1 Sep — start of a ferieår
      parts.push(`<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="var(--ink-soft)" stroke-width="1" stroke-dasharray="3 3" opacity="0.4"/>`);
    }
    if (idx % 3 === 0) {
      parts.push(`<text class="axis-text" x="${x.toFixed(1)}" y="${H - padB + 16}" text-anchor="middle">${MONTHS_DA[m].slice(0,3)}</text>`);
      parts.push(`<text class="axis-text" x="${x.toFixed(1)}" y="${H - padB + 30}" text-anchor="middle" opacity="0.7">'${String(y % 100).padStart(2,'0')}</text>`);
    }
  });

  const zeroY = Y(0);

  // Feriesaldo as a stack of per-ferieår bands. FIFO: the oldest ferieår is
  // drawn down first, so it sits at the bottom of the positive stack and its
  // band is the first to shrink. Forskud (negative) stacks below zero, keeping
  // each ferieår's texture but tinted red to flag advance holiday.
  const posBase = new Array(series.length).fill(0);
  const negBase = new Array(series.length).fill(0);
  tracked.forEach((y1) => {
    const posTop = [], posBot = [], negTop = [], negBot = [];
    let anyPos = false, anyNeg = false;
    for (let k = 0; k < series.length; k++) {
      const x = X(series[k].i);
      const v = series[k].per.get(y1) || 0;
      // positive slice (epsilon guard so float noise doesn't draw a hairline)
      const pb = posBase[k];
      posBot.push([x, Y(pb)]);
      posTop.push([x, Y(v > 1e-9 ? pb + v : pb)]);
      if (v > 1e-9) { posBase[k] = pb + v; anyPos = true; }
      // negative slice (grows downward)
      const nb = negBase[k];
      negTop.push([x, Y(nb)]);
      negBot.push([x, Y(v < -1e-9 ? nb + v : nb)]);
      if (v < -1e-9) { negBase[k] = nb + v; anyNeg = true; }
    }
    // No outline stroke on the bands — the texture delineates each ferieår, and
    // a coloured outline would clash where two bands meet (the tiny 25/26 band
    // otherwise read as "outlined by red" against the neighbouring 26/27 orange).
    if (anyPos) parts.push(`<path class="bal-band" d="${areaPath(posTop, posBot)}" fill="url(#pat-${y1})"/>`);
    if (anyNeg) parts.push(`<path class="bal-band" d="${areaPath(negTop, negBot)}" fill="url(#pat-${y1})"/>`);
  });

  // zero baseline + earned/available reference line ("loft")
  parts.push(`<line class="zero-line" x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}"/>`);
  const availPts = series.map(p => `${X(p.i).toFixed(1)},${Y(p.available).toFixed(1)}`).join(' ');
  parts.push(`<polyline class="earned-line" points="${availPts}"/>`);

  // y axis
  parts.push(`<line class="axis-line" x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}"/>`);
  parts.push(`<text class="axis-text" x="${padL - 6}" y="${padT - 3}" text-anchor="end">dage</text>`);

  // hover crosshair (moved by the pointer handlers; hidden until hovered)
  parts.push(`<g class="crosshair" style="opacity:0">`
    + `<line class="crosshair-line" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}"/>`
    + `<circle class="crosshair-dot" r="3.6" cx="0" cy="0"/></g>`);

  el.chart.querySelector('.chart-tip')?.setAttribute('style', 'display:none');
  const svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img">${parts.join('')}</svg>`;
  // Preserve the tooltip node (kept as a sibling of the <svg>) across re-renders.
  const tip = el.chart.querySelector('.chart-tip');
  el.chart.innerHTML = svg;
  if (tip) el.chart.appendChild(tip);

  const svgEl = el.chart.querySelector('svg');
  chartCtx = {
    series, tracked, X, Y, n,
    geom: { padL, plotW, padT, plotH },
    svg: svgEl,
    cross: svgEl.querySelector('.crosshair'),
    crossLine: svgEl.querySelector('.crosshair-line'),
    crossDot: svgEl.querySelector('.crosshair-dot'),
  };

  renderChartLegend();
}

/* ---------------------- chart legend + hover tooltip ------------------- */

function renderChartLegend() {
  if (!el.chartLegend) return;
  const items = trackedYears().map((y1, idx) =>
    `<span>${textureSwatch(y1, idx)} Feriesaldo ${aarLabel(y1)}</span>`);
  items.push(`<span>${lineSwatch('--earned')} Samlet optjent (loft)</span>`);
  el.chartLegend.innerHTML = items.join('');
}

function chartDateLabel(dt) {
  const s = dt.toLocaleDateString('da-DK', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function onChartMove(e) {
  if (!chartCtx || !chartCtx.svg) return;
  const ctm = chartCtx.svg.getScreenCTM();
  if (!ctm) return;
  const pt = chartCtx.svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  const loc = pt.matrixTransform(ctm.inverse());
  const { padL, plotW } = chartCtx.geom;
  const frac = Math.max(0, Math.min(1, (loc.x - padL) / plotW));
  const i = Math.round(frac * chartCtx.n);
  const p = chartCtx.series[i];
  if (!p) return;

  const x = chartCtx.X(i);
  chartCtx.cross.setAttribute('style', 'opacity:1');
  chartCtx.crossLine.setAttribute('x1', x.toFixed(1));
  chartCtx.crossLine.setAttribute('x2', x.toFixed(1));
  chartCtx.crossDot.setAttribute('cx', x.toFixed(1));
  chartCtx.crossDot.setAttribute('cy', chartCtx.Y(p.balance).toFixed(1));

  const rows = chartCtx.tracked.map(y1 => {
    const v = p.per.get(y1) || 0;
    const w = holdWindow(y1);
    const inWin = p.dt >= w.start && p.dt <= w.end;
    if (!inWin && Math.abs(v) < 1e-9) return '';
    const neg = v < -1e-9;
    return `<div class="tt-row"><span class="tt-key"><i class="tt-dot" style="background:${aarColor(y1)}"></i>Ferieår ${aarLabel(y1)}</span>`
      + `<b class="${neg ? 'bad' : ''}">${fmtDays(v)}</b></div>`;
  }).join('');

  const neg = p.balance < -1e-9;
  const tip = getChartTip();
  tip.innerHTML =
    `<div class="tt-date">${chartDateLabel(p.dt)}</div>`
    + `<div class="tt-row tt-total"><span class="tt-key">Feriesaldo</span><b class="${neg ? 'bad' : 'good'}">${fmtDays(p.balance)} dg.</b></div>`
    + rows
    + `<div class="tt-row tt-muted"><span class="tt-key">Samlet optjent</span><b>${fmtDays(p.available)}</b></div>`
    + (neg ? `<div class="tt-note bad">⚠️ Forskudsferie – kræver aftale med arbejdsgiver</div>` : '');
  tip.style.display = 'block';

  const wrapRect = el.chart.getBoundingClientRect();
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = e.clientX - wrapRect.left + 14;
  let top = e.clientY - wrapRect.top - th - 12;
  if (left + tw > el.chart.clientWidth) left = e.clientX - wrapRect.left - tw - 14;
  if (top < 0) top = e.clientY - wrapRect.top + 16;
  tip.style.left = `${Math.max(0, left)}px`;
  tip.style.top = `${top}px`;
}

function onChartLeave() {
  if (chartCtx && chartCtx.cross) chartCtx.cross.setAttribute('style', 'opacity:0');
  const tip = el.chart.querySelector('.chart-tip');
  if (tip) tip.style.display = 'none';
}

function getChartTip() {
  let tip = el.chart.querySelector('.chart-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'chart-tip';
    el.chart.appendChild(tip);
  }
  return tip;
}

/* ------------------------------ calendar ------------------------------- */

function renderCustomDays() {
  el.customDaysList.innerHTML = CUSTOM_DAYS.map(c => {
    const on = state.customDays.has(c.id) ? ' checked' : '';
    const date = `${c.day}. ${MONTHS_DA[c.month]}`;
    return `<label class="check">
      <input type="checkbox" id="cd-${c.id}" name="cd-${c.id}" data-cid="${c.id}"${on}>
      <span>${c.name} <span class="date">(${date}, ${c.note})</span></span>
    </label>`;
  }).join('');
}

// Drop any planned days that are no longer workdays (e.g. a newly enabled day off).
function pruneSelection() {
  for (const key of [...state.selected]) {
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(y, m, d);
    if (isWeekend(dt) || holidayInfo(dt)) state.selected.delete(key);
  }
}

function renderCalLegend() {
  el.calLegend.innerHTML = trackedYears().map(y1 =>
    `<span class="cal-legend-item"><i class="aar-dot" style="background:${aarColor(y1)}"></i>Ferieår ${aarLabel(y1)}</span>`
  ).join('');
}

// Sticky quick-nav so the (up to ~28-month) calendar isn't one long blind
// scroll: a chip per calendar year jumps to that year's first visible month,
// plus an "I dag" chip when today falls inside the view.
function renderCalNav() {
  if (!el.calNav) return;
  const months = monthsInView();
  const firstMonthOfYear = new Map();     // calendar year -> {y, m} of its first visible month
  for (const { y, m } of months) if (!firstMonthOfYear.has(y)) firstMonthOfYear.set(y, { y, m });

  const now = new Date();
  const todayInView = months.some(({ y, m }) => y === now.getFullYear() && m === now.getMonth());

  let html = [...firstMonthOfYear.values()]
    .map(({ y, m }) => `<button type="button" data-target="m-${y}-${m}">${y}</button>`)
    .join('');
  if (todayInView) {
    html += `<button type="button" class="today-btn" data-target="m-${now.getFullYear()}-${now.getMonth()}">I dag</button>`;
  }
  el.calNav.innerHTML = html;
}

function renderCalendar() {
  const todayKey = keyFromDate(new Date());
  const frag = document.createDocumentFragment();

  const lastTracked = state.endYear;

  for (const { y, m } of monthsInView()) {
    const first = new Date(y, m, 1);
    const ey = earningYearOf(first);
    const inMain = m >= 4 && m <= 8;      // May..Sep
    const isTail = ey > lastTracked;      // beyond tracked span: holding-only tail
    const col = isTail ? null : aarColor(ey);

    const card = document.createElement('div');
    card.className = 'month' + (inMain && !isTail ? ' main-period' : '') + (isTail ? ' tail' : '');
    card.id = `m-${y}-${m}`;
    card.style.setProperty('--aar', col || 'var(--line)');

    const name = document.createElement('div');
    name.className = 'month-name';
    name.textContent = `${MONTHS_DA[m][0].toUpperCase()}${MONTHS_DA[m].slice(1)} ${y}`;
    card.appendChild(name);

    const sub = document.createElement('div');
    sub.className = 'month-sub';
    sub.innerHTML = isTail
      ? `<span class="aar-dot" style="background:var(--ink-soft)"></span>Kun afholdelse af tidl. ferieår`
      : `<span class="aar-dot" style="background:${col}"></span>Optjenes i ${aarLabel(ey)}${inMain ? ' · hovedferie' : ''}`;
    card.appendChild(sub);

    const dow = document.createElement('div');
    dow.className = 'dow';
    dow.innerHTML = DOW_DA.map(d => `<span>${d}</span>`).join('');
    card.appendChild(dow);

    const days = document.createElement('div');
    days.className = 'days';

    for (let i = 0, lead = isoDow(first); i < lead; i++) {
      const e = document.createElement('div');
      e.className = 'day empty';
      days.appendChild(e);
    }

    const last = lastDayOfMonth(y, m);
    const empStart = startDate();
    for (let d = 1; d <= last; d++) {
      const dt = new Date(y, m, d);
      const key = dayKey(y, m, d);
      const cell = document.createElement('div');
      cell.textContent = d;
      cell.dataset.key = key;

      const pub = holidayInfo(dt);
      if (empStart && dt < empStart) {
        // Before the start date: locked, doesn't accrue or plan.
        cell.className = 'day locked';
        cell.title = 'Før startdatoen';
      } else if (pub) {
        cell.className = 'day pubhol' + (pub.custom ? ' custom' : '');
        cell.title = pub.custom ? `${pub.name} (fridag i praksis, ikke lovbestemt)` : pub.name;
      } else if (isWeekend(dt)) {
        cell.className = 'day weekend';
      } else {
        cell.className = 'day workday';
        cell.tabIndex = 0;
        cell.setAttribute('role', 'button');
        cell.setAttribute('aria-pressed', state.selected.has(key) ? 'true' : 'false');
        cell.setAttribute('aria-label', `${d}. ${MONTHS_DA[m]} ${y}, hverdag — vælg som feriedag`);
        if (state.selected.has(key)) cell.classList.add('selected');
      }
      if (key === todayKey) cell.classList.add('today');
      days.appendChild(cell);
    }

    card.appendChild(days);
    frag.appendChild(card);
  }

  el.calendar.innerHTML = '';
  el.calendar.appendChild(frag);
}

/* ---------------------------- interaction ------------------------------ */

let painting = false, paintMode = null, pointerType = null;
let downKey = null, downX = 0, downY = 0, moved = false;

function toggleKey(key, mode) {
  const has = state.selected.has(key);
  if (mode === 'add' && !has) state.selected.add(key);
  else if (mode === 'remove' && has) state.selected.delete(key);
  else if (mode == null) { has ? state.selected.delete(key) : state.selected.add(key); }
  else return false;
  updateCell(key);
  return true;
}
function updateCell(key) {
  const cell = el.calendar.querySelector(`[data-key="${CSS.escape(key)}"]`);
  if (!cell) return;
  const on = state.selected.has(key);
  cell.classList.toggle('selected', on);
  cell.setAttribute('aria-pressed', on ? 'true' : 'false');
}
function refreshDerived() {
  renderStats();
  renderBreakdown();
  renderWarnings();
  renderChart();
  save();
}

function onPointerDown(e) {
  const cell = e.target.closest('.day.workday');
  if (!cell) return;
  pointerType = e.pointerType;
  downKey = cell.dataset.key; downX = e.clientX; downY = e.clientY; moved = false;
  if (pointerType === 'mouse') {
    painting = true;
    paintMode = state.selected.has(downKey) ? 'remove' : 'add';
    el.calendar.classList.add('painting');
    toggleKey(downKey, paintMode);
    refreshDerived();
    e.preventDefault();
  }
}
function onPointerOver(e) {
  if (!painting || pointerType !== 'mouse') return;
  const cell = e.target.closest('.day.workday');
  if (!cell) return;
  if (toggleKey(cell.dataset.key, paintMode)) refreshDerived();
}
function onPointerMove(e) {
  if (downKey && pointerType !== 'mouse') {
    if (Math.abs(e.clientX - downX) > 8 || Math.abs(e.clientY - downY) > 8) moved = true;
  }
}
function onPointerUp() {
  if (downKey && pointerType !== 'mouse' && !moved) { toggleKey(downKey, null); refreshDerived(); }
  painting = false; paintMode = null; downKey = null;
  el.calendar.classList.remove('painting');
}
const ARROW_STEP = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

// Focusable (workday) cell for a given date, or null if it's not in the grid.
function workdayCellForDate(dt) {
  const cell = el.calendar.querySelector(`[data-key="${CSS.escape(keyFromDate(dt))}"]`);
  return (cell && cell.classList.contains('workday')) ? cell : null;
}

// From a starting date, jump by `step` days then keep stepping in that
// direction until we land on a focusable workday (skipping weekends/holidays),
// bounded to the visible range so we never loop forever.
function moveFocusByDays(fromDt, step) {
  const dir = step > 0 ? 1 : -1;
  const min = viewStart(), max = viewEnd();
  let dt = addDays(fromDt, step);
  for (let guard = 0; guard < 40; guard++) {
    if (dt < min || dt > max) return;
    const cell = workdayCellForDate(dt);
    if (cell) { cell.focus(); return; }
    dt = addDays(dt, dir);
  }
}

function onKeyDown(e) {
  const cell = e.target.closest('.day.workday');
  if (!cell) return;
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault(); toggleKey(cell.dataset.key, null); refreshDerived();
    return;
  }
  if (e.key in ARROW_STEP) {
    e.preventDefault();
    const [y, m, d] = cell.dataset.key.split('-').map(Number);
    moveFocusByDays(new Date(y, m, d), ARROW_STEP[e.key]);
    return;
  }
  if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    const days = cell.closest('.month').querySelectorAll('.day.workday');
    if (days.length) days[e.key === 'Home' ? 0 : days.length - 1].focus();
  }
}

/* ------------------------------ theme ---------------------------------- */

function initTheme() {
  const saved = localStorage.getItem('ferie.theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  el.themeToggle.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const isDark = cur === 'dark' || (!cur && matchMedia('(prefers-color-scheme: dark)').matches);
    const next = isDark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('ferie.theme', next);
  });
}

/* ------------------------------- init ---------------------------------- */

function renderAll() {
  normalizeStart();
  renderYearOptions();
  renderStartConfig();
  renderCalLegend();
  renderCalNav();
  renderCustomDays();
  el.monthlySalary.value = state.monthlySalary;
  el.payScheme.value = state.payScheme;
  el.forskudMode.value = state.forskudMode;
  renderCalendar();
  renderStats();
  renderBreakdown();
  renderWarnings();
  renderChart();
}

function init() {
  if (!load()) {
    state.startYear = currentFerieaar();
    state.endYear = state.startYear + 1;   // two ferieår by default
    state.customDays = new Set(CUSTOM_DEFAULT);
  }
  if (!state.customDays) state.customDays = new Set(CUSTOM_DEFAULT);
  if (!state.startBalances || typeof state.startBalances !== 'object') state.startBalances = {};
  // Range/start-date coherence is enforced by normalizeStart() inside renderAll.

  initTheme();
  renderAll();

  el.startYear.addEventListener('change', () => {
    state.startYear = parseInt(el.startYear.value, 10);
    if (state.endYear < state.startYear) state.endYear = state.startYear;
    renderAll(); save();
  });
  el.endYear.addEventListener('change', () => {
    state.endYear = parseInt(el.endYear.value, 10);
    renderAll(); save();
  });
  el.employmentStart.addEventListener('change', () => {
    state.employmentStart = el.employmentStart.value;
    renderAll(); save();
  });
  const onStartMode = (e) => {
    state.startMode = e.target.value === 'existing' ? 'existing' : 'new';
    renderAll(); save();
  };
  el.startModeNew.addEventListener('change', onStartMode);
  el.startModeExisting.addEventListener('change', onStartMode);
  el.startBalanceBox.addEventListener('input', (e) => {
    const y1 = parseInt(e.target.dataset.y1, 10);
    if (Number.isNaN(y1)) return;
    let v = parseFloat(el.startBalanceBox.querySelector(`[data-y1="${y1}"]`).value);
    if (!(v > 0)) delete state.startBalances[y1];
    else state.startBalances[y1] = Math.min(v, DAYS_PER_YEAR);
    // Re-run derived views (chart/stats/breakdown) but not the whole config UI,
    // so the number field the user is typing in keeps focus.
    refreshDerived();
  });
  el.monthlySalary.addEventListener('input', () => {
    state.monthlySalary = el.monthlySalary.value;
    renderStats(); save();
  });
  el.payScheme.addEventListener('change', () => {
    state.payScheme = el.payScheme.value;
    renderStats(); save();
  });
  el.forskudMode.addEventListener('change', () => {
    state.forskudMode = el.forskudMode.value === 'paycheck' ? 'paycheck' : 'forskud';
    refreshDerived();
  });
  el.customDaysList.addEventListener('change', (e) => {
    const cid = e.target.dataset.cid;
    if (!cid) return;
    if (e.target.checked) state.customDays.add(cid);
    else state.customDays.delete(cid);
    pruneSelection();
    renderCalendar(); refreshDerived();
  });
  el.clearPlan.addEventListener('click', () => {
    if (state.selected.size === 0) return;
    if (confirm('Ryd alle planlagte feriedage?')) {
      state.selected.clear();
      renderCalendar(); refreshDerived();
    }
  });

  if (el.goToCalendar) {
    el.goToCalendar.addEventListener('click', () => {
      el.calendar.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  if (el.calNav) {
    el.calNav.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-target]');
      if (!btn) return;
      document.getElementById(btn.dataset.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  el.calendar.addEventListener('pointerdown', onPointerDown);
  el.calendar.addEventListener('pointerover', onPointerOver);
  el.calendar.addEventListener('keydown', onKeyDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);

  el.chart.addEventListener('pointermove', onChartMove);
  el.chart.addEventListener('pointerleave', onChartLeave);
}

document.addEventListener('DOMContentLoaded', init);

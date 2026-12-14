/**
 * dashboard.js — everything that writes to the page (except charts and map).
 *
 * These functions receive data that app.js already fetched and simply
 * display it. They never call the API themselves. That separation means:
 * if a number looks wrong, check api.js; if it LOOKS wrong, check here.
 */
import {
  US_AQI_LEVELS, POLLUTANTS,
  getUsAqiLevel, getEuAqiLevel,
  isValidNumber, formatNumber, formatCoordinates, distanceKm, minMax,
  formatCityDateTime, formatCityTime, formatClock, formatCountdown,
  findNowIndex, escapeHTML,
} from './utils.js';

const NEUTRAL_COLOR = '#5f7190';
const SECTIONS = ['overview', 'analytics', 'map', 'compare', 'about'];

/* ------------------------------------------------------------------
 * Small DOM helpers
 * ------------------------------------------------------------------ */

const byId = (id) => document.getElementById(id);

function setText(id, text) {
  const element = byId(id);
  if (element) element.textContent = text;
}

/** Colours a category "pill" using the AQI level colour. */
function setPill(element, level, fallbackText = 'No data') {
  if (!element) return;
  element.textContent = level ? level.label : fallbackText;
  element.style.setProperty('--pill-color', level ? level.color : NEUTRAL_COLOR);
}

function createPill(level, small = true) {
  const pill = document.createElement('span');
  pill.className = small ? 'pill pill-sm' : 'pill';
  setPill(pill, level, '—');
  if (level?.short) pill.textContent = level.short;
  return pill;
}

/* ------------------------------------------------------------------
 * 1. Navigation (sidebar + mobile drawer + section transitions)
 * ------------------------------------------------------------------ */

/**
 * Shows one section at a time based on the URL hash (#overview, #map, …).
 * Using the hash means the browser Back button works and links can be shared.
 */
export function initNavigation(onSectionChange) {
  const links = document.querySelectorAll('.nav-link');
  const menuButton = byId('menu-btn');
  const overlay = byId('sidebar-overlay');

  const setDrawer = (isOpen) => {
    document.body.classList.toggle('nav-open', isOpen);
    overlay.hidden = !isOpen;
    menuButton.setAttribute('aria-expanded', String(isOpen));
  };

  const showSection = (requestedId) => {
    const sectionId = SECTIONS.includes(requestedId) ? requestedId : 'overview';
    document.querySelectorAll('.view').forEach((view) => {
      const isActive = view.id === sectionId;
      view.hidden = !isActive;
      view.classList.toggle('is-active', isActive);
    });
    links.forEach((link) => {
      const isActive = link.dataset.section === sectionId;
      link.classList.toggle('is-active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    setDrawer(false);
    window.scrollTo({ top: 0 });
    onSectionChange?.(sectionId);
  };

  menuButton.addEventListener('click', () => setDrawer(!document.body.classList.contains('nav-open')));
  overlay.addEventListener('click', () => setDrawer(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setDrawer(false);
  });
  window.addEventListener('hashchange', () => showSection(location.hash.slice(1)));

  showSection(location.hash.slice(1));
}

/* ------------------------------------------------------------------
 * 2. Global status: loading bar, API dots, toasts, refresh info
 * ------------------------------------------------------------------ */

/** Full loading state: skeleton placeholders + top progress bar (first load of a city). */
export function setLoading(isLoading) {
  document.body.classList.toggle('is-loading', isLoading);
}

/** Light loading state: only the top progress bar (background refreshes). */
export function setFetching(isFetching) {
  document.body.classList.toggle('is-fetching', isFetching);
}

export function setApiStatus(apiName, state) {
  const item = document.querySelector(`#api-status [data-api="${apiName}"]`);
  if (item) item.dataset.state = state;
}

export function setButtonBusy(button, isBusy) {
  if (!button) return;
  button.classList.toggle('is-busy', isBusy);
  button.disabled = isBusy;
}

/** Small notification in the bottom-right corner. type: info | success | warning | error */
export function showToast(message, type = 'info', durationMs = 5000) {
  const container = byId('toasts');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.textContent = message;
  container.appendChild(toast);
  // Keep at most 4 toasts on screen
  while (container.children.length > 4) container.firstElementChild.remove();
  setTimeout(() => {
    toast.classList.add('is-leaving');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
    setTimeout(() => toast.remove(), 600);   // fallback if animations are disabled
  }, durationMs);
}

export function renderLastFetched(date, isStale = false) {
  const element = byId('last-fetched');
  element.textContent = date ? formatClock(date) : '—';
  element.classList.toggle('is-stale', isStale);
  element.title = isStale ? 'The last refresh failed; showing older data.' : '';
}

export function renderCountdown(msRemaining, isEnabled) {
  setText('refresh-countdown', isEnabled && msRemaining !== null ? formatCountdown(msRemaining) : 'off');
}

export function showOverviewError(message) {
  setText('overview-error-text', message);
  byId('overview-error').hidden = false;
}

export function hideOverviewError() {
  byId('overview-error').hidden = true;
}

/* ------------------------------------------------------------------
 * 3. Overview section
 * ------------------------------------------------------------------ */

/** City name in every section header. */
export function renderCityHeader(city, air) {
  setText('city-name', city.name);
  document.querySelectorAll('.js-city-name').forEach((element) => { element.textContent = city.name; });
  const region = [city.admin1, city.country].filter(Boolean).join(', ');
  const timezone = air?.timezone ?? city.timezone;
  const tzText = timezone ? ` · ${timezone}${air?.timezone_abbreviation ? ` (${air.timezone_abbreviation})` : ''}` : '';
  setText('city-meta', `${region} · ${formatCoordinates(city.latitude, city.longitude)}${tzText}`);
  document.title = `${city.name} · AirWatch`;
}

/** Draws the semicircle gauge. 0 → empty, 300+ → full. */
function renderGauge(aqi, color) {
  const arc = byId('gauge-arc');
  const length = typeof arc.getTotalLength === 'function' ? arc.getTotalLength() : 282.7;
  const fraction = isValidNumber(aqi) ? Math.min(Math.max(aqi, 0), 300) / 300 : 0;
  arc.style.strokeDasharray = `${(length * fraction).toFixed(1)} ${length.toFixed(1)}`;
  document.documentElement.style.setProperty('--aqi-color', color);
}

/** Main pollutant = the one with the highest individual US AQI. */
function findMainPollutant(current) {
  if (!current) return null;
  let best = null;
  for (const pollutant of POLLUTANTS) {
    const value = current[pollutant.aqiKey];
    if (isValidNumber(value) && (!best || value > best.value)) best = { pollutant, value };
  }
  return best;
}

/** Text + CSS class describing a value relative to its WHO guideline. */
function describeWhoRatio(value, guideline) {
  if (!isValidNumber(value)) return { text: 'No value from API', className: '' };
  const ratio = value / guideline;
  if (ratio <= 1) return { text: `Within WHO guideline (${formatNumber(ratio * 100, 0)}%)`, className: 'is-good' };
  return {
    text: `${formatNumber(ratio, 1)}× WHO guideline (${formatNumber(guideline, 0)} µg/m³)`,
    className: ratio > 2 ? 'is-bad' : 'is-warn',
  };
}

export function renderOverview(city, { air, fetchedAt }) {
  renderCityHeader(city, air);

  /* --- AQI hero card --- */
  const airNow = air?.current ?? null;
  const airUnits = air?.current_units ?? {};
  const aqi = airNow?.us_aqi;
  const level = getUsAqiLevel(aqi);

  setText('aqi-value', isValidNumber(aqi) ? String(Math.round(aqi)) : '—');
  renderGauge(aqi, level?.color ?? NEUTRAL_COLOR);
  setPill(byId('aqi-category'), level, air ? 'No AQI value' : 'Unavailable');
  setText('aqi-advice', level?.advice
    ?? (air ? 'The API returned no AQI value for this hour.' : 'Air-quality data could not be loaded for this location.'));

  const euAqi = airNow?.european_aqi;
  const euLevel = getEuAqiLevel(euAqi);
  setText('eaqi-value', euLevel ? `${Math.round(euAqi)} · ${euLevel.label}` : '—');

  const main = findMainPollutant(airNow);
  setText('dominant-pollutant', main ? `${main.pollutant.label} (AQI ${Math.round(main.value)})` : '—');

  // Range of forecast AQI over the next 24 hours, taken from the hourly series
  const hourlyAqi = air?.hourly?.us_aqi ?? [];
  const nowIndex = findNowIndex(air?.hourly?.time, airNow?.time, air?.utc_offset_seconds);
  const outlook = nowIndex >= 0 ? minMax(hourlyAqi.slice(nowIndex + 1, nowIndex + 25)) : null;
  setText('aqi-outlook', outlook ? `${Math.round(outlook[0])} – ${Math.round(outlook[1])}` : '—');

  setText('aqi-updated', airNow
    ? `Last data update: model hour ${formatCityDateTime(airNow.time, air.timezone_abbreviation)} (local time in ${city.name}) · fetched ${formatClock(fetchedAt)} your time`
    : 'No air-quality data for this location.');

  renderPollutantCards(airNow, airUnits);
}

/**
 * Fills the six pollutant cards. Each card names its pollutant in a
 * data-pollutant attribute (e.g. data-pollutant="pm2_5"), so one loop
 * handles all of them.
 */
function renderPollutantCards(current, units) {
  document.querySelectorAll('.metric[data-pollutant]').forEach((card) => {
    const pollutant = POLLUTANTS.find((p) => p.key === card.dataset.pollutant);
    if (!pollutant) return;
    const value = current?.[pollutant.key];

    card.querySelector('.js-value').textContent = formatNumber(value);
    card.querySelector('.js-unit').textContent = units[pollutant.key] ?? 'µg/m³';

    const who = current ? describeWhoRatio(value, pollutant.who) : { text: 'Data unavailable', className: '' };
    const sub = card.querySelector('.js-sub');
    sub.textContent = who.text;
    sub.className = `metric-sub js-sub ${who.className}`.trim();

    // Bar: centre line = guideline, so half width = 100 %, full width = 200 % or more
    const bar = card.querySelector('.pollutant-bar span');
    const ratio = isValidNumber(value) ? value / pollutant.who : 0;
    bar.style.width = `${(Math.min(ratio / 2, 1) * 100).toFixed(1)}%`;
    bar.style.background = ratio <= 1 ? '#22c55e' : ratio <= 2 ? '#eab308' : '#ef4444';
  });
}

/* ------------------------------------------------------------------
 * 4. Map side panel
 * ------------------------------------------------------------------ */

export function renderLocationPanel(city, { air }) {
  const level = getUsAqiLevel(air?.current?.us_aqi);
  const rows = [
    ['City', escapeHTML(city.name)],
    ['Region', escapeHTML(city.admin1 || '—')],
    ['Country', `${escapeHTML(city.country || '—')}${city.countryCode ? ` <span class="country-code">${escapeHTML(city.countryCode)}</span>` : ''}`],
    ['Coordinates', `<span class="mono">${formatCoordinates(city.latitude, city.longitude)}</span>`],
    ['Elevation', isValidNumber(city.elevation ?? air?.elevation) ? `${formatNumber(city.elevation ?? air?.elevation, 0)} m` : '—'],
    ['Population', isValidNumber(city.population) ? formatNumber(city.population, 0) : '—'],
    ['Time zone', escapeHTML([air?.timezone ?? city.timezone, air?.timezone_abbreviation].filter(Boolean).join(' · ') || '—')],
    ['US AQI', level ? `${Math.round(air.current.us_aqi)} <span class="pill pill-sm" style="--pill-color:${level.color}">${level.short ?? level.label}</span>` : '—'],
    ['PM2.5', isValidNumber(air?.current?.pm2_5) ? `${formatNumber(air.current.pm2_5)} ${escapeHTML(air.current_units?.pm2_5 ?? 'µg/m³')}` : '—'],
  ];

  // The API answers with the coordinates of the model grid point it actually used
  if (air && isValidNumber(air.latitude) && isValidNumber(air.longitude)) {
    const km = distanceKm(city.latitude, city.longitude, air.latitude, air.longitude);
    rows.push(['Model grid point', `<span class="mono">${formatCoordinates(air.latitude, air.longitude)}</span><br><small class="popup-muted">${formatNumber(km, 1)} km from city centre</small>`]);
  }

  byId('location-details').innerHTML = rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
}

/* ------------------------------------------------------------------
 * 5. City comparison
 * ------------------------------------------------------------------ */

/** Fills the category <select> from the AQI table (so the labels never drift). */
export function populateCategoryFilter() {
  const select = byId('compare-category');
  US_AQI_LEVELS.forEach((level, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = level.label;
    select.appendChild(option);
  });
}

/**
 * @param {Array} visibleRows  rows after filter + sort
 * @param {Object} info { totalCount, selectedCityId }
 */
export function renderComparisonTable(visibleRows, { totalCount, selectedCityId }) {
  const body = byId('compare-body');
  const empty = byId('compare-empty');
  body.replaceChildren();

  if (visibleRows.length === 0) {
    empty.hidden = false;
    if (totalCount === 0) {
      setText('compare-empty-title', 'No cities in your comparison');
      setText('compare-empty-text', 'Add a city with the box above, or press Reset to restore the six sample cities.');
    } else {
      setText('compare-empty-title', 'No cities match your filter');
      setText('compare-empty-text', 'Clear the filter text or choose "All categories" to see every city again.');
    }
    return;
  }
  empty.hidden = true;

  visibleRows.forEach((row, index) => {
    const tr = document.createElement('tr');
    if (row.id === selectedCityId) tr.classList.add('is-selected');

    const cell = (content, className = '') => {
      const td = document.createElement('td');
      if (className) td.className = className;
      if (content instanceof Node) td.appendChild(content);
      else td.textContent = content;
      tr.appendChild(td);
      return td;
    };

    cell(String(index + 1), 'rank');

    const cityCell = document.createElement('div');
    cityCell.innerHTML = `<div class="city-cell-name"></div><div class="city-cell-country"></div>`;
    cityCell.firstElementChild.textContent = row.name;
    cityCell.lastElementChild.textContent = [row.admin1, row.country].filter(Boolean).join(', ');
    cityCell.title = 'Open this city in the dashboard';
    cityCell.style.cursor = 'pointer';
    cityCell.dataset.action = 'view';
    cityCell.dataset.id = row.id;
    cell(cityCell);

    if (row.error) {
      const td = cell(`Could not load: ${row.error}`, 'cell-error');
      td.colSpan = 7;
    } else {
      cell(isValidNumber(row.aqi) ? String(Math.round(row.aqi)) : '—', 'num');
      cell(createPill(row.level));
      cell(formatNumber(row.pm2_5), 'num');
      cell(formatNumber(row.pm10), 'num');
      cell(formatNumber(row.nitrogen_dioxide), 'num');
      cell(formatNumber(row.ozone), 'num');
      cell(row.time ? `${formatCityTime(row.time)} ${row.timezoneAbbreviation ?? ''}`.trim() : '—');
    }

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'icon-btn icon-btn-sm';
    removeButton.dataset.action = 'remove';
    removeButton.dataset.id = row.id;
    removeButton.setAttribute('aria-label', `Remove ${row.name} from comparison`);
    removeButton.title = 'Remove';
    removeButton.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    cell(removeButton);

    body.appendChild(tr);
  });
}

/** Shown in place of the table while the first comparison request runs. */
export function renderComparisonLoading(cityCount) {
  byId('compare-body').replaceChildren();
  byId('compare-empty').hidden = false;
  setText('compare-empty-title', 'Loading comparison data…');
  setText('compare-empty-text', `Requesting current air quality for ${cityCount} cities from the Air Quality API.`);
}

/** Three summary cards above the table: cleanest, most polluted, average. */
export function renderComparisonSummary(rows) {
  const container = byId('compare-summary');
  const valid = rows.filter((row) => isValidNumber(row.aqi));
  if (valid.length === 0) {
    container.replaceChildren();
    return;
  }
  const cleanest = valid.reduce((a, b) => (b.aqi < a.aqi ? b : a));
  const worst = valid.reduce((a, b) => (b.aqi > a.aqi ? b : a));
  const average = valid.reduce((sum, row) => sum + row.aqi, 0) / valid.length;
  const averageLevel = getUsAqiLevel(average);

  const card = (label, value, detail, color) => `
    <article class="card summary-card">
      <span class="summary-label">${label}</span>
      <span class="summary-value" style="color:${color}">${escapeHTML(value)}</span>
      <span class="summary-detail">${escapeHTML(detail)}</span>
    </article>`;

  container.innerHTML =
    card('Cleanest air', cleanest.name, `US AQI ${Math.round(cleanest.aqi)} · ${cleanest.level.label}`, cleanest.level.color)
    + card('Most polluted', worst.name, `US AQI ${Math.round(worst.aqi)} · ${worst.level.label}`, worst.level.color)
    + card('Average of cities', `US AQI ${Math.round(average)}`, `${valid.length} of ${rows.length} cities with data`, averageLevel.color);
}

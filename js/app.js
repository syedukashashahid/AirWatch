/**
 * app.js — the entry point and "conductor" of AirWatch.
 *
 * Responsibilities:
 *   1. Hold the application STATE (selected city, latest data, comparison list).
 *   2. Decide WHEN to fetch (start-up, city selected, refresh button, timer).
 *   3. Pass fetched data to the display modules (dashboard, charts, map).
 *
 * It never builds HTML or calls fetch() itself: api.js fetches, the other
 * modules display. This is called "separation of concerns".
 */
import * as api from './api.js';
import * as ui from './dashboard.js';
import * as charts from './charts.js';
import * as mapView from './map.js';
import { createCitySearch } from './search.js';
import {
  getUsAqiLevel, getUsAqiLevelIndex, isValidNumber,
  loadFromStorage, saveToStorage, toCSV, downloadTextFile, slugify,
} from './utils.js';

/* ------------------------------------------------------------------
 * Configuration
 * ------------------------------------------------------------------ */

/** 15 minutes: the CAMS model updates far less often, so faster refresh is wasteful. */
const AUTO_REFRESH_MS = 15 * 60 * 1000;

const STORAGE_KEYS = {
  city: 'airwatch.selectedCity',
  comparison: 'airwatch.comparisonCities',
  autoRefresh: 'airwatch.autoRefresh',
};

/** Default city on first visit. Its coordinates are looked up via the Geocoding API. */
const DEFAULT_CITY = { name: 'Lahore', countryCode: 'PK' };

/** Sample comparison cities (names only; coordinates and data come from the APIs). */
const SAMPLE_CITIES = [
  { name: 'Lahore', countryCode: 'PK' },
  { name: 'Karachi', countryCode: 'PK' },
  { name: 'Islamabad', countryCode: 'PK' },
  { name: 'New York', countryCode: 'US' },
  { name: 'London', countryCode: 'GB' },
  { name: 'Tokyo', countryCode: 'JP' },
];

/* ------------------------------------------------------------------
 * Application state — the single source of truth
 * ------------------------------------------------------------------ */

const state = {
  city: null,                 // selected city object (from the Geocoding API)
  cityData: null,             // { city, air, fetchedAt }
  cityController: null,       // AbortController for the request in flight
  isStale: false,             // true when the last refresh failed and old data is shown

  comparisonCities: [],       // cities chosen for comparison
  comparisonRows: [],         // processed API results, one per city
  comparisonController: null,
  comparisonLoading: false,

  autoRefresh: true,
  nextRefreshAt: null,        // timestamp (ms) of the next automatic refresh
  refreshTimerId: null,
  refreshPending: false,      // a refresh came due while the tab was hidden
};

const elements = {
  refreshButton: document.getElementById('refresh-btn'),
  autoRefreshToggle: document.getElementById('auto-refresh-toggle'),
  exportCityButton: document.getElementById('export-city-btn'),
  retryButton: document.getElementById('retry-btn'),
  compareBody: document.getElementById('compare-body'),
  compareFilter: document.getElementById('compare-filter'),
  compareCategory: document.getElementById('compare-category'),
  compareSort: document.getElementById('compare-sort'),
  compareRefreshButton: document.getElementById('compare-refresh-btn'),
  compareResetButton: document.getElementById('compare-reset-btn'),
  exportCompareButton: document.getElementById('export-compare-btn'),
  pollutantModeButtons: document.querySelectorAll('.segmented-btn[data-mode]'),
};

/* ------------------------------------------------------------------
 * Start-up
 * ------------------------------------------------------------------ */

async function init() {
  // Show API activity as coloured dots in the sidebar
  api.onApiStatus(ui.setApiStatus);

  ui.populateCategoryFilter();
  charts.initCharts();
  mapView.initMap('leaflet-map');
  ui.initNavigation(handleSectionChange);
  bindEvents();

  state.autoRefresh = loadFromStorage(STORAGE_KEYS.autoRefresh, true) !== false;
  elements.autoRefreshToggle.checked = state.autoRefresh;
  setInterval(updateCountdown, 1000);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Load the main city and the comparison list at the same time
  await Promise.all([loadInitialCity(), loadInitialComparison()]);
}

function isUsableCity(city) {
  return city && typeof city.name === 'string' && isValidNumber(city.latitude) && isValidNumber(city.longitude);
}

/** Restores the last viewed city, or looks up Lahore on the first visit. */
async function loadInitialCity() {
  const savedCity = loadFromStorage(STORAGE_KEYS.city);
  if (isUsableCity(savedCity)) {
    await selectCity(savedCity);
    return;
  }
  ui.setLoading(true);
  try {
    const city = await api.findCity(DEFAULT_CITY.name, DEFAULT_CITY.countryCode);
    await selectCity(city);
  } catch (error) {
    ui.setLoading(false);
    ui.showOverviewError(`Could not look up the default city (${DEFAULT_CITY.name}). ${error.message}`);
  }
}

/* ------------------------------------------------------------------
 * Selected city: fetch + render
 * ------------------------------------------------------------------ */

async function selectCity(city) {
  state.city = city;
  saveToStorage(STORAGE_KEYS.city, city);
  ui.renderCityHeader(city, null);
  await loadCityData({ background: false });
}

/**
 * Fetches air quality for state.city.
 * background=false → skeleton placeholders (new city)
 * background=true  → only the thin progress bar (refreshes)
 */
async function loadCityData({ background = false } = {}) {
  const city = state.city;
  if (!city) return;

  // Cancel an older request still in flight (e.g. the user picked two cities quickly)
  state.cityController?.abort();
  const controller = new AbortController();
  state.cityController = controller;

  if (background) ui.setFetching(true);
  else ui.setLoading(true);
  ui.setButtonBusy(elements.refreshButton, true);

  try {
    const data = await api.fetchCityData(city, { signal: controller.signal });
    state.cityData = { ...data, city };
    state.isStale = false;
    ui.hideOverviewError();
    renderSelectedCity();

    if (background) ui.showToast(`Data refreshed for ${city.name}.`, 'success', 2500);
  } catch (error) {
    if (api.isAbortError(error)) return;   // replaced by a newer request: not an error
    console.error('[AirWatch] Loading city data failed:', error);

    if (state.cityData?.city?.id === city.id) {
      // Keep showing the previous data for the SAME city, but mark it as stale
      state.isStale = true;
      ui.renderLastFetched(state.cityData.fetchedAt, true);
      ui.showToast(`Refresh failed — showing earlier data. ${error.message}`, 'error', 7000);
    } else {
      // New city and no data at all: show an error with a retry button
      state.cityData = { city, air: null, fetchedAt: new Date() };
      renderSelectedCity();
      ui.showOverviewError(error.message);
    }
  } finally {
    // Only the latest request may switch the loading indicators off
    if (state.cityController === controller) {
      ui.setLoading(false);
      ui.setFetching(false);
      ui.setButtonBusy(elements.refreshButton, false);
      scheduleAutoRefresh();
    }
  }
}

/** Sends the current data to every display module. */
function renderSelectedCity() {
  const { city } = state;
  const data = state.cityData;
  ui.renderOverview(city, data);
  ui.renderLocationPanel(city, data);
  charts.updateCityCharts(data);
  mapView.showSelectedCity(city, data.air);
  ui.renderLastFetched(data.fetchedAt, state.isStale);
  renderComparison();   // updates the "selected" highlight
}

/* ------------------------------------------------------------------
 * City comparison
 * ------------------------------------------------------------------ */

async function loadInitialComparison() {
  const saved = loadFromStorage(STORAGE_KEYS.comparison);
  if (Array.isArray(saved) && saved.every(isUsableCity)) {
    state.comparisonCities = saved;
    await refreshComparison();
  } else {
    await loadSampleCities();
  }
}

/** Looks up the six sample cities with the Geocoding API, then fetches their air quality. */
async function loadSampleCities() {
  state.comparisonLoading = true;
  ui.renderComparisonLoading(SAMPLE_CITIES.length);

  const results = await Promise.allSettled(SAMPLE_CITIES.map(({ name, countryCode }) => api.findCity(name, countryCode)));
  state.comparisonCities = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);

  const failed = SAMPLE_CITIES.filter((_, i) => results[i].status === 'rejected').map((c) => c.name);
  if (failed.length) ui.showToast(`Could not look up: ${failed.join(', ')}`, 'warning', 7000);

  saveToStorage(STORAGE_KEYS.comparison, state.comparisonCities);
  await refreshComparison();
}

/** Fetches current air quality for every comparison city (one batched request). */
async function refreshComparison() {
  if (state.comparisonCities.length === 0) {
    state.comparisonRows = [];
    state.comparisonLoading = false;
    renderComparison();
    return;
  }

  state.comparisonController?.abort();
  const controller = new AbortController();
  state.comparisonController = controller;
  state.comparisonLoading = true;
  if (state.comparisonRows.length === 0) ui.renderComparisonLoading(state.comparisonCities.length);
  ui.setButtonBusy(elements.compareRefreshButton, true);

  try {
    const results = await api.fetchComparisonData(state.comparisonCities, { signal: controller.signal });
    state.comparisonRows = results.map(toComparisonRow);
    const failures = state.comparisonRows.filter((row) => row.error).length;
    if (failures) ui.showToast(`${failures} comparison ${failures === 1 ? 'city' : 'cities'} could not be loaded.`, 'warning');
  } catch (error) {
    if (api.isAbortError(error)) return;
    console.error('[AirWatch] Comparison failed:', error);
    ui.showToast(`Comparison refresh failed: ${error.message}`, 'error', 7000);
  } finally {
    if (state.comparisonController === controller) {
      state.comparisonLoading = false;
      ui.setButtonBusy(elements.compareRefreshButton, false);
      renderComparison();
    }
  }
}

/** Flattens one API result into a table row. */
function toComparisonRow({ city, data, error }) {
  const current = data?.current ?? {};
  const aqi = isValidNumber(current.us_aqi) ? current.us_aqi : null;
  return {
    id: city.id,
    name: city.name,
    country: city.country,
    countryCode: city.countryCode,
    admin1: city.admin1,
    latitude: city.latitude,
    longitude: city.longitude,
    aqi,
    level: getUsAqiLevel(aqi),
    levelIndex: getUsAqiLevelIndex(aqi),
    european_aqi: current.european_aqi ?? null,
    pm2_5: current.pm2_5 ?? null,
    pm10: current.pm10 ?? null,
    nitrogen_dioxide: current.nitrogen_dioxide ?? null,
    ozone: current.ozone ?? null,
    sulphur_dioxide: current.sulphur_dioxide ?? null,
    carbon_monoxide: current.carbon_monoxide ?? null,
    time: current.time ?? null,
    timezoneAbbreviation: data?.timezone_abbreviation ?? '',
    error: error ? error.message : null,
  };
}

/** Sorts with missing values always last. direction: 1 = ascending, -1 = descending */
function compareByNumber(key, direction) {
  return (a, b) => {
    const aValid = isValidNumber(a[key]);
    const bValid = isValidNumber(b[key]);
    if (!aValid && !bValid) return a.name.localeCompare(b.name);
    if (!aValid) return 1;
    if (!bValid) return -1;
    return direction * (a[key] - b[key]);
  };
}

/** Applies the filter text, category filter and sort order. */
function getVisibleComparisonRows() {
  const text = elements.compareFilter.value.trim().toLowerCase();
  const category = elements.compareCategory.value;
  const sortKey = elements.compareSort.value;

  const filtered = state.comparisonRows.filter((row) => {
    const matchesText = !text || [row.name, row.country, row.admin1, row.countryCode]
      .some((field) => field?.toLowerCase().includes(text));
    const matchesCategory = category === 'all' || row.levelIndex === Number(category);
    return matchesText && matchesCategory;
  });

  const sorters = {
    'aqi-desc': compareByNumber('aqi', -1),
    'aqi-asc': compareByNumber('aqi', 1),
    'pm25-desc': compareByNumber('pm2_5', -1),
    'name-asc': (a, b) => a.name.localeCompare(b.name),
  };
  return filtered.sort(sorters[sortKey] ?? sorters['aqi-desc']);
}

function renderComparison() {
  if (state.comparisonLoading && state.comparisonRows.length === 0) return;
  const visibleRows = getVisibleComparisonRows();
  ui.renderComparisonTable(visibleRows, { totalCount: state.comparisonRows.length, selectedCityId: state.city?.id });
  ui.renderComparisonSummary(state.comparisonRows);
  charts.updateComparisonChart(visibleRows);
  mapView.showComparisonCities(state.comparisonRows, state.city?.id);
}

function addComparisonCity(city) {
  if (state.comparisonCities.some((c) => c.id === city.id)) {
    ui.showToast(`${city.name} is already in the comparison.`, 'info', 3000);
    return;
  }
  state.comparisonCities.push(city);
  saveToStorage(STORAGE_KEYS.comparison, state.comparisonCities);
  ui.showToast(`Added ${city.name} to the comparison.`, 'success', 2500);
  refreshComparison();
}

function removeComparisonCity(cityId) {
  const city = state.comparisonCities.find((c) => String(c.id) === String(cityId));
  state.comparisonCities = state.comparisonCities.filter((c) => String(c.id) !== String(cityId));
  state.comparisonRows = state.comparisonRows.filter((row) => String(row.id) !== String(cityId));
  saveToStorage(STORAGE_KEYS.comparison, state.comparisonCities);
  renderComparison();
  if (city) ui.showToast(`Removed ${city.name}.`, 'info', 2500);
}

/* ------------------------------------------------------------------
 * CSV export
 * ------------------------------------------------------------------ */

function exportCityCSV() {
  const data = state.cityData;
  const hourly = data?.air?.hourly;
  if (!hourly?.time?.length) {
    ui.showToast('There is no data to export yet.', 'warning');
    return;
  }
  const { city } = data;
  const units = data.air.hourly_units ?? {};
  const nowKey = (data.air.current?.time ?? '').slice(0, 13);
  const value = (key, index) => hourly[key]?.[index] ?? null;

  const rows = hourly.time.map((time, i) => ({
    time,
    period: nowKey && time.slice(0, 13) > nowKey ? 'forecast' : 'past/current',
    us_aqi: value('us_aqi', i),
    us_aqi_category: getUsAqiLevel(value('us_aqi', i))?.label ?? '',
    european_aqi: value('european_aqi', i),
    pm2_5: value('pm2_5', i),
    pm10: value('pm10', i),
    carbon_monoxide: value('carbon_monoxide', i),
    nitrogen_dioxide: value('nitrogen_dioxide', i),
    sulphur_dioxide: value('sulphur_dioxide', i),
    ozone: value('ozone', i),
  }));

  const unit = (key) => units[key] ?? 'µg/m³';
  const columns = [
    { key: 'time', header: `Local time (${data.air.timezone ?? ''})` },
    { key: 'period', header: 'Period' },
    { key: 'us_aqi', header: 'US AQI' },
    { key: 'us_aqi_category', header: 'US AQI category' },
    { key: 'european_aqi', header: 'European AQI' },
    { key: 'pm2_5', header: `PM2.5 (${unit('pm2_5')})` },
    { key: 'pm10', header: `PM10 (${unit('pm10')})` },
    { key: 'carbon_monoxide', header: `CO (${unit('carbon_monoxide')})` },
    { key: 'nitrogen_dioxide', header: `NO2 (${unit('nitrogen_dioxide')})` },
    { key: 'sulphur_dioxide', header: `SO2 (${unit('sulphur_dioxide')})` },
    { key: 'ozone', header: `O3 (${unit('ozone')})` },
  ];

  const date = new Date().toISOString().slice(0, 10);
  downloadTextFile(`airwatch-${slugify(city.name)}-hourly-${date}.csv`, toCSV(rows, columns));
  ui.showToast(`Exported ${rows.length} hourly rows for ${city.name}. Source: Open-Meteo (CAMS model estimates).`, 'success');
}

function exportComparisonCSV() {
  const rows = getVisibleComparisonRows();
  if (rows.length === 0) {
    ui.showToast('There are no comparison rows to export.', 'warning');
    return;
  }
  const columns = [
    { key: 'name', header: 'City' },
    { key: 'country', header: 'Country' },
    { key: 'latitude', header: 'Latitude' },
    { key: 'longitude', header: 'Longitude' },
    { key: 'time', header: 'Model time (city local)' },
    { key: 'timezoneAbbreviation', header: 'Time zone' },
    { key: 'aqi', header: 'US AQI' },
    { key: 'category', header: 'US AQI category' },
    { key: 'european_aqi', header: 'European AQI' },
    { key: 'pm2_5', header: 'PM2.5 (µg/m³)' },
    { key: 'pm10', header: 'PM10 (µg/m³)' },
    { key: 'nitrogen_dioxide', header: 'NO2 (µg/m³)' },
    { key: 'ozone', header: 'O3 (µg/m³)' },
    { key: 'sulphur_dioxide', header: 'SO2 (µg/m³)' },
    { key: 'carbon_monoxide', header: 'CO (µg/m³)' },
    { key: 'error', header: 'Error' },
  ];
  const exportRows = rows.map((row) => ({ ...row, category: row.level?.label ?? '' }));
  const date = new Date().toISOString().slice(0, 10);
  downloadTextFile(`airwatch-city-comparison-${date}.csv`, toCSV(exportRows, columns));
  ui.showToast(`Exported ${rows.length} cities.`, 'success');
}

/* ------------------------------------------------------------------
 * Automatic refresh
 * ------------------------------------------------------------------ */

function scheduleAutoRefresh() {
  clearTimeout(state.refreshTimerId);
  if (!state.autoRefresh) {
    state.nextRefreshAt = null;
    updateCountdown();
    return;
  }
  state.nextRefreshAt = Date.now() + AUTO_REFRESH_MS;
  state.refreshTimerId = setTimeout(runAutoRefresh, AUTO_REFRESH_MS);
}

function runAutoRefresh() {
  // Don't spend API calls while nobody is looking; refresh when the tab returns
  if (document.hidden) {
    state.refreshPending = true;
    state.nextRefreshAt = null;
    return;
  }
  refreshAll();
}

function handleVisibilityChange() {
  if (!document.hidden && state.refreshPending) {
    state.refreshPending = false;
    refreshAll();
  }
}

async function refreshAll() {
  if (!state.city) return;
  await Promise.all([loadCityData({ background: true }), refreshComparison()]);
}

function updateCountdown() {
  const remaining = state.nextRefreshAt ? state.nextRefreshAt - Date.now() : null;
  ui.renderCountdown(remaining, state.autoRefresh);
}

/* ------------------------------------------------------------------
 * Events
 * ------------------------------------------------------------------ */

function handleSectionChange(sectionId) {
  // Hidden elements have zero size, so the map and charts must re-measure when shown
  requestAnimationFrame(() => {
    if (sectionId === 'map') mapView.refreshMapSize();
    charts.resizeCharts();
  });
}

function bindEvents() {
  // Search boxes (main + comparison)
  createCitySearch({
    input: document.getElementById('city-search-input'),
    list: document.getElementById('city-search-list'),
    onSelect: (city) => {
      selectCity(city);
      if (location.hash === '#compare' || location.hash === '#about') location.hash = '#overview';
    },
  });
  createCitySearch({
    input: document.getElementById('compare-search-input'),
    list: document.getElementById('compare-search-list'),
    onSelect: addComparisonCity,
  });

  // Press "/" anywhere to jump to the search box
  document.addEventListener('keydown', (event) => {
    const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
    if (event.key === '/' && !typing) {
      event.preventDefault();
      document.getElementById('city-search-input').focus();
    }
  });

  elements.refreshButton.addEventListener('click', () => refreshAll());
  elements.retryButton.addEventListener('click', () => (state.city ? loadCityData() : loadInitialCity()));
  elements.exportCityButton.addEventListener('click', exportCityCSV);

  elements.autoRefreshToggle.addEventListener('change', () => {
    state.autoRefresh = elements.autoRefreshToggle.checked;
    saveToStorage(STORAGE_KEYS.autoRefresh, state.autoRefresh);
    scheduleAutoRefresh();
    ui.showToast(state.autoRefresh ? 'Automatic refresh on (every 15 minutes).' : 'Automatic refresh off.', 'info', 2500);
  });

  // Comparison controls
  elements.compareFilter.addEventListener('input', renderComparison);
  elements.compareCategory.addEventListener('change', renderComparison);
  elements.compareSort.addEventListener('change', renderComparison);
  elements.compareRefreshButton.addEventListener('click', refreshComparison);
  elements.exportCompareButton.addEventListener('click', exportComparisonCSV);
  elements.compareResetButton.addEventListener('click', () => {
    state.comparisonRows = [];
    elements.compareFilter.value = '';
    elements.compareCategory.value = 'all';
    loadSampleCities();
  });

  // Table buttons: one listener for the whole table ("event delegation")
  elements.compareBody.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (target.dataset.action === 'remove') {
      removeComparisonCity(target.dataset.id);
    } else if (target.dataset.action === 'view') {
      const city = state.comparisonCities.find((c) => String(c.id) === target.dataset.id);
      if (city) {
        selectCity(city);
        location.hash = '#overview';
      }
    }
  });

  // Pollutant chart mode toggle
  elements.pollutantModeButtons.forEach((button) => {
    button.addEventListener('click', () => {
      elements.pollutantModeButtons.forEach((b) => {
        const isActive = b === button;
        b.classList.toggle('is-active', isActive);
        b.setAttribute('aria-pressed', String(isActive));
      });
      charts.setPollutantMode(button.dataset.mode);
      document.getElementById('pollutant-chart-sub').textContent = button.dataset.mode === 'raw'
        ? 'Concentration in µg/m³ on a logarithmic scale (CO is much larger than the others)'
        : 'Percentage of WHO 2021 guideline level (indicative)';
    });
  });
}

// Module scripts run after the HTML is parsed, so the DOM is ready here
init().catch((error) => {
  console.error('[AirWatch] Start-up failed:', error);
  ui.showOverviewError(`AirWatch could not start: ${error.message}`);
});

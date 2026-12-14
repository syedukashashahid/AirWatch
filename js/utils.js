/**
 * utils.js — shared helper functions and reference tables.
 *
 * Nothing in this file talks to the network or changes the page.
 * Keeping these "pure" helpers separate makes them easy to test and reuse.
 */

/* ------------------------------------------------------------------
 * 1. AQI category tables
 * ------------------------------------------------------------------ */

/**
 * US EPA AQI categories. `max` is the upper bound of each band.
 * Advice text follows the US EPA AirNow category descriptions.
 * These are reference definitions (the scale itself), not measurements.
 */
export const US_AQI_LEVELS = [
  { max: 50, label: 'Good', color: '#22c55e',
    advice: 'Air quality is satisfactory, and air pollution poses little or no risk.' },
  { max: 100, label: 'Moderate', color: '#eab308',
    advice: 'Air quality is acceptable. However, there may be a risk for some people, particularly those who are unusually sensitive to air pollution.' },
  { max: 150, label: 'Unhealthy for Sensitive Groups', short: 'Sensitive groups', color: '#f97316',
    advice: 'Members of sensitive groups (children, older adults, people with heart or lung disease) may experience health effects. The general public is less likely to be affected.' },
  { max: 200, label: 'Unhealthy', color: '#ef4444',
    advice: 'Some members of the general public may experience health effects; members of sensitive groups may experience more serious health effects.' },
  { max: 300, label: 'Very Unhealthy', color: '#a855f7',
    advice: 'Health alert: the risk of health effects is increased for everyone.' },
  { max: Infinity, label: 'Hazardous', color: '#be123c',
    advice: 'Health warning of emergency conditions: everyone is more likely to be affected.' },
];

/** European AQI bands as documented by Open-Meteo (0–20 good … >100 extremely poor). */
export const EU_AQI_LEVELS = [
  { max: 20, label: 'Good' },
  { max: 40, label: 'Fair' },
  { max: 60, label: 'Moderate' },
  { max: 80, label: 'Poor' },
  { max: 100, label: 'Very poor' },
  { max: Infinity, label: 'Extremely poor' },
];

/** Returns the US AQI level object for a value, or null if the value is missing. */
export function getUsAqiLevel(aqi) {
  if (!isValidNumber(aqi)) return null;
  return US_AQI_LEVELS.find((level) => aqi <= level.max);
}

/** Returns the index (0–5) of the US AQI level, or -1 for missing values. */
export function getUsAqiLevelIndex(aqi) {
  if (!isValidNumber(aqi)) return -1;
  return US_AQI_LEVELS.findIndex((level) => aqi <= level.max);
}

export function getEuAqiLevel(aqi) {
  if (!isValidNumber(aqi)) return null;
  return EU_AQI_LEVELS.find((level) => aqi <= level.max);
}

/* ------------------------------------------------------------------
 * 2. Pollutant reference data
 * ------------------------------------------------------------------ */

/**
 * The six pollutants we display. `key` is the exact Open-Meteo variable name.
 * `aqiKey` is the per-pollutant US AQI variable, used to find the main pollutant.
 * `who` is the WHO 2021 guideline level in µg/m³ (24-hour mean; ozone 8-hour; CO 4 mg/m³ = 4000 µg/m³).
 */
export const POLLUTANTS = [
  { key: 'pm2_5', aqiKey: 'us_aqi_pm2_5', label: 'PM2.5', name: 'Fine particles', who: 15 },
  { key: 'pm10', aqiKey: 'us_aqi_pm10', label: 'PM10', name: 'Coarse particles', who: 45 },
  { key: 'nitrogen_dioxide', aqiKey: 'us_aqi_nitrogen_dioxide', label: 'NO₂', name: 'Nitrogen dioxide', who: 25 },
  { key: 'ozone', aqiKey: 'us_aqi_ozone', label: 'O₃', name: 'Ozone', who: 100 },
  { key: 'sulphur_dioxide', aqiKey: 'us_aqi_sulphur_dioxide', label: 'SO₂', name: 'Sulphur dioxide', who: 40 },
  { key: 'carbon_monoxide', aqiKey: 'us_aqi_carbon_monoxide', label: 'CO', name: 'Carbon monoxide', who: 4000 },
];

/* ------------------------------------------------------------------
 * 3. Number helpers
 * ------------------------------------------------------------------ */

/** True only for real, finite numbers (rejects null, undefined, NaN, strings). */
export function isValidNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Formats a number for display, or returns a dash if the API sent no value. */
export function formatNumber(value, maxDecimals = 1) {
  if (!isValidNumber(value)) return '—';
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: maxDecimals }).format(value);
}

export function formatCoordinates(latitude, longitude) {
  if (!isValidNumber(latitude) || !isValidNumber(longitude)) return '—';
  const lat = `${Math.abs(latitude).toFixed(2)}°${latitude >= 0 ? 'N' : 'S'}`;
  const lon = `${Math.abs(longitude).toFixed(2)}°${longitude >= 0 ? 'E' : 'W'}`;
  return `${lat}, ${lon}`;
}

/** Great-circle distance between two points in kilometres (haversine formula). */
export function distanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusKm * Math.asin(Math.sqrt(a));
}

/** Returns the [min, max] of the valid numbers in an array, or null if none. */
export function minMax(values) {
  const valid = values.filter(isValidNumber);
  if (valid.length === 0) return null;
  return [Math.min(...valid), Math.max(...valid)];
}

/* ------------------------------------------------------------------
 * 4. Date & time helpers
 *
 * With `timezone=auto`, Open-Meteo returns times like "2026-12-14T05:00"
 * already in the CITY's local time, without an offset. If we passed that to
 * `new Date()`, the browser would treat it as the USER's time zone, which
 * would be wrong for London or Tokyo. So we read the parts ourselves and
 * format them in UTC, which leaves the wall-clock numbers untouched.
 * ------------------------------------------------------------------ */

/** Parses "YYYY-MM-DDTHH:MM" into a Date whose UTC fields equal the city's wall-clock time. */
export function parseApiTime(isoString) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(isoString ?? '');
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute));
}

/** "Mon, 14 Dec 2026, 05:00 PKT" — the city's local time. */
export function formatCityDateTime(isoString, timezoneAbbreviation = '') {
  const date = parseApiTime(isoString);
  if (!date) return '—';
  const text = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
  }).format(date);
  return timezoneAbbreviation ? `${text} ${timezoneAbbreviation}` : text;
}

/** "05:00" */
export function formatCityTime(isoString) {
  const date = parseApiTime(isoString);
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }).format(date);
}

/** "Mon 05:00" — compact label for chart axes. */
export function formatChartLabel(isoString) {
  const date = parseApiTime(isoString);
  if (!date) return '';
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(date);
  return `${weekday} ${formatCityTime(isoString)}`;
}

/** Time in the USER's own time zone, e.g. "05:12:40". Used for "last fetched". */
export function formatClock(date) {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
}

/** "12:05" style countdown from milliseconds. */
export function formatCountdown(ms) {
  if (!isValidNumber(ms) || ms < 0) return '';
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

/**
 * Returns "YYYY-MM-DDTHH" for the current hour in a city, using the
 * `utc_offset_seconds` value that Open-Meteo includes in every response.
 */
export function currentHourKey(utcOffsetSeconds) {
  const offsetMs = (isValidNumber(utcOffsetSeconds) ? utcOffsetSeconds : 0) * 1000;
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 13);
}

/**
 * Finds the index of "now" in an hourly time array.
 * Prefers the API's own current.time; falls back to the computed local hour.
 */
export function findNowIndex(hourlyTimes, currentTime, utcOffsetSeconds) {
  if (!Array.isArray(hourlyTimes) || hourlyTimes.length === 0) return -1;
  const candidates = [currentTime?.slice(0, 13), currentHourKey(utcOffsetSeconds)].filter(Boolean);
  for (const key of candidates) {
    const index = hourlyTimes.findIndex((time) => time.slice(0, 13) === key);
    if (index !== -1) return index;
  }
  return -1;
}

/* ------------------------------------------------------------------
 * 5. General helpers
 * ------------------------------------------------------------------ */

/** Delays calling `fn` until the user has stopped typing for `waitMs`. */
export function debounce(fn, waitMs = 300) {
  let timerId;
  return (...args) => {
    clearTimeout(timerId);
    timerId = setTimeout(() => fn(...args), waitMs);
  };
}

/** Escapes text before putting it inside HTML (prevents HTML injection from API text). */
export function escapeHTML(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Turns "New York" into "new-york" for file names. */
export function slugify(text) {
  return String(text ?? 'data')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '') || 'data';
}

/* localStorage can throw (private mode, blocked storage), so wrap it. */
export function loadFromStorage(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function saveToStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage unavailable — the app still works, it just won't remember settings. */
  }
}

/* ------------------------------------------------------------------
 * 6. CSV export
 * ------------------------------------------------------------------ */

/**
 * Builds CSV text from an array of objects.
 * @param {Array<Object>} rows
 * @param {Array<{key: string, header: string}>} columns
 */
export function toCSV(rows, columns) {
  const escapeCell = (value) => {
    if (value === null || value === undefined) return '';
    const text = String(value);
    // Quote cells that contain commas, quotes or line breaks
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = columns.map((column) => escapeCell(column.header)).join(',');
  const lines = rows.map((row) => columns.map((column) => escapeCell(row[column.key])).join(','));
  // The BOM (﻿) makes Excel read µ, ₂ and other symbols correctly
  return '﻿' + [header, ...lines].join('\r\n');
}

/** Triggers a browser download of text content. */
export function downloadTextFile(filename, content, mimeType = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Release the memory a moment after the download starts
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

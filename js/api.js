/**
 * api.js — every network request in AirWatch lives in this file.
 *
 * Other files never call fetch() directly. They call the functions below,
 * which return clean JavaScript objects (or throw an ApiError with a
 * message that is safe to show to the user).
 *
 * APIs used (all free, no key required, non-commercial use):
 *   - Geocoding:   https://geocoding-api.open-meteo.com/v1/search
 *   - Air quality: https://air-quality-api.open-meteo.com/v1/air-quality
 */

const ENDPOINTS = {
  geocoding: 'https://geocoding-api.open-meteo.com/v1/search',
  airQuality: 'https://air-quality-api.open-meteo.com/v1/air-quality',
};

const REQUEST_TIMEOUT_MS = 15000;

/* ------------------------------------------------------------------
 * Variables we request. The names must match the Open-Meteo docs exactly.
 * ------------------------------------------------------------------ */

/** Pollutant concentrations (µg/m³) and the two overall indices. */
const AIR_VARIABLES = [
  'us_aqi', 'european_aqi',
  'pm2_5', 'pm10',
  'carbon_monoxide', 'nitrogen_dioxide', 'sulphur_dioxide', 'ozone',
];

/** Per-pollutant US AQI values: used to find which pollutant drives the AQI. */
const AIR_SUB_INDICES = [
  'us_aqi_pm2_5', 'us_aqi_pm10', 'us_aqi_nitrogen_dioxide',
  'us_aqi_ozone', 'us_aqi_sulphur_dioxide', 'us_aqi_carbon_monoxide',
];

/* ------------------------------------------------------------------
 * Error handling
 * ------------------------------------------------------------------ */

/** An error whose message is written for the user, not the developer. */
export class ApiError extends Error {
  constructor(message, { status = null, url = '', cause = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.url = url;
    this.cause = cause;
  }
}

/** True when a request was cancelled on purpose (e.g. the user typed again). */
export function isAbortError(error) {
  return error?.name === 'AbortError';
}

/* ------------------------------------------------------------------
 * API status reporting (the coloured dots in the sidebar).
 * api.js doesn't touch the DOM; it just tells a listener what happened.
 * ------------------------------------------------------------------ */

let statusListener = () => {};

/** Registers a function called as listener(apiName, 'loading' | 'ok' | 'error'). */
export function onApiStatus(listener) {
  statusListener = typeof listener === 'function' ? listener : () => {};
}

/* ------------------------------------------------------------------
 * Low-level helpers
 * ------------------------------------------------------------------ */

/**
 * Builds a URL with query parameters. Arrays become comma-separated lists,
 * which is the format Open-Meteo expects (e.g. hourly=pm10,pm2_5).
 */
function buildUrl(base, params) {
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => {
      const text = Array.isArray(value) ? value.join(',') : String(value);
      // Keep commas readable in the Network tab; encode everything else safely
      return `${encodeURIComponent(key)}=${encodeURIComponent(text).replace(/%2C/g, ',')}`;
    })
    .join('&');
  return `${base}?${query}`;
}

/**
 * fetch() + timeout + JSON parsing + friendly error messages.
 * @param {string} url
 * @param {{signal?: AbortSignal, apiName?: string}} options
 */
async function fetchJSON(url, { signal, apiName } = {}) {
  // Our own controller lets us cancel on timeout OR when the caller cancels
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), REQUEST_TIMEOUT_MS);
  const forwardAbort = () => controller.abort(signal.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  signal?.addEventListener('abort', forwardAbort, { once: true });

  if (apiName) statusListener(apiName, 'loading');

  try {
    const response = await fetch(url, { signal: controller.signal });

    // Open-Meteo returns JSON even for errors: { "error": true, "reason": "..." }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    if (!response.ok || body?.error) {
      const reason = body?.reason || `HTTP ${response.status} ${response.statusText}`.trim();
      const hint = response.status === 429 ? ' (too many requests — please wait a minute)' : '';
      throw new ApiError(`The API rejected the request: ${reason}${hint}`, { status: response.status, url });
    }
    if (body === null) {
      throw new ApiError('The API returned a response that is not valid JSON.', { status: response.status, url });
    }

    if (apiName) statusListener(apiName, 'ok');
    return body;
  } catch (error) {
    // The caller cancelled: pass the AbortError through untouched, it's not a failure
    if (signal?.aborted) {
      if (apiName) statusListener(apiName, 'idle');
      throw error;
    }
    if (apiName) statusListener(apiName, 'error');
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) {
      throw new ApiError('The request timed out. Check your internet connection and try again.', { url, cause: error });
    }
    throw new ApiError('Network error: could not reach the API. Check your internet connection.', { url, cause: error });
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/* ------------------------------------------------------------------
 * 1. Geocoding API — city name → coordinates
 * ------------------------------------------------------------------ */

/** Converts one geocoding result into the city object the rest of the app uses. */
function normalizeCity(result) {
  return {
    id: result.id,
    name: result.name,
    country: result.country ?? '',
    countryCode: (result.country_code ?? '').toUpperCase(),
    admin1: result.admin1 ?? '',
    latitude: result.latitude,
    longitude: result.longitude,
    timezone: result.timezone ?? '',
    population: result.population ?? null,
    elevation: result.elevation ?? null,
  };
}

/**
 * Searches cities by name. Returns [] when nothing matches.
 * Response shape: { results: [ { id, name, latitude, longitude, country, country_code, admin1, timezone, population, ... } ] }
 * Note: when there are no matches, the API simply omits the `results` key.
 */
export async function searchCities(query, { signal, count = 8 } = {}) {
  const url = buildUrl(ENDPOINTS.geocoding, { name: query.trim(), count, language: 'en', format: 'json' });
  const data = await fetchJSON(url, { signal, apiName: 'geocoding' });
  return Array.isArray(data.results) ? data.results.map(normalizeCity) : [];
}

/**
 * Finds one specific city, e.g. findCity('Lahore', 'PK').
 * Picks the first result in the requested country (results are ranked by population).
 */
export async function findCity(name, countryCode, { signal } = {}) {
  const results = await searchCities(name, { signal, count: 10 });
  const match = results.find((city) => city.countryCode === countryCode.toUpperCase()) ?? results[0];
  if (!match) throw new ApiError(`No location found for "${name}".`);
  return match;
}

/* ------------------------------------------------------------------
 * 2. Air Quality API
 * ------------------------------------------------------------------ */

/**
 * Current + hourly air quality for one location.
 * past_days=1 & forecast_days=2 gives us 72 hourly values: yesterday, today, tomorrow.
 *
 * Response shape (simplified):
 * {
 *   latitude, longitude,            ← the MODEL GRID POINT actually used
 *   utc_offset_seconds, timezone, timezone_abbreviation,
 *   current_units: { us_aqi: "USAQI", pm2_5: "μg/m³", ... },
 *   current: { time: "2026-12-14T05:00", us_aqi: 157, pm2_5: 68.2, ... },
 *   hourly_units: { ... },
 *   hourly: { time: [...], us_aqi: [...], pm2_5: [...], ... }
 * }
 */
export async function fetchAirQuality({ latitude, longitude }, { signal } = {}) {
  const url = buildUrl(ENDPOINTS.airQuality, {
    latitude,
    longitude,
    current: [...AIR_VARIABLES, ...AIR_SUB_INDICES],
    hourly: AIR_VARIABLES,
    timezone: 'auto',
    past_days: 1,
    forecast_days: 2,
  });
  return fetchJSON(url, { signal, apiName: 'air' });
}

/* ------------------------------------------------------------------
 * 3. Request for the selected city
 * ------------------------------------------------------------------ */

/**
 * Fetches everything the dashboard needs for one city: current and hourly
 * air quality. Errors are thrown as ApiError so app.js can show them.
 */
export async function fetchCityData(city, { signal } = {}) {
  const air = await fetchAirQuality(city, { signal });
  return { air, fetchedAt: new Date() };
}

/* ------------------------------------------------------------------
 * 4. City comparison — current air quality for many cities
 * ------------------------------------------------------------------ */

/**
 * Open-Meteo accepts several comma-separated coordinates in ONE request
 * and then returns an ARRAY of results (one per location, same order).
 * That is 1 request instead of 6. If the batch fails for any reason,
 * we fall back to one request per city so a single bad location
 * cannot break the whole table.
 *
 * Returns: [{ city, data | null, error | null }]
 */
export async function fetchComparisonData(cities, { signal } = {}) {
  if (cities.length === 0) return [];

  const singleCityRequest = (city) =>
    fetchJSON(buildUrl(ENDPOINTS.airQuality, {
      latitude: city.latitude,
      longitude: city.longitude,
      current: [...AIR_VARIABLES, ...AIR_SUB_INDICES],
      timezone: 'auto',
    }), { signal, apiName: 'air' });

  try {
    const url = buildUrl(ENDPOINTS.airQuality, {
      latitude: cities.map((city) => city.latitude),
      longitude: cities.map((city) => city.longitude),
      current: [...AIR_VARIABLES, ...AIR_SUB_INDICES],
      timezone: cities.map(() => 'auto'),
    });
    const body = await fetchJSON(url, { signal, apiName: 'air' });
    const list = Array.isArray(body) ? body : [body];
    if (list.length !== cities.length) throw new ApiError('Batch response size mismatch');
    return cities.map((city, index) => ({ city, data: list[index], error: null }));
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw error;
    console.warn('[AirWatch] Batch comparison request failed, retrying city by city:', error.message);
  }

  const results = await Promise.allSettled(cities.map(singleCityRequest));
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  return results.map((result, index) => ({
    city: cities[index],
    data: result.status === 'fulfilled' ? result.value : null,
    error: result.status === 'rejected' ? result.reason : null,
  }));
}

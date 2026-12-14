/**
 * map.js — the Leaflet + OpenStreetMap map.
 *
 * Leaflet is loaded from a CDN in index.html and creates the global `L`.
 * The map shows ONLY values that were actually returned by the API:
 *   - a coloured marker for the selected city (its real AQI),
 *   - a small marker for the model grid point the API used,
 *   - markers for cities in the comparison list (their real AQI).
 * Nothing is estimated or invented for places we didn't request.
 */
import { US_AQI_LEVELS, getUsAqiLevel, isValidNumber, formatNumber, formatCoordinates, escapeHTML } from './utils.js';

const NEUTRAL_COLOR = '#5f7190';

let map = null;
let selectedLayer = null;     // selected city marker + grid point + connecting line
let comparisonLayer = null;   // markers for comparison cities
let lastView = null;          // remembered so we can re-centre after the map becomes visible
let needsRecentre = false;    // true when the city changed while the map was hidden

/** Creates the map. Returns false if Leaflet failed to load. */
export function initMap(containerId) {
  const container = document.getElementById(containerId);
  if (typeof window.L === 'undefined') {
    container.innerHTML = '<div class="chart-message">Leaflet could not be loaded (check your internet connection), so the map is unavailable.</div>';
    container.style.position = 'relative';
    return false;
  }
  const { L } = window;

  map = L.map(container, {
    zoomControl: true,
    worldCopyJump: true,
    minZoom: 2,
  }).setView([30.0, 70.0], 4);

  // OpenStreetMap tiles. The attribution is required by the OSM tile usage policy.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · AQ data: <a href="https://open-meteo.com/">Open-Meteo</a> / CAMS',
  }).addTo(map);

  L.control.scale({ imperial: false }).addTo(map);
  addLegend(L);

  comparisonLayer = L.layerGroup().addTo(map);
  selectedLayer = L.layerGroup().addTo(map);
  return true;
}

/** A small legend explaining marker colours. */
function addLegend(L) {
  const legend = L.control({ position: 'bottomright' });
  legend.onAdd = () => {
    const div = L.DomUtil.create('div', 'map-legend');
    div.innerHTML = '<strong>US AQI</strong>'
      + US_AQI_LEVELS.map((level) => `<div><i style="background:${level.color}"></i>${level.short ?? level.label}</div>`).join('')
      + `<div><i style="background:${NEUTRAL_COLOR}"></i>No data</div>`;
    return div;
  };
  legend.addTo(map);
}

function popupHTML(title, subtitle, rows) {
  return `<strong>${escapeHTML(title)}</strong><br><span class="popup-muted">${escapeHTML(subtitle)}</span><br>`
    + rows.map(([label, value]) => `${escapeHTML(label)}: <b>${value}</b>`).join('<br>');
}

/** Moves the map to the selected city and draws its markers. */
export function showSelectedCity(city, air) {
  if (!map) return;
  const { L } = window;
  selectedLayer.clearLayers();

  const aqi = air?.current?.us_aqi;
  const level = getUsAqiLevel(aqi);
  const color = level?.color ?? NEUTRAL_COLOR;

  const cityMarker = L.circleMarker([city.latitude, city.longitude], {
    radius: 14, color: '#ffffff', weight: 2, fillColor: color, fillOpacity: 0.9,
  }).bindPopup(popupHTML(city.name, [city.admin1, city.country].filter(Boolean).join(', '), [
    ['US AQI', isValidNumber(aqi) ? `${Math.round(aqi)} (${level.label})` : 'no data'],
    ['PM2.5', isValidNumber(air?.current?.pm2_5) ? `${formatNumber(air.current.pm2_5)} µg/m³` : 'no data'],
    ['Location', formatCoordinates(city.latitude, city.longitude)],
  ]));
  selectedLayer.addLayer(cityMarker);

  // The grid point the API actually used (returned as latitude/longitude in the response)
  if (air && isValidNumber(air.latitude) && isValidNumber(air.longitude)) {
    const gridPoint = [air.latitude, air.longitude];
    selectedLayer.addLayer(L.polyline([[city.latitude, city.longitude], gridPoint], {
      color: '#e6edf7', weight: 1, opacity: 0.6, dashArray: '4 4',
    }));
    selectedLayer.addLayer(L.circleMarker(gridPoint, {
      radius: 5, color: '#e6edf7', weight: 1.5, fillColor: '#0f1a2e', fillOpacity: 1,
    }).bindTooltip(`Model grid point used by the API<br>${formatCoordinates(air.latitude, air.longitude)}`));
  }

  lastView = { center: [city.latitude, city.longitude], zoom: 9 };
  const isVisible = map.getContainer().offsetParent !== null;
  if (isVisible) map.flyTo(lastView.center, lastView.zoom, { duration: 1.2 });
  else {
    map.setView(lastView.center, lastView.zoom, { animate: false });
    needsRecentre = true;
  }

  cityMarker.bringToFront();
}

/** Draws markers for cities in the comparison table that have real data. */
export function showComparisonCities(rows, selectedCityId) {
  if (!map) return;
  const { L } = window;
  comparisonLayer.clearLayers();
  rows.forEach((row) => {
    if (row.id === selectedCityId || !isValidNumber(row.aqi)) return;
    L.circleMarker([row.latitude, row.longitude], {
      radius: 8, color: '#0f1a2e', weight: 2, fillColor: row.level.color, fillOpacity: 0.85,
    })
      .bindPopup(popupHTML(row.name, row.country, [
        ['US AQI', `${Math.round(row.aqi)} (${row.level.label})`],
        ['PM2.5', isValidNumber(row.pm2_5) ? `${formatNumber(row.pm2_5)} µg/m³` : 'no data'],
      ]))
      .bindTooltip(`${escapeHTML(row.name)} · AQI ${Math.round(row.aqi)}`)
      .addTo(comparisonLayer);
  });
}

/**
 * Leaflet measures its container when created. If the map section was hidden
 * at that moment, it must re-measure once the section is shown.
 */
export function refreshMapSize() {
  if (!map) return;
  map.invalidateSize();
  if (needsRecentre && lastView) {
    map.setView(lastView.center, lastView.zoom, { animate: false });
    needsRecentre = false;
  }
}

/**
 * charts.js — all Chart.js code.
 *
 * Pattern used here: create each chart ONCE (with empty data) when the
 * page loads, then UPDATE its data when a new city is selected. Updating
 * is smoother and faster than destroying and recreating charts.
 *
 * Chart.js is loaded from a CDN in index.html as a classic script, which
 * creates the global `Chart` object we use below.
 */
import {
  US_AQI_LEVELS, POLLUTANTS,
  getUsAqiLevel, getUsAqiLevelIndex, isValidNumber, formatNumber,
  formatChartLabel, findNowIndex,
} from './utils.js';

const charts = {};                 // the Chart instances, by name
let airNowInWindow = -1;           // index of "now" inside the visible AQI/PM window
let pollutantMode = 'who';         // 'who' (% of guideline) or 'raw' (µg/m³)
let lastAirCurrent = null;         // remembered so the mode toggle can redraw instantly
let lastAirUnits = {};

const COLORS = {
  cyan: '#22d3ee',
  blue: '#3b82f6',
  green: '#34d399',
  amber: '#fbbf24',
  violet: '#a78bfa',
  text: '#8ea0bd',
  grid: 'rgba(148, 163, 184, 0.09)',
};

/* ------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------ */

function hexToRgba(hex, alpha) {
  const value = parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** A vertical gradient that fades a colour out towards the bottom of the chart. */
function fadeGradient(hex) {
  return (context) => {
    const { ctx, chartArea } = context.chart;
    if (!chartArea) return 'transparent';   // not laid out yet
    const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
    gradient.addColorStop(0, hexToRgba(hex, 0.28));
    gradient.addColorStop(1, hexToRgba(hex, 0));
    return gradient;
  };
}

/** Draw line segments after "now" as dashes (forecast) and before as solid (past). */
const forecastDash = (getNowIndex) => ({
  borderDash: (context) => (getNowIndex() >= 0 && context.p0DataIndex >= getNowIndex() ? [6, 5] : undefined),
});

/** Shows a centred message over a chart (e.g. "No data"). Pass '' to remove it. */
function setChartMessage(canvasId, message) {
  const box = document.getElementById(canvasId)?.parentElement;
  if (!box) return;
  let element = box.querySelector('.chart-message');
  if (!message) {
    element?.remove();
    return;
  }
  if (!element) {
    element = document.createElement('div');
    element.className = 'chart-message';
    box.appendChild(element);
  }
  element.textContent = message;
}

/**
 * Cuts a ±24-hour window around "now" out of the hourly arrays.
 * Missing values become null, which Chart.js draws as a gap.
 */
function sliceAroundNow(hourly, keys, nowIndex) {
  const length = hourly?.time?.length ?? 0;
  const start = nowIndex >= 0 ? Math.max(0, nowIndex - 24) : 0;
  const end = nowIndex >= 0 ? Math.min(length, nowIndex + 25) : length;
  const series = {};
  keys.forEach((key) => {
    series[key] = (hourly?.[key] ?? []).slice(start, end).map((value) => (isValidNumber(value) ? value : null));
  });
  return {
    labels: (hourly?.time ?? []).slice(start, end).map(formatChartLabel),
    series,
    nowInWindow: nowIndex >= 0 ? nowIndex - start : -1,
  };
}

/* ------------------------------------------------------------------
 * Custom plugins (small drawing hooks that Chart.js calls for us)
 * ------------------------------------------------------------------ */

/** Coloured background bands for the six US AQI categories. */
const aqiBandsPlugin = {
  id: 'aqiBands',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart;
    const y = scales.y;
    if (!chartArea || !y) return;
    ctx.save();
    let lower = 0;
    for (const level of US_AQI_LEVELS) {
      const upper = Number.isFinite(level.max) ? level.max : Math.max(y.max, lower + 1);
      const top = Math.max(y.getPixelForValue(upper), chartArea.top);
      const bottom = Math.min(y.getPixelForValue(lower), chartArea.bottom);
      if (bottom > top) {
        ctx.fillStyle = hexToRgba(level.color, 0.07);
        ctx.fillRect(chartArea.left, top, chartArea.right - chartArea.left, bottom - top);
      }
      lower = upper;
    }
    ctx.restore();
  },
};

/** A dashed vertical "Now" line. The index is read from options.plugins.nowLine.index. */
const nowLinePlugin = {
  id: 'nowLine',
  afterDatasetsDraw(chart, args, options) {
    const index = options?.index;
    if (!(index >= 0) || !chart.scales.x) return;
    const { ctx, chartArea } = chart;
    const x = chart.scales.x.getPixelForValue(index);
    if (x < chartArea.left || x > chartArea.right) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(230, 237, 247, 0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#e6edf7';
    ctx.font = '700 11px Manrope, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Now', x, chartArea.top - 6);
    ctx.restore();
  },
};

/** Vertical reference line at 100 % on the pollutant chart (the WHO guideline). */
const guidelineLinePlugin = {
  id: 'guidelineLine',
  afterDatasetsDraw(chart, args, options) {
    if (!options?.enabled) return;
    const { ctx, chartArea, scales } = chart;
    const x = scales.x.getPixelForValue(100);
    if (x < chartArea.left || x > chartArea.right) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(230, 237, 247, 0.6)';
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#e6edf7';
    ctx.font = '600 11px Manrope, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('WHO guideline', x + 6, chartArea.top + 12);
    ctx.restore();
  },
};

/* ------------------------------------------------------------------
 * Shared options
 * ------------------------------------------------------------------ */

function applyGlobalDefaults() {
  const { Chart } = window;
  Chart.defaults.color = COLORS.text;
  Chart.defaults.borderColor = COLORS.grid;
  Chart.defaults.font.family = 'Manrope, system-ui, sans-serif';
  Chart.defaults.font.size = 12;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 8;
  Chart.defaults.plugins.legend.labels.boxHeight = 8;
  Chart.defaults.plugins.tooltip.backgroundColor = 'rgba(15, 26, 46, 0.96)';
  Chart.defaults.plugins.tooltip.borderColor = 'rgba(148, 163, 184, 0.25)';
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.titleColor = '#e6edf7';
  Chart.defaults.plugins.tooltip.bodyColor = '#c3cee0';
  Chart.defaults.maintainAspectRatio = false;
  Chart.defaults.animation.duration = 700;
}

/** Options shared by every time-series chart. */
function timeSeriesOptions(yTitle) {
  return {
    responsive: true,
    interaction: { mode: 'index', intersect: false },
    layout: { padding: { top: 18 } },
    scales: {
      x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } },
      y: { beginAtZero: true, title: { display: Boolean(yTitle), text: yTitle } },
    },
    plugins: { legend: { position: 'top', align: 'end' }, nowLine: { index: -1 } },
  };
}

/* ------------------------------------------------------------------
 * 1. Create all charts (called once at start-up)
 * ------------------------------------------------------------------ */

export function initCharts() {
  if (typeof window.Chart !== 'function') {
    ['aqi-trend-chart', 'aqi-category-chart', 'pm-chart', 'pollutant-chart', 'comparison-chart']
      .forEach((id) => setChartMessage(id, 'Chart.js could not be loaded (check your internet connection), so charts are unavailable.'));
    return false;
  }
  applyGlobalDefaults();
  const { Chart } = window;

  // Hourly US AQI trend with category bands
  charts.aqiTrend = new Chart(document.getElementById('aqi-trend-chart'), {
    type: 'line',
    data: { labels: [], datasets: [{
      label: 'US AQI',
      data: [],
      borderColor: COLORS.cyan,
      backgroundColor: fadeGradient(COLORS.cyan),
      fill: true,
      tension: 0.35,
      borderWidth: 2.5,
      pointRadius: 0,
      pointHoverRadius: 5,
      pointHoverBackgroundColor: (context) => getUsAqiLevel(context.raw)?.color ?? COLORS.cyan,
      segment: forecastDash(() => airNowInWindow),
    }] },
    options: {
      ...timeSeriesOptions('US AQI'),
      plugins: {
        legend: { display: false },
        nowLine: { index: -1 },
        tooltip: {
          callbacks: {
            label: (context) => {
              const level = getUsAqiLevel(context.raw);
              const kind = context.dataIndex > airNowInWindow && airNowInWindow >= 0 ? ' (forecast)' : '';
              return ` US AQI ${formatNumber(context.raw, 0)} · ${level?.label ?? 'n/a'}${kind}`;
            },
          },
        },
      },
    },
    plugins: [aqiBandsPlugin, nowLinePlugin],
  });

  // Doughnut: number of hours in each AQI category
  charts.aqiCategory = new Chart(document.getElementById('aqi-category-chart'), {
    type: 'doughnut',
    data: {
      labels: US_AQI_LEVELS.map((level) => level.label),
      datasets: [{
        data: US_AQI_LEVELS.map(() => 0),
        backgroundColor: US_AQI_LEVELS.map((level) => level.color),
        borderColor: '#0f1a2e',
        borderWidth: 3,
        hoverOffset: 6,
      }],
    },
    options: {
      cutout: '64%',
      plugins: {
        legend: { position: 'right', labels: { padding: 10, font: { size: 11 } } },
        tooltip: { callbacks: { label: (context) => ` ${context.label}: ${context.raw} h` } },
      },
    },
  });

  // PM2.5 vs PM10
  charts.pm = new Chart(document.getElementById('pm-chart'), {
    type: 'line',
    data: { labels: [], datasets: [
      { label: 'PM2.5', data: [], borderColor: COLORS.cyan, backgroundColor: fadeGradient(COLORS.cyan), fill: true,
        tension: 0.35, borderWidth: 2, pointRadius: 0, segment: forecastDash(() => airNowInWindow) },
      { label: 'PM10', data: [], borderColor: COLORS.blue, backgroundColor: 'transparent', fill: false,
        tension: 0.35, borderWidth: 2, pointRadius: 0, segment: forecastDash(() => airNowInWindow) },
    ] },
    options: timeSeriesOptions('µg/m³'),
    plugins: [nowLinePlugin],
  });

  // Current pollutant concentrations (horizontal bars)
  charts.pollutant = new Chart(document.getElementById('pollutant-chart'), {
    type: 'bar',
    data: { labels: POLLUTANTS.map((p) => p.label), datasets: [{ label: '', data: [], backgroundColor: [], borderRadius: 6, barThickness: 22 }] },
    options: {
      indexAxis: 'y',
      scales: {
        x: { beginAtZero: true, title: { display: true, text: '% of WHO guideline' } },
        y: { grid: { display: false } },
      },
      plugins: {
        legend: { display: false },
        guidelineLine: { enabled: true },
        tooltip: { callbacks: { label: (context) => pollutantTooltip(context.dataIndex) } },
      },
    },
    plugins: [guidelineLinePlugin],
  });

  // City comparison bars
  charts.comparison = new Chart(document.getElementById('comparison-chart'), {
    type: 'bar',
    data: { labels: [], datasets: [{ label: 'US AQI', data: [], backgroundColor: [], borderRadius: 6, maxBarThickness: 42 }] },
    options: {
      scales: {
        x: { grid: { display: false }, ticks: { autoSkip: false, maxRotation: 45 } },
        y: { beginAtZero: true, title: { display: true, text: 'US AQI' } },
      },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (context) => ` US AQI ${formatNumber(context.raw, 0)} · ${getUsAqiLevel(context.raw)?.label ?? 'n/a'}` } },
      },
    },
  });

  return true;
}

/* ------------------------------------------------------------------
 * 2. Update charts for the selected city
 * ------------------------------------------------------------------ */

export function updateCityCharts({ air }) {
  if (!charts.aqiTrend) return;   // Chart.js not available
  updateAirCharts(air);
}

function updateAirCharts(air) {
  const hasHourly = Array.isArray(air?.hourly?.time) && air.hourly.time.length > 0;
  const message = hasHourly ? '' : 'No hourly air-quality data available for this location.';
  ['aqi-trend-chart', 'aqi-category-chart', 'pm-chart'].forEach((id) => setChartMessage(id, message));

  const nowIndex = hasHourly ? findNowIndex(air.hourly.time, air.current?.time, air.utc_offset_seconds) : -1;
  const window48h = sliceAroundNow(air?.hourly, ['us_aqi', 'pm2_5', 'pm10'], nowIndex);
  airNowInWindow = window48h.nowInWindow;

  // AQI trend
  charts.aqiTrend.data.labels = window48h.labels;
  charts.aqiTrend.data.datasets[0].data = window48h.series.us_aqi;
  charts.aqiTrend.options.plugins.nowLine.index = airNowInWindow;
  // Make sure the "Good" and "Moderate" bands are always visible for context
  charts.aqiTrend.options.scales.y.suggestedMax = 120;
  charts.aqiTrend.update();

  // Category distribution (count hours per category in the same window)
  const counts = US_AQI_LEVELS.map(() => 0);
  window48h.series.us_aqi.forEach((value) => {
    const index = getUsAqiLevelIndex(value);
    if (index >= 0) counts[index] += 1;
  });
  charts.aqiCategory.data.datasets[0].data = counts;
  charts.aqiCategory.update();

  // PM2.5 vs PM10
  charts.pm.data.labels = window48h.labels;
  charts.pm.data.datasets[0].data = window48h.series.pm2_5;
  charts.pm.data.datasets[1].data = window48h.series.pm10;
  charts.pm.options.plugins.nowLine.index = airNowInWindow;
  charts.pm.update();

  // Current pollutant snapshot
  lastAirCurrent = air?.current ?? null;
  lastAirUnits = air?.current_units ?? {};
  updatePollutantChart();
}

function pollutantTooltip(index) {
  const pollutant = POLLUTANTS[index];
  const value = lastAirCurrent?.[pollutant.key];
  if (!isValidNumber(value)) return ' No value from API';
  const unit = lastAirUnits[pollutant.key] ?? 'µg/m³';
  return ` ${pollutant.name}: ${formatNumber(value)} ${unit} (${formatNumber((value / pollutant.who) * 100, 0)}% of WHO ${formatNumber(pollutant.who, 0)} µg/m³)`;
}

/** Redraws the pollutant chart in the current mode ('who' or 'raw'). */
function updatePollutantChart() {
  const chart = charts.pollutant;
  if (!chart) return;
  const current = lastAirCurrent;
  setChartMessage('pollutant-chart', current ? '' : 'No current pollutant values available.');

  const raw = POLLUTANTS.map((p) => (isValidNumber(current?.[p.key]) ? current[p.key] : null));
  const ratios = POLLUTANTS.map((p, i) => (raw[i] === null ? null : (raw[i] / p.who) * 100));
  const ratioColor = (ratio) => (ratio === null ? COLORS.text : ratio <= 100 ? '#22c55e' : ratio <= 200 ? '#eab308' : '#ef4444');

  if (pollutantMode === 'who') {
    chart.data.datasets[0].data = ratios;
    chart.data.datasets[0].backgroundColor = ratios.map((r) => hexToRgba(ratioColor(r), 0.75));
    chart.options.scales.x = { type: 'linear', beginAtZero: true, suggestedMax: 120, title: { display: true, text: '% of WHO 2021 guideline level' } };
    chart.options.plugins.guidelineLine.enabled = true;
  } else {
    // Log scale because CO (hundreds of µg/m³) dwarfs SO₂ (single digits)
    chart.data.datasets[0].data = raw.map((value) => (value !== null && value > 0 ? value : null));
    chart.data.datasets[0].backgroundColor = POLLUTANTS.map((_, i) => hexToRgba([COLORS.cyan, COLORS.blue, COLORS.violet, COLORS.green, COLORS.amber, '#f472b6'][i], 0.75));
    chart.options.scales.x = { type: 'logarithmic', title: { display: true, text: 'Concentration, µg/m³ (logarithmic scale)' } };
    chart.options.plugins.guidelineLine.enabled = false;
  }
  chart.update();
}

export function setPollutantMode(mode) {
  pollutantMode = mode === 'raw' ? 'raw' : 'who';
  updatePollutantChart();
}

/* ------------------------------------------------------------------
 * 3. Comparison chart
 * ------------------------------------------------------------------ */

export function updateComparisonChart(rows) {
  const chart = charts.comparison;
  if (!chart) return;
  const withData = rows.filter((row) => isValidNumber(row.aqi));
  setChartMessage('comparison-chart', withData.length ? '' : 'No AQI values to compare yet.');
  chart.data.labels = withData.map((row) => row.name);
  chart.data.datasets[0].data = withData.map((row) => Math.round(row.aqi));
  chart.data.datasets[0].backgroundColor = withData.map((row) => hexToRgba(row.level.color, 0.8));
  chart.update();
}

/* ------------------------------------------------------------------
 * 4. Resize (needed when a hidden section becomes visible)
 * ------------------------------------------------------------------ */

export function resizeCharts() {
  Object.values(charts).forEach((chart) => chart.resize());
}

# AirWatch: Global Air Quality Intelligence

AirWatch is a global air-quality monitoring and pollution analytics platform that retrieves public air-quality data and provides interactive insights into pollution levels, pollutant concentrations, and environmental health indicators across cities.

It is built with **HTML5, CSS3 and Vanilla JavaScript (ES6 modules)**. Its data comes from two free public Open-Meteo APIs (Geocoding and Air Quality). Charts use **Chart.js**, and the map uses **Leaflet** with **OpenStreetMap** tiles.

> **About the data:** the air-quality values are *model estimates and forecasts*. They come from the Copernicus Atmosphere Monitoring Service (CAMS) through Open-Meteo. They are **not** readings from official monitoring stations, and the dashboard says so wherever it shows them.

---

## 1. Features

| Area | What it does |
|---|---|
| **Overview** | Current US AQI with gauge, category, health advice, European AQI, main pollutant, next-24-hour AQI range and last data update time. Six pollutant cards (PM2.5, PM10, NO₂, O₃, SO₂, CO), each with its concentration and a bar comparing it with the WHO 2021 guideline level |
| **City search** | Worldwide search with suggestions as you type (debounced). Shows region, country and coordinates. Supports keyboard navigation (↑ ↓ Enter Esc) and the `/` shortcut. Handles invalid input, no results and API errors |
| **Analytics** | Hourly US AQI trend with category bands, past 24 h solid and forecast 24 h dashed, plus a "Now" marker. Also: AQI category doughnut, PM2.5 vs PM10 chart, and a pollutant chart that switches between % of WHO guideline and µg/m³ on a log scale |
| **Map** | Leaflet map with zoom, scale bar and legend. Shows a colour-coded marker for the selected city, the model grid point the API actually used (with its distance from the city), markers for comparison cities, and an info panel. It only shows values the API returned |
| **City comparison** | Starts with six sample cities (Lahore, Karachi, Islamabad, New York, London, Tokyo). All six are fetched in **one batched API request**, which falls back to one request per city if the batch fails. You can add or remove cities, filter by text or AQI category, and sort by AQI, PM2.5 or name. Includes summary cards and a bar chart |
| **Data handling** | Automatic refresh every 15 minutes (paused while the tab is hidden), manual refresh, countdown, and CSV export of hourly city data and of the comparison table |
| **Robustness** | Loading skeletons and progress bar, an API status indicator, toast messages, an error banner with retry, per-city fallback when the batched comparison request fails, stale-data marking when a refresh fails, empty states, request timeouts, and cancelling outdated requests |
| **Design** | Dark navy theme with cyan, blue and green accents. Responsive from desktop to phone: the sidebar becomes a slide-in drawer on small screens. Section transitions, keyboard-accessible controls, and support for reduced-motion settings |

---

## 2. Project structure

```text
airwatch/
├── index.html            Page structure (all sections, semantic HTML)
├── css/
│   ├── style.css         Theme, layout, components
│   └── responsive.css    Breakpoints: 1280 / 1024 / 900 / 640 / 420 px
├── js/
│   ├── app.js            Entry point: application state, when to fetch, event wiring
│   ├── api.js            ALL network requests (fetch, async/await, errors, timeouts)
│   ├── dashboard.js      Writes data into the page (cards, table, panels, toasts)
│   ├── charts.js         All Chart.js charts (create once, update on new data)
│   ├── map.js            Leaflet map and markers
│   ├── search.js         Reusable search-as-you-type component
│   └── utils.js          Helpers: AQI tables, formatting, dates, CSV, storage
├── assets/images/
│   └── favicon.svg
└── docs/
    ├── PROJECT_EXPLANATION.md   Short explanation for the teacher
    └── DEMO_GUIDE.md            Step-by-step demonstration script
```

**Separation of concerns:** only `api.js` calls `fetch()`, and only `app.js` decides *when* to fetch. The display modules (`dashboard.js`, `charts.js`, `map.js`) receive data and draw it; they never fetch anything themselves.

---

## 3. Setup and running

No installation, build step or API key is needed.

1. Install **VS Code** and the **Live Server** extension (by Ritwick Dey).
2. Open the `airwatch` folder in VS Code.
3. Right-click `index.html` and choose **Open with Live Server**. The page opens at `http://127.0.0.1:5500/`.

Alternative without VS Code (Python installed):

```bash
cd airwatch
python -m http.server 5500
# then open http://localhost:5500 in Chrome
```

> **Why a server?** The JavaScript files use ES modules (`import` / `export`). Browsers block module imports from `file://` pages for security (CORS), so double-clicking `index.html` would show a blank dashboard and a CORS error in the console.

An internet connection is required for the APIs, Chart.js, Leaflet, map tiles and fonts.

---

## 4. API documentation

Both APIs are free for non-commercial use and need no key. AirWatch adds `timezone=auto` to every air-quality request, so times come back in **each city's local time**.

### 4.1 Geocoding API: city name → coordinates
`GET https://geocoding-api.open-meteo.com/v1/search?name=Lahore&count=8&language=en&format=json`

Fields used from each item in `results[]`: `id`, `name`, `latitude`, `longitude`, `country`, `country_code`, `admin1` (province/state), `timezone`, `population`, `elevation`.
If nothing matches, the response has **no `results` key**, and the app treats that as "no cities found".

### 4.2 Air Quality API
`GET https://air-quality-api.open-meteo.com/v1/air-quality?latitude=..&longitude=..&current=...&hourly=...&timezone=auto&past_days=1&forecast_days=2`

| Variable | Meaning | Unit |
|---|---|---|
| `us_aqi` | US AQI (EPA scale) | index 0–500 |
| `european_aqi` | European AQI (0–20 good … >100 extremely poor) | index |
| `us_aqi_pm2_5`, `us_aqi_pm10`, `us_aqi_nitrogen_dioxide`, `us_aqi_ozone`, `us_aqi_sulphur_dioxide`, `us_aqi_carbon_monoxide` | Per-pollutant US AQI, used to find the main pollutant | index |
| `pm2_5`, `pm10` | Particulate matter | µg/m³ |
| `carbon_monoxide`, `nitrogen_dioxide`, `sulphur_dioxide`, `ozone` | Gases | µg/m³ |

Response objects used: `current`, `current_units`, `hourly`, `hourly_units`, `utc_offset_seconds`, `timezone`, `timezone_abbreviation`, and the top-level `latitude`/`longitude`. Those two are **the model grid point that was actually used**, which the map displays.

**Batch request (comparison):** comma-separated coordinates, e.g. `latitude=31.55,24.86,...&longitude=74.35,67.01,...`, return an **array** with one result per location.

---

## 5. Methodology notes and limitations

- **Model, not monitors.** The global CAMS model has a resolution of about 0.4° (~45 km) and is updated about every 12 hours. One value therefore describes a wide area and can differ from nearby station readings.
- **Refresh interval.** The data refreshes every 15 minutes, which is already faster than the model changes. Refreshing more often would only waste requests. The free tier allows fewer than 10,000 calls per day.
- **WHO comparison is indicative.** WHO guideline levels are 24-hour means (8-hour for ozone). The dashboard compares the *current hourly* value with them, and it labels this as indicative.
- **AQI categories** use the US EPA bands: Good ≤ 50, Moderate ≤ 100, Unhealthy for Sensitive Groups ≤ 150, Unhealthy ≤ 200, Very Unhealthy ≤ 300, Hazardous > 300.

---

## 6. Testing checklist

| Test | How | Expected |
|---|---|---|
| City search | Type `Lon` | Suggestions for London (UK) and London (Canada) with region and coordinates |
| Invalid city | Type `xyzqq` | "No cities match…" message |
| Invalid input | Type `1234` | "Please type a city name using letters." |
| Dashboard update | Pick a city | AQI, pollutant cards, charts and map update; header shows the new city |
| API responses | DevTools → Network → filter `open-meteo` | Requests return status 200 with JSON |
| Charts | Analytics page | Lines with a "Now" marker and dashed forecast; mode toggle works |
| Map | Map page | Coloured marker, grid point and comparison markers; zoom and pan work |
| Comparison | Compare page | Six cities from one request; filter, category, sort, add, remove, reset all work |
| CSV export | Both CSV buttons | Files download and open correctly in Excel |
| Error handling | DevTools → Network → **Offline**, then Refresh | Error toast; old data kept and marked stale; retry works when back online |
| Responsive | DevTools device toolbar (iPhone, iPad) | No sideways scrolling; menu becomes a drawer |
| Air quality only | Network tab, filter `open-meteo` | Only `geocoding-api` and `air-quality-api` requests appear |
| Console | DevTools → Console | No red errors |

---

## 7. Attribution and licence

- Air-quality data by **[Open-Meteo.com](https://open-meteo.com/)**, licensed under **CC BY 4.0**. The free API is used for non-commercial, educational purposes.
- Air-quality model: **Copernicus Atmosphere Monitoring Service (CAMS)**.
- Map data © **[OpenStreetMap](https://www.openstreetmap.org/copyright)** contributors.
- Libraries: **[Chart.js](https://www.chartjs.org/)** (MIT) and **[Leaflet](https://leafletjs.com/)** (BSD-2).
- AQI category descriptions follow US EPA AirNow; guideline levels follow the WHO Global Air Quality Guidelines (2021).

Developed as a 5th-semester BSCS assignment: *Public API Data Dashboard*.

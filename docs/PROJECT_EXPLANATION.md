# AirWatch: Project Explanation

**Assignment:** Public API Data Dashboard · **Technologies:** HTML5, CSS3, Vanilla JavaScript (ES6+), Fetch API with async/await, Chart.js, Leaflet + OpenStreetMap

## What the project does

AirWatch is a global air-quality monitoring and pollution analytics platform that retrieves public air-quality data and provides interactive insights into pollution levels, pollutant concentrations, and environmental health indicators across cities.

The user searches for a city and the app:

1. calls the **Open-Meteo Geocoding API** to get the city's coordinates, country and time zone;
2. calls the **Air Quality API** for those coordinates, requesting current values plus 72 hours of hourly data (past 24 h and a 48 h forecast);
3. processes the JSON response and updates the AQI gauge, pollutant cards, charts and map.

A comparison page fetches current air quality for several cities in **one batched request** and lets the user filter, sort, add, remove and export them. Nothing on the screen is hard-coded: every value comes from the API responses, and the units are read from the responses as well.

## How the code is organised

The code is split into seven ES modules, each with one job:

- `api.js`: the only file that uses `fetch()`. It builds URLs, adds a 15-second timeout with `AbortController`, turns HTTP and network failures into readable error messages, and cancels outdated requests.
- `app.js`: holds the application state, decides when to fetch (start-up, search, refresh button, 15-minute timer), and passes data to the display modules.
- `dashboard.js`, `charts.js`, `map.js`: display only. They draw what they are given.
- `search.js`: a reusable search-as-you-type component (debounced, keyboard accessible), used twice.
- `utils.js`: pure helper functions (AQI categories, date formatting, CSV building, safe storage).

## Technical points worth noting

- **Time zones:** with `timezone=auto`, API times are already in the city's local time. They are parsed manually so the browser does not shift them into the user's time zone.
- **Failures:** if a refresh fails, the old data stays on screen and is marked as stale. If the batched comparison request fails, the app retries city by city, so one bad location cannot break the table.
- **Data honesty:** air-quality values are labelled as CAMS *model estimates*, not station measurements. The map shows the model grid point the API actually used and its distance from the city centre.
- **Efficiency:** the comparison uses one request for all cities. Auto-refresh is set to 15 minutes, which matches how slowly the model updates, and it pauses while the tab is hidden.
- **Responsive and accessible:** CSS Grid and Flexbox with five breakpoints, a slide-in drawer on mobile, ARIA roles on the search combobox, visible focus states, and reduced-motion support.

## Attribution

Data: Open-Meteo.com (CC BY 4.0) and CAMS. Map: © OpenStreetMap contributors. Charts: Chart.js. Map library: Leaflet.

# AirWatch: Demonstration Guide (about 8 minutes)

**Before the demo:** open the project with Live Server in Chrome. Open DevTools (F12) and dock it at the bottom, with the **Network** tab filtered to `open-meteo`. Clear old settings once: in the Console, run `localStorage.clear()` and reload, so Lahore loads as the starting city.

## 1. Show that the data comes from APIs (1 min)
- Reload the page. In the **Network** tab, point out the requests: one to `geocoding-api` (Lahore), then `air-quality-api` for Lahore, plus one `air-quality-api` request with many comma-separated coordinates (the batched comparison).
- Click the air-quality request and open **Response**: show `current.us_aqi`, `current.pm2_5` and `current_units`. Then show that the same numbers appear on the Overview page.
- Point to the sidebar **API status** dots (green means the last request succeeded).

## 2. Overview (1.5 min)
- The AQI gauge, category colour and health advice all come from `us_aqi`.
- The six pollutant cards show each concentration; the bar's centre line is the WHO guideline.
- **Main pollutant** is the highest per-pollutant AQI (`us_aqi_pm2_5`, …).
- **Next 24 h range** is calculated from the hourly forecast array.
- Point out the **"Model estimate · CAMS"** badge: these are model values, not station readings.

## 3. City search and error handling (1.5 min)
- Type `Lon` and show the suggestions (London, UK and London, Canada, with region and coordinates). Use the ↓ arrow and Enter to choose one.
- Type `xyzqq` to show the "No cities match" message. Type `1234` to show the input validation message.
- **Error demo:** in DevTools Network, set throttling to **Offline** and click **Refresh**. A red toast appears and "Last fetched" turns amber (stale data kept). Set it back to **No throttling** and refresh again.

## 4. Analytics (1.5 min)
- AQI trend: coloured category bands, solid past line, dashed forecast, and the "Now" marker. Hover to see tooltips.
- Category doughnut: how many hours fall into each category.
- Pollutant chart: switch between **% of WHO guideline** and **µg/m³ (log scale)**, and explain why a log scale is needed (CO is about 100× larger than SO₂).

## 5. Map (1 min)
- Map: the marker colour equals the AQI category. Click it for a popup. The small white dot is the **model grid point** returned by the API, and the side panel shows how far it is from the city. Zoom out to see the comparison cities.

## 6. City comparison and CSV (1.5 min)
- Six sample cities were loaded with one batched request.
- Sort by "AQI: lowest first", filter by `pak`, then set the category filter to "Good" to show the empty state. Reset the filters.
- Add a city (for example `Delhi`) and remove one with ×. Click a city name to open it on the Overview page.
- Click **CSV** and **Export CSV**, then open the files in Excel to show the hourly data with units in the column headers.

## 7. Responsive design (30 s)
- Open the DevTools device toolbar and choose an iPhone. The sidebar becomes a menu drawer, the cards stack into one column, and the table scrolls inside its card.

## Likely questions and short answers
- **Why async/await?** Network requests take time. `await` pauses only that function until the data arrives, so the page stays responsive, and errors are caught with try/catch.
- **Why `Promise.allSettled` in the comparison fallback?** If one city's request fails, the other cities still load.
- **Why debounce the search?** Without it, typing "Islamabad" would send 9 requests. With a 300 ms debounce it sends one, and older requests are cancelled with `AbortController`.
- **Why 15 minutes for auto-refresh?** The global CAMS model is updated about every 12 hours, so faster refreshing gives no new information and wastes the free API quota.
- **Why do I need Live Server?** ES modules cannot be loaded from `file://` because of browser security (CORS).

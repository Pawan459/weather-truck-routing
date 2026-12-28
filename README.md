# Weather-aware truck routing

Compares three truck routes by the weather at each checkpoint **when the truck gets there**, and says which one to take and why.

**[Open the app](https://weather-truck-routing.pages.dev)** · **[Watch the walkthrough](https://weather-truck-routing.pages.dev/walkthrough.mp4)** (6 minutes, captions)

[![The app comparing three routes: the one to take and why, the map with weather shading, the 48-hour slider](docs/screenshot.png)](https://weather-truck-routing.pages.dev)

React 19, TypeScript and MapLibre in front. Django 6 and Redis behind. No API keys.

## Run it

```sh
docker compose up --build        # http://127.0.0.1:8100
```

## How a plan is made

```mermaid
flowchart LR
  trip([Trip and load]) --> routes[Three different<br>routes]
  routes --> times[Checkpoints and<br>arrival times]
  times --> weather[Forecast for<br>that hour]
  weather --> risk[Risk of each<br>checkpoint]
  risk --> best{Any route without<br>No Travel?}
  best -- yes --> take([Take the best route,<br>and why])
  best -- no --> later([Do not go. First<br>open departure])
```

Read `make_plan` in [`plan.py`](backend/planner/plan.py) first: it is this flow.

| Step | Rule |
| --- | --- |
| Routes | Truck routes that share at most half their miles. If the router offers fewer than three, the app steers through highways on both sides for more. |
| Arrival | The router's own speed for each stretch, plus US rest rules: 30 min after 8 h of driving, 10 h after 11. |
| Weather | Every 10, 25 or 50 miles. Wind from the nearest hour, rain and snow from the hour the truck is in. |
| Choice | Fewest Severe miles, then fewest High miles, then lowest average risk, then shortest time. |

![For a truck that arrives at 2:20 PM, wind comes from 2:00 PM and rain from the total stamped 3:00 PM](docs/forecast-hour.svg)

![Wind bands for three loads. Over 30,000 lb No Travel starts at 45 mph, and over 40,000 lb Severe starts at 35 mph](docs/wind-bands.svg)

## Speed

![Time to answer on a log scale: 6 µs from memory, 55 µs from Redis, 0.08 ms over HTTP, 19 ms before, half a second for the first road of a new trip, 4 to 10 s for its plan](docs/speed.svg)

| A trip asked again, over HTTP in Docker | Median | 99 of 100 under | Answers a second |
| --- | --- | --- | --- |
| One at a time | **0.08 ms** | 0.17 ms | 12,200 |
| 16 at once | **0.13 ms** | 1.2 ms | 68,700 |
| Before, one at a time | 19 ms | | |

Measured on 28 December 2026 on an M5 Pro in low-power mode, with [oha](https://github.com/hatoo/oha) inside the Docker network. With other work keeping the Mac busy: 0.12 ms, and 99 of 100 under 0.6 ms. Every answer names its source and time in the `Server-Timing` header.

| The hosted app, on free plans, over the internet | Median | Range |
| --- | --- | --- |
| A trip asked again (99 requests) | **22 ms** | 95 of 100 under 29 ms, slowest 44 ms |
| The page (99 requests) | **19 ms** | 95 of 100 under 41 ms, slowest 51 ms |
| First road of a new trip (7 trips) | **0.3 s** | 0.3 to 1.2 s |
| Whole plan of a new trip (7 trips) | **8.1 s** | 3.5 to 10.4 s |

| In the browser | Desktop | Phone, processor 4 times slower |
| --- | --- | --- |
| First visit, main content drawn | **0.2 s** | **1.0 s** on slow 4G |
| Layout shift while loading | 0 | 0.008 |
| Playing and dragging the forecast, median frame | 16.7 ms | 16.7 ms |
| Frames over 20 ms | 0 | 0 |

![Where the first plan's time goes, for three trips. Nearly all of it is the free routing services](docs/benchmark.svg)

```mermaid
flowchart LR
  page[Page<br>keeps its trips] --> edge[Cloudflare<br>near the visitor]
  edge --> memory[Process memory<br>before Django]
  memory --> redis[(Redis)]
  redis --> work[Django<br>works it out]
  work -.-> services[(Routing,<br>weather)]
```

A question goes only as far right as it must. Each step keeps the answer: 5 minutes for "leave now", 10 for a later departure; routes stay in Redis for a week and forecasts for 30 minutes. Once both places are picked, the page plans the trip while the form is still being filled in. A new trip has its road on the map after half a second, while the truck routes and the weather are worked out. Without Redis the app works on, only slower.

The slider asks the server nothing: all 49 hours are on the graphics card.

## Edge cases

| Question | Choice |
| --- | --- |
| 34.9 mph, between "25-34" and "35-44" | Below 35 is Moderate. Nothing is rounded. |
| Rain of exactly 0.25, in two bands | The higher band. |
| Rain of exactly 1.00, snow of exactly 3.0 | Severe. No Travel starts above. |
| Load of exactly 40,000 lb | Not over 40,000. |
| Gusts | Shown, not scored. |
| Average risk | By miles, Low = 0 to No Travel = 4. |
| Any No Travel stretch | Behind every open route. |
| No open route | None is recommended. The first open departure in 24 hours is offered. |
| Truck router down, or a trip over 900 miles | Car routes, and the page says to check bridges and weight limits. |
| Too many lookups for the free weather service | A wider interval, and the page says so. |

"Strictly in order" has a cost: a slightly safer route wins even when it is much slower. The page states the extra time.

**Limits:** departures up to 10 days ahead; the empty truck counts as 33,000 lb; US rest rules in Canada too; a forecast is not a road report.

## Tests

176 backend, 26 frontend and 8 browser tests, with axe in both themes. They run offline on recorded answers of the real services.

```sh
cd backend && uv run pytest                                        # rules, routing, API, caches
cd frontend && npm ci && npm test                                  # the page
cd backend && uv run python -m tests.replay serve cheyenne-laramie # then, in frontend: npm run build && npm run e2e
```

Hosting and settings: [HOSTING.md](HOSTING.md).

Routes: [Valhalla](https://valhalla.openstreetmap.de) by FOSSGIS and [OSRM](https://project-osrm.org). Forecasts: [Open-Meteo](https://open-meteo.com), CC BY 4.0. Places: [Photon](https://photon.komoot.io) and [Nominatim](https://nominatim.org). Tiles: [OpenFreeMap](https://openfreemap.org). Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.

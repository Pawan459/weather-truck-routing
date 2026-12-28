# Weather-aware truck routing

Compares three truck routes by the weather at each checkpoint **when the truck gets there**, and says which one to take and why.

**[Open the app](https://weather-truck-routing.pages.dev)** · **[Watch the walkthrough](https://weather-truck-routing.pages.dev/walkthrough.mp4)** (6 minutes, captions)

[![The app comparing three routes: the one to take and why, the map with weather shading, the 48-hour slider](docs/screenshot.png)](https://weather-truck-routing.pages.dev)

> [!NOTE]
> The hosted demo and the video on it are temporary: they go offline around **28 February 2027**, and everything on the servers is deleted. The code, the pictures and [the video as a download](https://github.com/Pawan459/weather-truck-routing/releases/tag/walkthrough) stay here, and one command runs the app on your machine.

| In short | |
| --- | --- |
| What it answers | Which of three routes to take, why, and what the weather is at each checkpoint on arrival |
| Built with | React 19, TypeScript and MapLibre. Django 6 and Redis. No API keys |
| Trip asked again | **0.08 ms** in Docker, **22 ms** over the internet |
| New trip | Road after **0.3 s**, whole plan after **8 s** (free routing services, one request a second) |
| Forecast slider | 60 frames a second, also on a phone with a processor 4 times slower |
| Tests | 176 backend, 26 frontend, 8 in the browser |

[Run it](#run-it) · [How a plan is made](#how-a-plan-is-made) · [Where the code is](#where-the-code-is) · [Speed](#speed) · [Edge cases](#edge-cases) · [Tests](#tests) · [Hosting](HOSTING.md)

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

## Where the code is

```mermaid
flowchart TB
  subgraph browser [frontend/src]
    app[App.tsx<br>usePlanner.ts] --> parts[components/<br>form, cards, slider]
    app --> map[map/<br>routes, heatmap on the graphics card]
  end
  subgraph server [backend]
    ready[config/ready.py<br>kept answers] --> api[planner/api.py<br>checks the question]
    api --> plan[planner/plan.py<br>the steps in order]
    plan --> domain[planner/domain/<br>the rules, no network]
    plan --> services[planner/services/<br>routing, weather, places]
  end
  app -- /api --> ready
```

| Question | File |
| --- | --- |
| Which risk is this wind, rain or snow? | [`domain/risk.py`](backend/planner/domain/risk.py) |
| Which route wins, and in what words? | [`domain/recommend.py`](backend/planner/domain/recommend.py) |
| When is the truck where, with rests? | [`domain/schedule.py`](backend/planner/domain/schedule.py) |
| How are three different routes found? | [`services/routing.py`](backend/planner/services/routing.py) |
| Which hour of the forecast counts? | [`services/weather.py`](backend/planner/services/weather.py) |
| Why is the slider smooth? | [`map/heatLayer.ts`](frontend/src/map/heatLayer.ts) |

## Speed

![Time to answer on a log scale: 6 µs from memory, 55 µs from Redis, 0.08 ms over HTTP, 19 ms before, half a second for the first road of a new trip, 4 to 10 s for its plan](docs/speed.svg)

| A trip asked again, over HTTP in Docker | Median | 99 of 100 under | Answers a second |
| --- | --- | --- | --- |
| One at a time | **0.08 ms** | 0.17 ms | 12,200 |
| 16 at once | **0.13 ms** | 1.2 ms | 68,700 |
| Before, one at a time | 19 ms | | |

Measured on 28 December 2026 on an M5 Pro in low-power mode, with [oha](https://github.com/hatoo/oha) inside the Docker network. With other work keeping the Mac busy: 0.12 ms, and 99 of 100 under 0.6 ms. Every answer names its source and time in the `Server-Timing` header.

```sh
# the same measurement on your machine, with the app running
docker run --rm --network weather-truck-routing_default ghcr.io/hatoo/oha --no-tui -z 5s -c 1 \
  -H 'Accept-Encoding: gzip' "http://app:8000/api/plan?from=Denver&from_at=39.739,-104.985&to=Boulder&to_at=40.015,-105.271&leave=now&load=42000&every=25&driver=solo"
```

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

## Sources

Routes: [Valhalla](https://valhalla.openstreetmap.de) by FOSSGIS and [OSRM](https://project-osrm.org). Forecasts: [Open-Meteo](https://open-meteo.com), CC BY 4.0. Places: [Photon](https://photon.komoot.io) and [Nominatim](https://nominatim.org). Tiles: [OpenFreeMap](https://openfreemap.org). Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.

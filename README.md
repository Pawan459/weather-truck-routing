# Weather-aware truck routing

Enter an origin, a destination, a departure time and a load weight. The app compares three
routes, checks the hourly forecast at the time the truck reaches each checkpoint, and says which
route to take and why.

![The app comparing three routes from Medford to Redding: the route to take and why on the left, the map with weather shading and the 48-hour slider on the right](docs/screenshot.png)

<details>
<summary>On a phone</summary>

<img src="docs/screenshot-phone.png" width="300" alt="The same trip on a phone: map, routes, slider and legend">

</details>

React 19, TypeScript and MapLibre on the front. Django 6 and Django REST Framework on the back.
Redis keeps what was looked up. There is no database, and no API keys are needed.

**Live:** https://weather-truck-routing-red.vercel.app

## Run it

With Docker, the whole app and its Redis:

```sh
docker compose up --build                      # http://127.0.0.1:8100
```

For development, with [uv](https://docs.astral.sh/uv/) and Node 26, in two terminals. Without
`REDIS_URL` the app keeps its cache in memory.

```sh
cd backend
DEBUG=1 uv run python manage.py runserver      # http://127.0.0.1:8000/api/health
```

```sh
cd frontend
npm ci
npm run dev                                    # http://127.0.0.1:5173
```

The trip is kept in the page address, so a reload plans it again and a link to it can be sent.
[HOSTING.md](HOSTING.md) says where it runs and why.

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
  valhalla[(Valhalla,<br>OSRM)] -.-> routes
  meteo[(Open-Meteo)] -.-> weather
```

`backend/planner/plan.py` is this flow. Read `make_plan` first.

1. **Three routes.** Valhalla's truck profile gets the truck's weight and a 65 mph top speed. It
   offers up to three routes, but some are near copies. If fewer than three mostly use different
   roads, the app finds highways to either side of the fastest route, sorts them by rough driving
   time, and asks for a route through each until it has three. No route may share more than half
   its miles with another, or 80% when the area has nothing better. A route the app adds must also
   take at most twice the fastest time and not double back. If only one or two roads exist, or a
   service was down, the app says so.
2. **Arrival times.** Each stretch of road keeps the routing service's own speed. A solo driver
   gets the US rest rules: 30 minutes after 8 hours of driving, and 10 hours after 11.
3. **Weather.** There is a checkpoint every 10, 25 or 50 miles. Each one uses the forecast for the
   hour the truck gets there. Wind comes from the nearest hour. Rain and snow come from the hour
   the truck is in, because Open-Meteo stamps those totals at the end of the hour.

   ![For a truck that arrives at 2:20 PM, wind comes from 2:00 PM and rain from the total stamped 3:00 PM](docs/forecast-hour.svg)
4. **Risk.** `domain/risk.py` holds the rules. A checkpoint is as risky as its worst condition.
   Only wind depends on the load.

   ![Wind bands for three loads. Over 30,000 lb No Travel starts at 45 mph, and over 40,000 lb Severe starts at 35 mph](docs/wind-bands.svg)
5. **Recommendation.** `domain/recommend.py` compares four preferences strictly in order: fewest
   Severe miles, fewest High miles, lowest average risk, shortest travel time.

The heatmap is a grid of forecasts along all three routes. The browser loads all 49 hours once, as
one stack of small images per layer on the graphics card. Moving the slider changes one number, so
nothing is fetched or parsed while dragging. See `frontend/src/map/heatLayer.ts`.

## Edge cases and what we chose

| Question | Choice |
| --- | --- |
| Wind of 34.9 mph, between "25-34" and "35-44" | Not rounded. Below 35 is Moderate. |
| Rain of exactly 0.25, on the edge of two bands | The higher band. |
| Rain of exactly 1.00 or snow of exactly 3.0 | Severe, because the table says No Travel is above it. |
| Load of exactly 40,000 lb | Not over 40,000. |
| Wind or gusts | Sustained wind is scored. Gusts are shown but not scored. |
| How many miles a checkpoint stands for | The road halfway to its neighbours, so the miles add up. |
| Average risk | Weighted by miles, from Low = 0 to No Travel = 4. |
| Nearly equal routes | Values are rounded to 0.1 mile, 0.01 risk and 1 minute before they are compared. |
| A route with any No Travel stretch | Ranked behind every open route. |
| An outside service fails | Truck routes fall back to car routes, with a notice. What was found during an outage is kept for 5 minutes, not a week. |
| Every route has No Travel | Nothing is recommended. The page offers the first open departure in the next 24 hours, if there is one. |

"Strictly in order" has a cost: a route with slightly lower average risk wins even if it is much
slower. The page states the extra time, so a dispatcher can disagree.

## Why it answers fast

```mermaid
flowchart LR
  page["Page<br>keeps its trips"] --> edge["CDN<br>near the visitor"]
  edge --> memory["Process memory<br>before Django"]
  memory --> redis[("Redis<br>shared")]
  redis --> work["Django<br>works it out"]
  work -.-> services[("Routing and<br>weather services")]
```

A question goes only as far right as it has to, and each step keeps the answer for the next one.

- **Trips are asked by address** (`GET /api/plan?from=...`), so every cache on the way can hold them.
- **Finished answers are kept whole**, already compressed, in front of Django
  (`backend/config/ready.py`). Plans hold for 10 minutes, or 5 when they leave now.
- **Redis holds what costs the most:** routes for a week, forecasts for 30 minutes. It also books
  the turns at the routing services, so several processes together still keep to one request a
  second. If Redis is away, the app goes on without it.
- **The page starts early.** Once both places are picked it plans the trip in the background, so the
  wait passes while the rest of the form is filled in.

Every answer says how it was made and what that took, in its `Server-Timing` header.

## Benchmarks

A trip that was asked before, in Docker on a Mac with an M5 Pro in low-power mode, 28 December 2026:

@@FAST@@

The time over the internet comes on top: about @@EDGE@@ from India to the nearest CDN location on an open
connection. A trip nobody asked before has to wait for the free services. Measured on 27 December on
the same Mac, busy with other work:

![Where the first plan's time goes, for three trips. Most of it is waiting for the free routing services](docs/benchmark.svg)

| Trip | First plan | Routing | Pause | Weather | Our code | Heatmap |
| --- | --- | --- | --- | --- | --- | --- |
| Medford to Redding, 150 miles | 8.7 s | 3.7 s | 4.0 s | 0.7 s | 0.3 s | 1.7 s |
| Denver to Salt Lake City, 526 miles | 6.2 s | 2.8 s | 0.7 s | 1.0 s | 1.8 s | 1.6 s |
| Chicago to Dallas, 961 miles | 12.0 s | 5.4 s | 1.8 s | 1.2 s | 3.7 s | 2.5 s |

The free routing servers allow one request a second, which is the pause. The short trip waits
longest there, because it needed the most detours to find three different routes. Run it yourself
with `cd backend && uv run python -m tests.benchmark`.

| Smoothness in Chrome, 1440 x 900 | Frames | Median | Slowest | Over 20 ms |
| --- | --- | --- | --- | --- |
| Dragging the slider for 4 s | 242 | 16.7 ms | 18.0 ms | 0 |
| Playing the forecast for 12 s | 724 | 16.7 ms | 17.8 ms | 0 |

One frame at 60 a second is 16.7 ms. An earlier 4 s of playing had 6 frames over 20 ms, the slowest
640 ms, while other programs were using the processor.

| Load | Result |
| --- | --- |
| First screen, compressed | 129 kB: page, styles and font. The map follows with 454 kB. |
| Memory after a coast-to-coast trip | About 100 MB |
| Health check while 8 slow trips are planned | 0.01 s. It was 53 s before trips were limited to 5 at once. |

## Limits

- Hourly forecasts end after 16 days, so departures can be at most 10 days ahead.
- The truck router takes trips up to about 900 miles in a straight line. Longer trips use a car
  router, and the page then says to check bridge heights and weight limits.
- The truck router uses total weight. The app assumes 33,000 lb for the empty truck.
- Long trips at 10 mile spacing need more lookups than the free weather service allows. The app
  then uses 25 or 50 miles and says so.
- A forecast is a grid value, not a roadside reading. This is not dispatch advice.
- Local rest rules in Canada differ from the US rules used here.

## Tests

```sh
cd backend && uv run pytest && uv run ruff check .
cd ../frontend && npm test && npm run lint
```

The backend tests run offline. `tests/recordings` holds real answers from the services for one
trip, so the whole flow is tested without the network.

The browser tests use the same recording. They cover the main trip on a desktop and a phone size,
check accessibility with axe in both themes, and check that moving the slider sends no requests.

```sh
cd frontend && npm run build && npx playwright install chromium
cd ../backend && uv run python -m tests.replay serve cheyenne-laramie
cd ../frontend && npm run e2e                  # in another terminal
```

## Settings

All are optional environment variables.

| Name | Use |
| --- | --- |
| `REDIS_URL` | The shared cache. Without it each process keeps its own. |
| `ALLOWED_HOSTS` | Host names to answer, separated by commas. Vercel's are added for you. |
| `SECRET_KEY` | Random at each start if missing. The app stores and signs nothing. |
| `DEBUG` | `1` for development. |
| `API_RATE_LIMIT` | Requests per visitor, `120/min` by default. Trips also have a fixed limit of 30 a minute. |
| `CLIENT_ID` | How the app names itself to the services below. |
| `OPEN_METEO_URL`, `OPEN_METEO_KEY` | For a paid Open-Meteo plan. |

## Services and credit

| Service | Used for | Its rules, and how the app keeps them |
| --- | --- | --- |
| [Valhalla](https://valhalla.openstreetmap.de) by FOSSGIS | Truck routes | One request a second. Requests are spaced out and routes cached for a week. |
| [OSRM](https://project-osrm.org) demo server | Long trips, sorting detours | One request a second. Same spacing and cache. |
| [Open-Meteo](https://open-meteo.com) | Forecasts, CC BY 4.0 | Free for non-commercial use, 600 places a minute and 10,000 a day. Forecasts are cached for 30 minutes. |
| [Photon](https://photon.komoot.io) | Place suggestions | Fair use. The page waits for a pause in typing. |
| [Nominatim](https://nominatim.org) | Backup for submitted names | One request a second, never while typing. |
| [OpenFreeMap](https://openfreemap.org) | Map tiles | Free, with credit. |

Map and route data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.

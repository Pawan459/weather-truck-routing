# Weather-aware truck routing

Enter an origin, a destination, a departure time and a load weight. The app compares three
routes, checks the hourly forecast at the time the truck reaches each checkpoint, and says which
route to take and why.

![The app comparing three routes from Dallas to Little Rock](docs/screenshot.png)

React 19, TypeScript and MapLibre on the front. Django 6 and Django REST Framework on the back.
There is no database, and no API keys are needed.

## Run it

You need [uv](https://docs.astral.sh/uv/) and Node 26. Use two terminals.

```sh
cd backend
DEBUG=1 uv run python manage.py runserver      # http://127.0.0.1:8000/api/health
```

```sh
cd frontend
npm ci
npm run dev                                    # http://127.0.0.1:5173
```

Or run the production build, with Django serving the React app:

```sh
./build.sh
cd backend && .venv/bin/gunicorn config.wsgi   # http://127.0.0.1:8000
```

The trip is kept in the page address, so a reload plans it again and a link to it can be sent.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Pawan459/weather-truck-routing)

`render.yaml` holds the whole setup, on the free plan. [HOSTING.md](HOSTING.md) has the details.

## How a plan is made

`backend/planner/plan.py` is the main flow. Read `make_plan` first.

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
4. **Risk.** `domain/risk.py` holds the rules. A checkpoint is as risky as its worst condition.
5. **Recommendation.** `domain/recommend.py` compares our four preferences strictly in
   order.

The heatmap is a grid of forecasts along all three routes. The browser loads all 49 hours once, as
one stack of small images per layer on the graphics card. Moving the slider changes one number, so nothing
is fetched or parsed while dragging. See `frontend/src/map/heatLayer.ts`.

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
| An outside service fails | Truck routes fall back to car routes, with a notice. What was found during an outage is kept for 5 minutes, not a day. |
| Every route has No Travel | Nothing is recommended. The page offers the first open departure in the next 24 hours, if there is one. |

"Strictly in order" has a cost: a route with slightly lower average risk wins even if it is much
slower. The page states the extra time, so a dispatcher can disagree.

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
| `ALLOWED_HOSTS` | Host names to answer, separated by commas. Render's is added for you. |
| `SECRET_KEY` | Random at each start if missing. The app stores and signs nothing. |
| `PORT` | `8000` by default. |
| `DEBUG` | `1` for development. |
| `API_RATE_LIMIT` | Requests per visitor, `120/min` by default. Trips also have a fixed limit of 30 a minute. |
| `CLIENT_ID` | How the app names itself to the services below. |
| `OPEN_METEO_URL`, `OPEN_METEO_KEY` | For a paid Open-Meteo plan. |

## Services and credit

| Service | Used for | Its rules, and how the app keeps them |
| --- | --- | --- |
| [Valhalla](https://valhalla.openstreetmap.de) by FOSSGIS | Truck routes | One request a second. Requests are spaced out and routes cached for a day. |
| [OSRM](https://project-osrm.org) demo server | Long trips, sorting detours | One request a second. Same spacing and cache. |
| [Open-Meteo](https://open-meteo.com) | Forecasts, CC BY 4.0 | Free for non-commercial use, 600 places a minute and 10,000 a day. Forecasts are cached for 30 minutes. |
| [Photon](https://photon.komoot.io) | Place suggestions | Fair use. The page waits for a pause in typing. |
| [Nominatim](https://nominatim.org) | Backup for submitted names | One request a second, never while typing. |
| [OpenFreeMap](https://openfreemap.org) | Map tiles | Free, with credit. |

Map and route data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.

# Hosting

Free, without a card, so it cannot send a bill. The demo is temporary: around 28 February 2027 the page, the API, the Worker and the database are deleted. After that these steps bring it up again on your own accounts.

```mermaid
flowchart LR
  visitor([Visitor]) --> pages["Cloudflare Pages<br>page, kept answers"]
  pages -- new question --> api["Render, Frankfurt<br>Django in Docker"]
  api --> redis[("Upstash Redis<br>Frankfurt")]
  api -- routes --> routing[(Valhalla, OSRM)]
  api -- weather, places --> worker["Cloudflare Worker<br>way out, timer"]
  worker -.-> meteo[(Open-Meteo, Photon)]
  worker -. keeps awake .-> api
```

| To the nearest city, an open connection | Median |
| --- | --- |
| A trip somebody asked in the last minutes | **21 ms**, all of it the way there and back |
| The same through `workers.dev`, which was answered in Paris | 500 ms and more |

| Part | Free allowance | At the limit |
| --- | --- | --- |
| [Cloudflare](edge/worker.js), Pages and Worker | 100,000 requests a day; the page itself does not count | Refuses until midnight UTC |
| [Render](render.yaml), 0.1 CPU, 512 MB | 750 hours a month | Stops until next month |
| Upstash Redis, 250 MB | 500,000 commands a month | The app goes on without Redis |

- Render sleeps after 15 quiet minutes. The timer wakes it every 10 minutes, from January only from 13:00 to 24:00 UTC so that the free hours last. Outside that time the first new trip can take a minute longer.
- Render's outgoing address is shared, and others use up Open-Meteo's daily allowance for it. Weather and place lookups therefore go out through the Worker.
- Only Cloudflare can reach the API: both know `EDGE_KEY`.

## Deploy

1. Render: New > Blueprint > this repository. Fill in `REDIS_URL`, `EDGE_KEY` (any long secret) and `EDGE_URL` (step 2).
2. Put the address Render gives into `edge/wrangler.jsonc`, and the Worker's address into Render as `EDGE_URL`.
3. Once: `npx wrangler pages project create weather-truck-routing`, then `npx wrangler pages secret put` for `API` (Render's address) and `EDGE_KEY`, and `npx wrangler secret put EDGE_KEY` in `edge/`.
4. `edge/deploy.sh`

## Settings

| Name | Use |
| --- | --- |
| `REDIS_URL` | The shared cache. Without it each process keeps its own. |
| `EDGE_KEY`, `EDGE_URL` | The secret shared with Cloudflare, and the Worker's address. Leave empty without a Worker. |
| `ALLOWED_HOSTS` | Host names to answer, separated by commas. |
| `API_RATE_LIMIT` | Requests per visitor, `120/min`. Trips also have a limit of 60 a minute. |
| `CLIENT_ID` | How the app names itself to the free services. |
| `OPEN_METEO_URL`, `OPEN_METEO_KEY` | For a paid Open-Meteo plan. |
| `DEBUG` | `1` for development. |

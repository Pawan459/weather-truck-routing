# Hosting

Free, without a card, so it cannot send a bill.

```mermaid
flowchart LR
  visitor([Visitor]) --> worker["Cloudflare Worker<br>page, kept answers"]
  worker -- new question --> api["Render, Frankfurt<br>Django in Docker"]
  api --> redis[("Upstash Redis<br>Frankfurt")]
  api -- routes --> routing[(Valhalla, OSRM)]
  api -- weather, places --> worker
  worker -.-> meteo[(Open-Meteo, Photon)]
```

| Part | Free allowance | At the limit |
| --- | --- | --- |
| [Cloudflare Worker](edge/worker.js) | 100,000 requests a day | Refuses until midnight UTC |
| [Render](render.yaml), 0.1 CPU, 512 MB | 750 hours a month | Stops until next month |
| Upstash Redis, 250 MB | 500,000 commands a month | The app goes on without Redis |

- Render sleeps after 15 quiet minutes. The Worker wakes it every 10 minutes, 20 hours a day: about 620 of the 750 hours. From 04:00 to 08:00 UTC the first new trip can take a minute longer.
- Render's outgoing address is shared, and others use up Open-Meteo's daily allowance for it. Weather and place lookups therefore go out through the Worker.
- Only the Worker can reach the API: both know `EDGE_KEY`.

## Deploy

1. Render: New > Blueprint > this repository. Fill in `REDIS_URL` and `EDGE_KEY` (any long secret).
2. Put the address Render gives into `edge/wrangler.jsonc`, then:

   ```sh
   (cd frontend && npm ci && npm run build)
   cd edge && npx wrangler deploy && npx wrangler secret put EDGE_KEY
   ```

## Settings

| Name | Use |
| --- | --- |
| `REDIS_URL` | The shared cache. Without it each process keeps its own. |
| `EDGE_KEY`, `EDGE_URL` | The Worker's secret and address. Leave empty without a Worker. |
| `ALLOWED_HOSTS` | Host names to answer, separated by commas. |
| `API_RATE_LIMIT` | Requests per visitor, `120/min`. Trips also have a limit of 30 a minute. |
| `CLIENT_ID` | How the app names itself to the free services. |
| `OPEN_METEO_URL`, `OPEN_METEO_KEY` | For a paid Open-Meteo plan. |
| `DEBUG` | `1` for development. |

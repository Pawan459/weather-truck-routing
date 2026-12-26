# Hosting

The app is one container. Django serves the API and the built React app on one address, so there
is one thing to deploy and no cross-origin setup. It needs no database, keys or secrets.

## Options

Checked against each host's own documentation on 22 December 2026.

| | Render, free | Vercel, Hobby | Google Cloud Run |
| --- | --- | --- | --- |
| Fits this repository | As it is: `Dockerfile` and `render.yaml` | Needs work: two services and routing between them | As it is: `Dockerfile` |
| Size | 0.1 CPU, 512 MB | 1 vCPU, 2 GB | You choose |
| When idle | Sleeps after 15 minutes, then takes about a minute to wake | Starts on demand | Starts on demand |
| Free allowance | 750 hours a month | 4 CPU hours a month | 180,000 vCPU seconds a month |
| Cost risk | Stops at the limit | Stops at the limit | Usage above the free allowance is billed |
| Cache of routes and weather | One process, so it is shared | Each running copy has its own | Same, unless limited to one copy |

**Recommended: Render.** It runs this repository without changes and cannot send a bill. The one
drawback is the slow first load after a quiet spell. Open the page a minute before showing it.

Not suitable: PythonAnywhere's free accounts can only reach sites on its own allowlist.

## Deploy to Render

1. Open <https://render.com/deploy?repo=https://github.com/Pawan459/weather-truck-routing> and sign in.
   Render reads `render.yaml` from this repository, so nothing has to be filled in.
2. Check that the plan is **Free** and confirm. The build takes a few minutes.
3. When it is live, open `/api/health`, which answers `{"status":"ok"}`. Then plan a trip.

Optional: set `CLIENT_ID` to the app's address, so the map services know who is calling.

## If the weather service says it is busy

Open-Meteo limits free use by address, and Render's outgoing addresses are shared by all services
in a region. Another app may have used the allowance. The page waits and tries again when the
limit is only for the minute. If it keeps failing, deploy to another Render region, or set
`OPEN_METEO_URL` and `OPEN_METEO_KEY` for a paid plan.

## Expected speed

Measured in a local container held to Render's free size, 0.1 CPU and 512 MB, not on Render
itself. Denver to Salt Lake City took 7.4 seconds the first time and 0.7 seconds from the cache.
New York to Los Angeles took 23.5 seconds the first time. The app then held 213 MB of memory.

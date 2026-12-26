# Hosting

The app is one process. Django serves the API and the built React app on one address, so there
is one thing to deploy and no cross-origin setup. It needs no database, keys or secrets.

## Options

Checked against each host's own documentation on 22 December 2026.

| | Render, free | Vercel, Hobby | Google Cloud Run |
| --- | --- | --- | --- |
| Fits this repository | As it is: `render.yaml` and `build.sh` | Needs work: two services and routing between them | Needs a container image |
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
4. Check that the visitor limit holds. This sends 31 empty trips, each with a made-up address.
   The last answer must be 429. If it is 400, Render has changed its proxies: correct
   `TRUSTED_PROXIES` in `backend/config/settings.py`.

   ```sh
   for i in $(seq 31); do curl -s -o /dev/null -w '%{http_code}\n' -X POST \
     -H "X-Forwarded-For: 192.0.2.$i" https://YOUR-APP.onrender.com/api/plan; done | tail -1
   ```

Optional: set `CLIENT_ID` to the app's address, so the map services know who is calling.

## If the weather service says it is busy

Open-Meteo limits free use by address, and Render's outgoing addresses are shared by all services
in a region. Another app may have used the allowance. The page waits and tries again when the
limit is only for the minute. If it keeps failing, deploy to another Render region, or set
`OPEN_METEO_URL` and `OPEN_METEO_KEY` for a paid plan.

## Expected speed

Measured on 26 December 2026 on a Mac with an M5 Pro, not on Render, whose free plan is slower.

| Trip | First plan | Same trip again | Heatmap |
| --- | --- | --- | --- |
| Dallas to Little Rock | 6.1 s | 0.2 s | 0.9 s |
| Los Angeles to New York | 22.3 s | not measured | 5.3 s |

Most of the first plan is waiting: the free routing servers allow one request a second. After these
trips the app held about 100 MB of memory.

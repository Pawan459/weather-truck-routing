#!/usr/bin/env sh
# Puts the page and worker.js on Cloudflare Pages, then the Worker with the timer. Needs Node 26 and
# CLOUDFLARE_API_TOKEN (Pages: Edit, Workers Scripts: Edit). A file named as argument goes online too.
set -eu
cd "$(dirname "$0")/.."
(cd frontend && npm run build)
[ $# = 0 ] || cp "$1" frontend/dist/
site=$(mktemp -d)
cp -R frontend/dist/. "$site"
cp edge/worker.js "$site/_worker.js"
echo '{ "version": 1, "include": ["/api/*", "/walkthrough.mp4"], "exclude": [] }' >"$site/_routes.json"
npx -y wrangler@4 pages deploy "$site" --project-name weather-truck-routing --branch main --commit-dirty=true
(cd edge && npx -y wrangler@4 deploy)
rm -r "$site"

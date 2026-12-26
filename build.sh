#!/usr/bin/env sh
# Builds the React app and installs the API, which then serves both. Needs uv and Node 26.
set -eu
cd "$(dirname "$0")"
(cd frontend && npm ci --include=dev --no-audit --no-fund && npm run build)
(cd backend && uv sync --frozen --no-dev)
# Compressed once here, so the server does not spend its small CPU on it at every visit.
(cd backend && .venv/bin/python -m whitenoise.compress --quiet ../frontend/dist)

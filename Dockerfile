# Build the React app, then serve it and the API from one small Python image.
FROM node:26-trixie-slim AS frontend
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json frontend/.npmrc ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM ghcr.io/astral-sh/uv:python3.15-trixie-slim
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-cache
RUN useradd --system app
# Owned by app, because a file that only its owner can read keeps that mode in the image.
COPY --chown=app backend/config ./config
COPY --chown=app backend/planner ./planner
COPY --chown=app --from=frontend /app/dist /app/frontend/dist
RUN .venv/bin/python -m whitenoise.compress --quiet /app/frontend/dist
USER app
ENV GRANIAN_PORT=8000
EXPOSE 8000
CMD [".venv/bin/granian", "--interface", "wsgi", "--host", "0.0.0.0", "--blocking-threads", "16", "config.wsgi:application"]

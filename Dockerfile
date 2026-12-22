# Build the React app, then serve it and the API from one small Python image.
FROM node:26-trixie-slim AS frontend
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json frontend/.npmrc ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM ghcr.io/astral-sh/uv:python3.14-trixie-slim
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-cache
COPY backend/config ./config
COPY backend/planner ./planner
COPY backend/gunicorn.conf.py ./
COPY --from=frontend /app/dist /app/frontend/dist
RUN useradd --system app
USER app
ENV PORT=8000
EXPOSE 8000
CMD [".venv/bin/gunicorn", "config.wsgi"]

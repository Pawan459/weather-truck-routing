"""Settings come from environment variables. The app keeps no data, so there is no database."""

import os
import secrets
import zoneinfo
from pathlib import Path

from django.utils.csp import CSP

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIST = BASE_DIR.parent / "frontend" / "dist"

DEBUG = os.environ.get("DEBUG", "0") == "1"
# Nothing here is signed or stored, so a fresh key at every start is safe.
SECRET_KEY = os.environ.get("SECRET_KEY") or secrets.token_urlsafe(50)

ALLOWED_HOSTS = [
    host for host in os.environ.get("ALLOWED_HOSTS", "localhost,127.0.0.1").split(",") if host
]
TRUSTED_PROXIES = 0
# Render sets this to the service's public address.
if host := os.environ.get("RENDER_EXTERNAL_HOSTNAME"):
    ALLOWED_HOSTS.append(host)
# With a key, only the edge Worker that knows it is answered, and it says who the visitor is.
if EDGE_KEY := os.environ.get("EDGE_KEY", ""):
    TRUSTED_PROXIES = 1
# The Worker's own address, when weather and place lookups have to go out through it.
EDGE_URL = os.environ.get("EDGE_URL", "")

INSTALLED_APPS = ["rest_framework", "planner"]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.csp.ContentSecurityPolicyMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.middleware.common.CommonMiddleware",
]
# The page may load only its own files and the map's tiles.
SECURE_CSP = {
    "default-src": [CSP.SELF],
    "connect-src": [CSP.SELF, "https://tiles.openfreemap.org"],
    "img-src": [CSP.SELF, "data:", "blob:"],
    "base-uri": [CSP.NONE],
    "form-action": [CSP.NONE],
    "frame-ancestors": [CSP.NONE],
}
ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
DATABASES = {}
TIME_ZONE = "UTC"
# Use the pinned tzdata package, not the host's copy: 2026 brought new rules for Alberta,
# British Columbia and the Northwest Territories that older systems do not have.
zoneinfo.reset_tzpath(to=[])

# The built React app is served from the site root by WhiteNoise.
WHITENOISE_ROOT = FRONTEND_DIST if FRONTEND_DIST.is_dir() else None
WHITENOISE_INDEX_FILE = True
STATIC_URL = "static/"


def WHITENOISE_IMMUTABLE_FILE_TEST(path, url):  # noqa: N802 - name fixed by WhiteNoise
    """Vite puts a content hash in every file name under /assets, so those never change."""
    return url.startswith("/assets/")


# With Redis, what one process looked up is there for all of them and survives a restart.
# Without it, each process keeps its own.
REDIS_URL = os.environ.get("REDIS_URL", "")
_SHARED = {
    "BACKEND": "config.shared_cache.SharedCache",
    "LOCATION": REDIS_URL,
    "KEY_PREFIX": "wtr2",  # another number when what is kept changes its shape
    "OPTIONS": {
        "serializer": "config.shared_cache.Packed",
        "socket_connect_timeout": 1,
        "socket_timeout": 2,
    },
}
_OWN = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "OPTIONS": {"MAX_ENTRIES": 10_000},
    },
    # Three routes across the country take a few megabytes, so only the latest trips are kept.
    "routes": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "routes",
        "OPTIONS": {"MAX_ENTRIES": 40},
    },
}
CACHES = {"default": _SHARED, "routes": _SHARED} if REDIS_URL else _OWN

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "EXCEPTION_HANDLER": "planner.api.on_error",
    # Protects the shared free allowance of the services behind this API.
    "DEFAULT_THROTTLE_CLASSES": [
        "rest_framework.throttling.AnonRateThrottle",
        "rest_framework.throttling.ScopedRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "anon": os.environ.get("API_RATE_LIMIT", "120/min"),
        "trip": "60/min",
    },
    "NUM_PROXIES": TRUSTED_PROXIES,
}

# The free services ask callers to say who they are.
CLIENT_ID = os.environ.get("CLIENT_ID", "weather-truck-routing-demo")
# Point these at a paid Open-Meteo plan if the free allowance is not enough.
OPEN_METEO_URL = os.environ.get("OPEN_METEO_URL", "https://api.open-meteo.com/v1/forecast")
OPEN_METEO_KEY = os.environ.get("OPEN_METEO_KEY", "")

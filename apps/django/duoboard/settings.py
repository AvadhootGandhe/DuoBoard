import os
import secrets
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit


BASE_DIR = Path(__file__).resolve().parent.parent
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", secrets.token_urlsafe(32))
DEBUG = os.environ.get("DJANGO_DEBUG", "false").lower() == "true"
ALLOWED_HOSTS = [
    host.strip()
    for host in os.environ.get("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1,testserver").split(",")
    if host.strip()
]
_origin_parts = urlsplit(os.environ.get("APP_ORIGIN", "http://localhost:5173"))
APP_ORIGIN = urlunsplit((_origin_parts.scheme, _origin_parts.netloc, "", "", ""))
DB_PATH = os.environ.get("DB_PATH", str(BASE_DIR.parent.parent / ".data" / "duoboard.sqlite3"))
if DB_PATH != ":memory:":
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "channels",
    "duoboard.apps.DuoboardConfig",
]
MIDDLEWARE = [
    "duoboard.observability.RequestObservabilityMiddleware",
    "duoboard.middleware.SecurityHeadersMiddleware",
]
ROOT_URLCONF = "duoboard.urls"
ASGI_APPLICATION = "duoboard.asgi.application"
WSGI_APPLICATION = "duoboard.wsgi.application"
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DB_PATH,
        "OPTIONS": {"timeout": 5},
    }
}
CHANNEL_LAYERS = {
    "default": {"BACKEND": "channels.layers.InMemoryChannelLayer"},
}
REDIS_URL = os.environ.get("REDIS_URL", "redis://127.0.0.1:6379/0")
CACHE_TTL_SECONDS = max(1, int(os.environ.get("CACHE_TTL_SECONDS", "300")))
CACHES = {
    "default": {
        "BACKEND": "django_redis.cache.RedisCache",
        "LOCATION": REDIS_URL,
        "TIMEOUT": CACHE_TTL_SECONDS,
        "OPTIONS": {
            "CLIENT_CLASS": "django_redis.client.DefaultClient",
            "SOCKET_CONNECT_TIMEOUT": 0.2,
            "SOCKET_TIMEOUT": 0.2,
            "RETRY_ON_TIMEOUT": True,
            "IGNORE_EXCEPTIONS": False,
        },
    }
}
BOARD_SNAPSHOT_INTERVAL = max(1, int(os.environ.get("BOARD_SNAPSHOT_INTERVAL", "20")))
SENTRY_DSN = os.environ.get("SENTRY_DSN", "")
OTEL_EXPORTER_OTLP_ENDPOINT = os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT", "")
OTEL_SERVICE_NAME = os.environ.get("OTEL_SERVICE_NAME", "duoboard-backend")
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
TIME_ZONE = "UTC"
APPEND_SLASH = False
DATA_UPLOAD_MAX_MEMORY_SIZE = 256 * 1024
FILE_UPLOAD_MAX_MEMORY_SIZE = 256 * 1024
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "json": {"()": "duoboard.observability.JsonLogFormatter"},
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "stream": sys.stdout, "formatter": "json"},
    },
    "root": {"handlers": ["console"], "level": os.environ.get("LOG_LEVEL", "INFO")},
    "loggers": {
        "django": {"handlers": ["console"], "level": "INFO", "propagate": False},
    },
}

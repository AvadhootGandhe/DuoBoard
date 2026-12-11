# DuoBoard Django backend

This package is a self-contained Django REST and Channels backend. It does not serve the browser app; use the existing Vite dev server for the frontend.

## Local setup

```sh
cd apps/django
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python manage.py migrate
```

For HTTP-only development:

```sh
python manage.py runserver 127.0.0.1:3000
```

For HTTP and WebSockets through the existing Vite `/api` and `/ws` dev proxy:

```sh
daphne -b 127.0.0.1 -p 3000 duoboard.asgi:application
```

The SQLite database is stored at `.data/duoboard.sqlite3` by default, so migrations and runtime processes share board state. Set `DB_PATH` to override the database file location. Set `APP_ORIGIN` to the exact browser origin when it differs from `http://localhost:5173`.

The default in-memory Channels layer and SQLite storage are intended for a single local process. Room documents and bearer-token seats disappear when the process stops unless restored from persistent SQLite storage.

## Checks

```sh
python manage.py check
python manage.py migrate
python manage.py test
```

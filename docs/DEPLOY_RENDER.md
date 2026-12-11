# Deploy DuoBoard on Render and Vercel

This guide deploys the Django backend to Render and the Vite frontend to
Vercel:

```text
Browser ── HTTPS ──> Vercel (Vite frontend)
   ├── HTTPS API ──> Render Web Service (Django / Daphne)
   └── WSS ────────> Render Web Service (Django Channels)
```

The frontend and backend have different URLs. Vercel builds the frontend with
the Render backend URL, and the backend is configured to trust the Vercel
frontend origin. The backend uses one instance because both SQLite and the
in-memory Channels layer are intended for a single process.

## Before you begin

- A Render account and a Render web-service plan.
- A Vercel account connected to this GitHub repository.
- Optional: a custom domain and a Supabase project if you want account
  sign-in. Accounts are not required to use boards.

Render's plans and prices can change; check the current cost before creating
the backend service. Do not scale it to multiple instances.

## 1. Create the Django backend

In the Render Dashboard, choose **New → Web Service**, connect this repository,
and configure:

| Setting | Value |
| --- | --- |
| Name | `duoboard-api` (or your preferred name) |
| Language / Runtime | Python |
| Branch | The branch you deploy |
| Root Directory | `apps/django` |
| Build Command | `pip install -r requirements.txt` |
| Start Command | `python manage.py migrate --noinput && daphne -b 0.0.0.0 -p $PORT duoboard.asgi:application` |
| Health Check Path | `/healthz` |
| Instance count | `1` |

Use Python 3.12, matching the version used for local development. Set
`PYTHON_VERSION` to a currently supported Python 3.12 patch version if Render
does not select Python 3.12 by default. In the service's **Environment**
settings, add:

| Variable | Value |
| --- | --- |
| `DJANGO_DEBUG` | `false` |
| `DJANGO_SECRET_KEY` | Generate a unique secret; keep it private |
| `DJANGO_ALLOWED_HOSTS` | The backend hostname only, e.g. `duoboard-api.onrender.com` |
| `APP_ORIGIN` | The Vercel frontend origin, e.g. `https://duoboard.vercel.app` |
| `LOG_LEVEL` | `INFO` |

Do not include a scheme or path in `DJANGO_ALLOWED_HOSTS`. Set `APP_ORIGIN`
after creating the Vercel project: it must include `https://` and match the
browser's production frontend origin exactly, with no trailing slash. If you
use a custom domain, use the final canonical frontend domain here.

Board state is always kept in process memory only. Data is lost when the
backend restarts or Render replaces the instance. Remove any old `DB_PATH`
environment variable from the service. Keep the service at one instance; do
not enable horizontal scaling or multiple workers.

Create the service and wait for its first deploy to finish. Copy its public
base URL, for example `https://duoboard-api.onrender.com`; this is the backend
URL used in the next step.

## 2. Deploy the frontend to Vercel

In Vercel, choose **Add New → Project**, import this repository, and configure
the project:

| Setting | Value |
| --- | --- |
| Framework Preset | Vite |
| Root Directory | `.` (repository root) |

The repository's [`vercel.json`](../vercel.json) already specifies the install
and build commands, output directory, and SPA route rewrite. Add this
environment variable in the Vercel project's **Settings → Environment
Variables** for the **Production** environment, using the Render backend URL
from step 1 (no trailing slash):

| Variable | Value |
| --- | --- |
| `VITE_DUOBOARD_BACKEND_URL` | `https://duoboard-api.onrender.com` |

Vite embeds this value in the frontend during the build. Save the variable and
deploy (or redeploy) the Production branch so the build includes it.

Do not add a `DB_PATH`, disk, or storage environment variable to Vercel. The
Vercel project is only the frontend; board state is held by the single Render
backend process and disappears when that process restarts. Redeploy Vercel
after changing `VITE_DUOBOARD_BACKEND_URL` because Vite embeds environment
values at build time.

The Vercel rewrite in `vercel.json` sends client-side board routes such as
`/b/<room-id>` to `index.html`. Do not add proxy rules for `/api` or `/ws`: the
frontend connects directly to the Render backend, including for WebSockets.

After the first Vercel Production deployment, copy its public origin, for
example `https://duoboard.vercel.app`. In the Render backend service's
**Environment** settings, set `APP_ORIGIN` to this exact origin and redeploy
the backend. With the current single-origin backend configuration, Vercel
Preview deployments on different URLs are not supported; use the Production
deployment for normal testing.

## 3. Optional configuration

### Custom domains

Add your custom domain to the Vercel project and follow Vercel's DNS
instructions. Set the final `https://` frontend origin in the Render backend's
`APP_ORIGIN`, then redeploy the backend. Update Supabase redirect URLs too if
you enable accounts. The backend's `DJANGO_ALLOWED_HOSTS` should contain its
Render hostname and any custom backend hostname you configure, comma-separated.

### Supabase accounts

To enable optional signup/sign-in, set these variables in the **Vercel project**:

```text
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-or-publishable-key
```

Then run [`../supabase/profiles.sql`](../supabase/profiles.sql) in the
Supabase SQL Editor and add the Vercel frontend origin to Supabase Auth's site
URL and allowed redirect URLs. These `VITE_` values are included in browser
code. Never use a Supabase `service_role` key in the frontend.

## 4. Verify the deployment

1. Open the Vercel Production URL and create a board.
2. Open the board link in a second browser or private window and confirm both
   participants can see changes in real time.
3. Check `https://YOUR-BACKEND-URL/healthz`; it should return `{"ok": true}`.
4. Inspect the Render service logs if the frontend cannot reach the API or
   establish a WebSocket connection.

Render supports WebSockets on web services. The browser connects to the
backend's `wss://` URL when the Vercel frontend is served over HTTPS. Confirm
that `APP_ORIGIN` exactly matches the Vercel Production origin; a mismatch is
rejected by the backend's HTTP and WebSocket origin checks.

## Data, availability, and updates

- SQLite is in-memory, and no board history is written to persistent storage.
- The in-memory Channels layer requires one backend process. Do not increase
  the instance count or run multiple Daphne workers.
- A backend redeploy or instance replacement deletes active board state and
  interrupts active WebSocket sessions.
- Push changes to the connected branch to deploy. For frontend environment
  changes, trigger a new Vercel deployment so Vite embeds the updated values.
- Monitor the backend logs in the Render Dashboard.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Backend health check fails | Remove any legacy `DB_PATH` variable and inspect the deploy and runtime logs for migration errors. |
| API requests return `403` | Set backend `APP_ORIGIN` to the exact Vercel Production origin, including `https://` and without a trailing slash; redeploy. |
| WebSockets fail or reconnect continuously | Confirm the Vercel build uses the Render backend URL, the backend is running Daphne, and `APP_ORIGIN` matches the page origin. |
| Board routes show a 404 after refresh | Confirm the Vercel project is using the repository's `vercel.json` rewrite. |
| New frontend settings have no effect | Update Vercel Production environment variables and redeploy; Vite values are set at build time. |
| Data disappeared after a deploy | This is expected with in-memory SQLite. Restarted or replaced backend instances do not retain room state. |

## Render references

- [Render Web Services](https://render.com/docs/web-services)
- [Render WebSockets](https://render.com/docs/websockets)
- [Render Python version](https://render.com/docs/python-version)
- [Vercel Deployments](https://vercel.com/docs/deployments)

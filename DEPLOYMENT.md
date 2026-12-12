# Deploying DuoBoard

Frontend on **Vercel**, Django backend on **Render**, optional login via **Supabase**.

```text
Browser ── HTTPS ──> Vercel (static Vite app)
   ├── HTTPS API ──> Render (Django + Daphne)
   └── WSS ────────> Render (Django Channels)
Browser ── HTTPS ──> Supabase Auth (optional login)
```

Each service needs a value from another, so follow the steps in order:
Supabase → Render → Vercel → back to Render to finish.

## What you need

- A GitHub repo containing this project, pushed to the branch you will deploy
- Accounts on Supabase, Render and Vercel
- A terminal to generate a secret key

## Important limits

- Board state is **in memory** on the backend. A restart or redeploy wipes all boards and disconnects users.
- Run **exactly one** Render instance and one Daphne process. The in-memory Channels layer cannot be shared.
- Render's free tier spins down after inactivity, so the first request can take about a minute and spinning down wipes boards. Use a paid instance for anything real.
- Supabase is used **only for login**. Boards are never stored in Supabase, and login is not required to use a board.

---

## 1. Supabase (login)

Skip this section if you don't want accounts; boards work without it.

1. Create a project at <https://supabase.com/dashboard>.
2. Open **SQL Editor → New query**, paste the contents of [`supabase/profiles.sql`](./supabase/profiles.sql), and run it. This creates the `profiles` table with row-level security.
3. Open **Project Settings → API** and note:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **anon / publishable key** (public; safe for the browser)
   - Never use or expose the `service_role` key.
4. Leave **Authentication → URL Configuration** for step 4 below, once you know your Vercel URL.
5. Optional: under **Authentication → Providers → Email**, turn off "Confirm email" while testing so signup works without an inbox round-trip. Turn it back on for production.

## 2. Render (backend)

1. Generate a secret key:

   ```sh
   python3 -c "import secrets; print(secrets.token_urlsafe(50))"
   ```

2. In Render choose **New → Web Service**, connect the GitHub repo, and set:

   | Setting | Value |
   | --- | --- |
   | Name | `duoboard-api` (the name becomes your URL) |
   | Runtime | Python |
   | Branch | the branch you deploy |
   | Root Directory | `apps/django` |
   | Build Command | `pip install -r requirements.txt` |
   | Start Command | `python manage.py migrate --noinput && daphne -b 0.0.0.0 -p $PORT duoboard.asgi:application` |
   | Health Check Path | `/healthz` |
   | Instances | `1` |

3. Under **Environment**, add:

   | Variable | Value |
   | --- | --- |
   | `PYTHON_VERSION` | a 3.12.x version, e.g. `3.12.8` |
   | `DJANGO_DEBUG` | `false` |
   | `DJANGO_SECRET_KEY` | the key from step 1 |
   | `DJANGO_ALLOWED_HOSTS` | backend hostname only, e.g. `duoboard-api.onrender.com` (no `https://`, no path) |
   | `APP_ORIGIN` | placeholder for now, e.g. `https://example.com`; set the real value in step 4 |
   | `LOG_LEVEL` | `INFO` |

   Do **not** set `DB_PATH`. Redis is optional; leave `REDIS_URL` unset and the backend falls back to SQLite.

4. Create the service and wait for the first deploy.
5. Open `https://<your-service>.onrender.com/healthz`. It should return `{"ok": true}`.
6. Copy the backend URL (e.g. `https://duoboard-api.onrender.com`) for the next step.

## 3. Vercel (frontend)

1. In Vercel choose **Add New → Project** and import the same repo.
2. Set **Framework Preset** to `Vite` and **Root Directory** to `.` (repo root). Don't override the build settings; [`vercel.json`](./vercel.json) already defines the install command, build command, output directory (`apps/web/dist`) and SPA rewrite.
3. Under **Environment Variables** (Production), add:

   | Variable | Value |
   | --- | --- |
   | `VITE_DUOBOARD_BACKEND_URL` | the Render URL, e.g. `https://duoboard-api.onrender.com` (no trailing slash) |
   | `VITE_SUPABASE_URL` | Supabase Project URL (skip if no login) |
   | `VITE_SUPABASE_ANON_KEY` | Supabase anon/publishable key (skip if no login) |

4. Deploy. Copy the production URL, e.g. `https://duoboard.vercel.app`.

Vite bakes `VITE_*` values in at build time, so **redeploy after changing any of them**.

## 4. Connect the pieces

1. **Render:** set `APP_ORIGIN` to the exact Vercel production origin, e.g. `https://duoboard.vercel.app`. Include `https://`, no trailing slash. Save so Render redeploys.
2. **Supabase** (if using login): open **Authentication → URL Configuration**, set **Site URL** to the Vercel origin, and add it to **Redirect URLs**. Add `http://127.0.0.1:5173` too if you also develop locally.

## 5. Verify

1. Open the Vercel URL and create a board.
2. Open the board link in a second browser or a private window. Draw in one, and the stroke should appear in the other.
3. If you set up login, sign up and sign in from the landing page.

## Custom domain (optional)

1. Add the domain in Vercel (**Settings → Domains**) and follow its DNS instructions.
2. Update Render `APP_ORIGIN` to the new origin and let it redeploy.
3. Update the Supabase Site URL and Redirect URLs.
4. If you also give the backend a custom domain, add its hostname to `DJANGO_ALLOWED_HOSTS` (comma-separated) and update `VITE_DUOBOARD_BACKEND_URL`, then redeploy Vercel.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| API calls return 403, or the WebSocket is rejected | `APP_ORIGIN` on Render doesn't exactly match the browser's origin (scheme, host, no trailing slash). Fix and redeploy. |
| Frontend can't reach the backend / "backend URL is invalid" | Check `VITE_DUOBOARD_BACKEND_URL`, then redeploy Vercel. |
| Health check fails or the app returns `400 Bad Request` | `DJANGO_ALLOWED_HOSTS` is missing the Render hostname, or contains `https://`. |
| Board 404s on refresh | Vercel isn't using the repo's `vercel.json` rewrite. Confirm Root Directory is `.`. |
| Login errors or a redirect to the wrong URL | Supabase Site URL / Redirect URLs don't match the Vercel origin, or `VITE_SUPABASE_*` is missing and Vercel wasn't redeployed. |
| Boards disappeared | Expected after a backend restart, redeploy or free-tier spin-down. |
| First load is very slow | Render free tier cold start. |
| Vercel preview deployments can't connect | Only one `APP_ORIGIN` is allowed, so use the production deployment. |

## Updating

Push to the deployed branch. Both Render and Vercel redeploy automatically. A backend deploy wipes active boards.

More detail: [`docs/DEPLOY_RENDER.md`](./docs/DEPLOY_RENDER.md), [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

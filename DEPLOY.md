# Deploying (frontend on GitHub Pages + hosted backend)

The frontend is static (Vite build) and goes on **GitHub Pages**. The backend is a
**Node + DuckDB service over the Parquet** and must run on a real host (Pages can't
run it, and the data is too big for a repo). The two talk over HTTPS; CORS is open
(`Access-Control-Allow-Origin: *`) so the Pages origin can call the API.

```
 GitHub Pages (static frontend)  ──HTTPS──▶  backend host (Node+DuckDB+Parquet)
   user.github.io/<repo>/                       VITE_API_BASE points here
```

> **Heads-up (unlisted ≠ private):** a Pages site is reachable by anyone with the
> URL, and the backend API is unauthenticated. That's fine for an unlisted demo. If
> you need real access control, put the backend behind auth or a shared-secret
> header and gate the frontend — out of scope here.

---

## 1. Backend — pick one

You need the Parquet subset this app uses (~3–4 GB): `runs`, `sections`, `stations`,
`infrastructure`. Sync it once:

```bash
mkdir -p data/db_parquet
rsync -a /Volumes/AI_DATASET/transit_prediction_dataset_2026-06-22/db_parquet/{runs,sections,stations,infrastructure} \
         data/db_parquet/
```

### Option A — Cloudflare Tunnel from your machine (fastest, no upload, no cost)
Run the backend locally (it already has all the data) and expose it with a tunnel.

```bash
cd backend && DATA_ROOT="$PWD/../data/db_parquet" npm start      # terminal 1
cloudflared tunnel --url http://localhost:8000                   # terminal 2 → prints an https URL
```

Use the printed `https://<random>.trycloudflare.com` as `VITE_API_BASE` (step 2).
Quick-tunnel URLs change each restart; for a stable URL use a **named tunnel**
(needs a free Cloudflare account + a domain). Your machine must be on while the demo
is used.

### Option B — Docker on a small always-on host (Fly.io / Render / a VPS)
```bash
cd backend
docker build -t sim-api .
# mount the data read-only and point DATA_ROOT at it
docker run -p 8000:8000 -v "$PWD/../data/db_parquet:/data:ro" -e DATA_ROOT=/data sim-api
```
- The image bakes the DuckDB spatial extension (no runtime download).
- The host needs the data on a disk/volume and enough RAM (~1–2 GB) and a couple of
  CPUs; a 2h window builds in ~1.5 s cold, then it's cached.
- Set the host's public origin as `VITE_API_BASE`. Most platforms set `PORT`
  automatically — the server reads it.
- Sanity check once deployed: `curl https://<backend>/api/health` → `{"ok":true}`.

---

## 2. Frontend — GitHub Pages

This repo's root must be the **Simulation** app (so `frontend/` and `backend/` are at
the top). Then:

1. **Push** the repo to GitHub.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. **Settings → Secrets and variables → Actions → Variables → New variable:**
   `VITE_API_BASE = https://<your-backend-origin>` (no trailing slash).
4. Push to `main` (or run the *Deploy frontend to GitHub Pages* workflow manually).
   The workflow (`.github/workflows/deploy-pages.yml`) builds `frontend/` with the
   correct base path (`/<repo>/`, derived automatically) and `VITE_API_BASE`, then
   publishes `frontend/dist`.

The site appears at `https://<you>.github.io/<repo>/`. If you change the backend URL,
update the `VITE_API_BASE` variable and re-run the workflow (the value is baked in at
build time).

### Local production preview
```bash
cd frontend
VITE_API_BASE=https://<backend> npm run build
npm run preview
```

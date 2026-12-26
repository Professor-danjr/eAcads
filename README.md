# eAcads — Math, English, History & Science Practice

Math practice quiz game: Addition, Subtraction, Multiplication, Division, and Percentage cards,
Beginner / Intermediate / Expert levels, optional timer, numpad answering, and a Records page
(scores saved in the browser's localStorage).

## Files
- `index.html` — the whole app (HTML/CSS/JS in one file, no build step, no dependencies)

## Deploy to GitHub + Vercel (about 2 minutes)

### Option A: GitHub repository, then Vercel import (recommended)
1. Go to github.com and create a new repository (e.g. `mathmaster`), public or private.
2. Upload `index.html` (and this README) to the repo root
   (on the repo page: **Add file → Upload files**, then drag the files in and commit).
3. Go to vercel.com, sign in, click **Add New → Project**, and import your new repository.
4. Leave the settings as-is (Framework Preset: **Other**, no build command) and click **Deploy**.
5. Vercel gives you a live URL like `mathmaster.vercel.app`. Done!

### Option B: Deploy without GitHub
1. Go to vercel.com/new while logged in.
2. Drag this folder (with `index.html` inside) onto the page and click Deploy.

## Notes
- No build step and no environment variables are needed — Vercel serves `index.html` directly.
- Game records are stored per-browser (localStorage) on the Vercel domain, so they start fresh there.
- To update the site later: edit `index.html`, commit/push to GitHub, and Vercel redeploys automatically.

## Online rankings note
The shared online Leaderboard uses the Perchance server plugin, so it works on the Perchance page (perchance.org/math-dnsft) after the generator is saved in the editor. This standalone Vercel copy is static and has no server: rankings there are per-device (localStorage). Names and scores sync to the online rankings only from the Perchance page.


## Share score links (/s) — per-player OG previews

`middleware.js` (repo root) is auto-detected by Vercel. Share My Score links look like `https://eacads.vercel.app/s?name=Danijr&score=2352&stars=42&games=16&rank=1`. The middleware looks the player up in the live rankings API and puts their **current** score, stars, games and rank into the Open Graph title/description (the URL score params are only a fallback for older links). The preview **image** is the player's score card itself: `og:image`/`twitter:image` point to `api/og.js` (Vercel Edge Function using `@vercel/og` + `react` from `package.json`), which renders the 1200×630 card PNG on the fly from the same live standings. Keep `middleware.js`, `api/og.js` and `package.json` in place; no extra config is needed. Short links (`/s?name=DJ`, no score params) 302-redirect to the score-versioned URL built from the player's current standings, so Facebook/Messenger treat each new score as a fresh URL and previews update automatically — users never need to re-scrape. (Facebook may still cache a given versioned URL; use the FB Sharing Debugger only if a preview ever looks stuck.)

## Latest updates (v181-v182)
- **Settings account tools:** old usernames without a password can set one in Settings; players with a password can change it there (current password required). Username can be changed in Settings **once every 7 days** (server-enforced, with the next available date shown); changing it also moves the rankings progress and Weekly Boss damage to the new username.
- **Profile photo:** can be changed once every 7 days. The photo button is on your avatar in the Top 3 podium **and** on your own rank row (#4 and below).
- Online rankings/sync on this Vercel copy use the Cloudflare Worker in this zip (worker.js + wrangler.toml, or the ready-made eacads-worker.zip).

## Deploy checklist for this zip
1. Extract the zip into your repo (repo root files: index.html, worker.js, wrangler.toml, eacads-worker.zip, README.md, middleware.js, package.json, and api/og.js).
2. **Cloudflare:** redeploy the Worker with the new worker.js (paste into the Worker code editor, or use Wrangler with wrangler.toml). New account columns migrate automatically. If you already deployed the v181 worker, the worker code is unchanged since then.
3. **GitHub (MGit):** stage **all** changed files (especially index.html), commit, and push. Vercel redeploys automatically.
4. **Perchance page:** open the generator in the editor and click **Save** so the server script (accounts, boss, season) goes live there too.

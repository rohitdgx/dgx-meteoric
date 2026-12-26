# DGX || Meteoric Boost

Work platform for the DGX editing team. Editors claim client videos from a topic pool, get a 24-hour deadline for the first draft, and submit Frame.io links. Admins (Rohit, Jashan) review drafts, send client changes back, and see client calendars, profit, the leaderboard and auto-built editor invoices.

Live site: https://rohitdgx.github.io/dgx-meteoric/

## How it's built

- **Website:** plain HTML, CSS and JavaScript at the repo root, served by GitHub Pages from `main`. Pushing to `main` updates the live site in about a minute. There's no build step.
- **Database and logins:** Supabase project `dgx-meteoric` (ref `jadmoshawjpdxbkzcreo`, Mumbai, free plan). `config.js` holds the project URL and the publishable key. That key is meant to be public, and row level security in `supabase/schema.sql` protects the data.
- **Background functions** (Supabase Edge Functions, deployed from the dashboard editor):
  - `portal-sync`: logs in to the Meteoric portal and copies clients, videos, scripts and raw links. It needs the `PORTAL_PASSWORD` and `SYNC_TOKEN` secrets.
  - `admin-users`: lets admins create, reset, switch off and delete logins.
- Logins are an ID plus a password. Behind the scenes each ID is stored as `id@dgxhq.local`, and email confirmation and public sign-up are turned off. The usernames in the `admin_usernames` setting (rohit, jashan) become admins automatically.

## Rules the database enforces

- Editors see only their own work and their own pay. Client budgets and profit are admin-only.
- A video can be claimed only once, only while it's in the pool (not QC, green-lit, posted or archived on the portal), and only once its raw files exist.
- Editors can't hand a video back. Only an admin can take it back.
- The first draft must be a Frame.io link. If it arrives after the deadline, that video's pay drops by `late_cut_pct`, which is 10% by default.
- Changes from the client give the editor `revision_hours` more, with no pay cut.

## Files

| Path | What |
|---|---|
| `index.html`, `styles.css`, `logo.svg` | Page shell and design |
| `js/app.js` | All screens and logic |
| `js/data-supabase.js` | Talks to Supabase |
| `config.js` | Supabase URL and publishable key |
| `supabase/schema.sql` | Tables, security rules and actions. Safe to run again. |
| `supabase/functions/*` | Code of the two edge functions |

Client budgets and the old sheet assignments were loaded straight into the database, so they're not in this public repo.

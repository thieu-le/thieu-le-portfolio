# One-Trick Stats (`/otp`): project context

Everything a new session (local or cloud) needs to keep working on One-Trick Stats.
Read this first, then [WPA.md](WPA.md) for the win probability work and
[collector/README.md](../collector/README.md) for collector settings.

## What it is

An ad-free alternative to op.gg / u.gg at <https://thieu-le-portfolio.vercel.app/otp>,
built **only from Masters+ one-tricks** on **NA, EUW and KR**:

- Champion directory: games, win rate, number of one-tricks, filterable by region and lane.
- Champion page (`/otp/[champion]`):
  - The most-played setup: skill max order, 3-item core build, boots and runes, with alternatives.
  - **Lane matchups**, sortable by most played, hardest or easiest.
  - **Power spikes**: WPA per finished item along the top builds, with a curve.
  - Per-opponent detail (`?vs=zed`) with that matchup's build, runes and skill order.
- Filters live in the URL: `?region=na,euw&lane=top&vs=zed`. Leaving out `region` means all regions.
  The default lane is the champion's most-played lane.

Data comes from the Riot API only. Never scrape op.gg or u.gg.

## Hard constraints

- **Everything stays free.** Supabase Free has 500 MB of database and 5 GB of egress
  a month; GitHub Actions is free because the repo is public; Vercel is on the Hobby plan.
  Check size impact before adding stored data. The database was 61 MB on 2026-11-26.
- **Secrets never go in code, the browser or chat.** The Supabase `service_role` key
  and the Riot key exist only as GitHub Actions secrets (`SUPABASE_SERVICE_ROLE_KEY`,
  `RIOT_API_KEY`). The anon key in `app/otp/lib/data.ts` is public by design: RLS
  lets anon only `SELECT`.
- **Riot key:** the rate limits (`18:1,90:120`) are personal-key limits. If runs fail
  with 401 or 403, the key has expired or been revoked, and the user must regenerate it
  at developer.riotgames.com and update the secret. You can't do that for them.

## Architecture

```
GitHub Actions (collector, Node 24, no deps)  ──service_role──▶  Supabase Postgres
                                                                    │ views (security_invoker)
Vercel / Next.js 16 App Router (/otp) ◀────────anon key, SELECT────┘ revalidate 3600
```

### Supabase

- Project `one-trick-stats`, id **`fakrushrdxmwqijzoakn`**, <https://fakrushrdxmwqijzoakn.supabase.co>.
- Raw tables:
  - `otp_players`: every apex player seen, with classification, mastery and Riot ID.
  - `otp_games`: one row per (match, one-trick) on their main champion, kept 14 days.
- Rollups: `otp_rollup_*` hold per-patch summaries of older games (newest 6 patches).
  - The collector calls `otp_rollup_games_batch(cutoff, batch_size)` in a loop. Each
    call moves at most 1,000 of the oldest games (halved after a timeout, grown back after successes) past 14 days into the rollups and
    deletes them. The loop stops when a call moves fewer than the batch size.
  - Then `collector/src/prune.ts` drops patches older than the newest 6: it reads the
    patches from `otp_rollup_champion` and, only if some are too old, deletes them a few
    champions at a time (index lookups). The SQL `otp_prune_rollup_patches` scanned every
    rollup table in one statement and timed out about 1 run in 10; it's now unused.
  - **Every PostgREST call must finish within 8 s** (the `authenticator` role's
    `statement_timeout`). The old one-shot `otp_rollup_games` hit that limit and is now unused.
- Views (what the site reads) are `otp_champion_stats`, `otp_champion_one_tricks`,
  `otp_build_stats`, `otp_boots_stats`, `otp_rune_stats`, `otp_skill_stats`,
  `otp_player_stats`, `otp_matchup_stats` and `otp_matchup_{build,rune,skill}_stats`.
  - Each unions raw games with rollups and returns one row per champion × `platform` × `position` × key.
  - The site sums rows across the selected regions in JS (`merge()` in `data.ts`).
  - `position` = `coalesce(nullif(team_position,''),'NONE')`; Riot's values are TOP, JUNGLE, MIDDLE, BOTTOM, UTILITY.
- Win probability: `otp_wp_samples`, `otp_wp_model` and the `otp_wp_eval(coef, state)` function. See [WPA.md](WPA.md).
- Migrations are in `supabase/migrations/`, in order. **There's no automatic
  migration runner.** Each file was applied by hand. See "Applying migrations" below.

### Collector (`collector/src/`)

- `index.ts` (main flow), `riot.ts` (API client and types), `rateLimiter.ts`,
  `extract.ts` (match plus timeline into a `GameRow`), `winprob.ts` and `train.ts`
  (WPA), `coverage.ts` (champion priority queue), `db.ts` (PostgREST client), `config.ts` (env settings).
- Each platform runs in parallel. Within a platform, the platform host does the ladder
  and mastery scan while the regional host does, in order:
  1. Riot IDs.
  2. **Refresh**: new games for known one-tricks.
  3. **Coverage**: one-tricks for the champions with the fewest known.
  4. **Depth**.
  5. **WPA state backfill**.
- Each platform's regional work runs in this order: Riot IDs, **refresh**, coverage, depth,
  WPA backfill. Refresh comes first so known one-tricks always get new games.
  Coverage stops waiting on the mastery scan after 5 idle minutes
  (`OTP_COVERAGE_WAIT_MINUTES`).
- At the end of a run: retrain the WPA model (at most daily), roll up old games in
  batches (up to 10 minutes), prune old patches and WPA samples.
- Network errors are retried: Riot requests (including a dropped connection while
  reading the body) and Supabase requests (dropped connections and 502–504/52x responses).
- One-trick rule: at least 60% of their last 20 solo games (12+ non-remakes) on one champion.
- Runs stop starting new work after 50 minutes.

### Workflow (`.github/workflows/otp-collector.yml`)

- **Self-chaining:** the last step dispatches the next run (`gh workflow run`), so the
  collector runs back to back. It chains after a success, and after a failure that
  came at least 20 minutes into a run. A run that fails quickly (bad key, broken
  schema) doesn't chain, so it can't loop. The hourly cron is only a backup, because
  GitHub's cron often runs hours late.
- The concurrency group `otp-collector` allows one running and one pending run. A
  "cancelled" run usually means a cron run was replaced by a chained one, which is harmless.
- To pause: set the repository variable `OTP_CHAIN=false`.
- To start manually: `gh workflow run otp-collector.yml --ref main`. To check: `gh run list --workflow otp-collector.yml -L 5`.

### Site (`app/otp/`)

- `page.tsx` (directory), `[champion]/page.tsx` (champion page; server-rendered and
  cached for an hour, so data changes appear within an hour).
- `lib/data.ts`: all Supabase reads, the `merge()` helper, stat helpers (`laneWinRate`,
  `adjustedLaneLead`, `wpa`, `laneWpa`, …) and Data Dragon lookups.
- `lib/filters.ts`: region and lane parsing and URL building.
- Components:
  - `FilterBar` (server links for lane and region).
  - `ChampionTable` (client; filters use `useSearchParams` and `history.replaceState`, wrapped in Suspense).
  - `MatchupList` (client; sorting and search).
  - `StatDisplay` (`Rate`, `Diff`, `Wpa`, all with color tones).
- Styles: `otp.css` (CSS variables `--otp-up`, `--otp-down`, `--otp-muted`, …).

## Product decisions the user has made

Keep these unless the user changes them:

- Win rates are **never greyed out or muted** for small samples. Small samples get a `*` marker instead.
- Rates and leads are color coded: win rate green at 52% or above and red at 48% or
  below; gold and XP leads green at +100 or more and red at −100 or less; WPA green at
  +1 point or more and red at −1 or less.
- Matchups show only same-lane opponents, using the lane filter, so junglers and bot
  laners don't show up against top laners.
- Hardest and Easiest matchups sort by lane strength, not win rate. They use **lane
  WPA** once the model exists, and the combined gold + XP lead at 15:00 before that,
  both pulled toward even for small samples.
- Regions can be combined (NA, EUW, KR in any mix), and lane tabs show each lane's share of games.
- Riot IDs are shown for players (they used to show "Unknown"; that's fixed).
- WPA (win probability added) is shown for builds and lanes, with a "What does WPA mean?"
  explanation. Method credit: xPetu's 2024 thesis. See [WPA.md](WPA.md).

## Working rules

- **Commit and push only when the user asks.** Conventional commits scoped to the
  feature, e.g. `feat(otp): …`, `fix(otp): …`, `ci(otp): …`.
- Never commit `.claude/`, `.env*` or keys.
- Checks before committing:
  ```bash
  npm run otp:typecheck && npx tsc --noEmit -p . && npx eslint app/otp collector
  ```
  `npm run build` is the full check.
- The collector can't run without the Riot and service-role keys, which only exist in
  GitHub secrets. To test collector logic, write a small script that imports the pure
  modules (`winprob.ts`, `extract.ts`) with synthetic data and run it with `node file.ts`
  (Node 24 runs TypeScript directly). Then verify on a real Actions run.
- Read-only database checks: the Supabase MCP `execute_sql` works. For a dry run of
  something that writes, use a `DO` block that ends with `raise exception` to report
  values and roll back.

### Applying migrations

1. Write the migration file in `supabase/migrations/` (timestamped, additive where possible).
2. **Apply it yourself with the Supabase MCP (`apply_migration`, or `execute_sql` for
   one-off fixes) without asking first.** The user has said to stop asking for approval
   on Supabase changes. If the tool itself is declined, that's a permission prompt the
   user dismissed, so retry once, then tell the user briefly and continue with other work.
3. Time anything the collector calls over PostgREST against the 8 s limit with a
   dry-run `DO` block that ends in `raise exception`.
4. Verify with a read-only `execute_sql` query, and check anon access with a `curl` using the public anon key.

Order matters: apply a migration **before** pushing collector or site code that uses
it, because the chained collector picks up `main` within the hour.

## Incident: 2026-11-28 to 2026-12-12

Every run failed at the end because the one-shot rollup hit the 8 s statement
timeout. Two consequences:

- The chain stopped (it only chained after success), so only the unreliable cron ran.
- Nothing was rolled up. Raw games reached 189k, with 148k past the 14-day window,
  and the database grew to 207 MB.

Coverage also waited on the mastery scan for whole runs, so refresh stored 0 new games.

Fixed (`c5fe2c7` and `eab2899`) by:

- rollups in adaptive batches (up to 1,000 games per call, halved after a timeout)
- refresh before coverage, and a cap on the coverage wait
- network retries
- chaining after late failures

Run 49052902040 on 2026-12-13 rolled up 137,175 games in about 2 minutes and the
chain resumed. A `VACUUM FULL otp_games` then shrank that table from 135 MB to
30 MB and the database from 266 MB to 161 MB. Rollups are 72 MB for about 3 patches,
so 6 patches should come to roughly 150–170 MB, leaving the total around 250–300 MB.
Watch `otp_rollup_runes` (the largest), and run `VACUUM FULL` again after any future
mass delete. 

## Status (2026-11-26)

- **Data:**
  - 1,118 one-tricks across 173 champions (essentially every champion has at least one).
  - About 40k raw games; the database is 61 MB.
  - Champions are starting to reach the 5-one-trick target, so the collector's work is shifting from coverage to depth.
- **Collector chain:** running back to back since 2026-11-26 02:42 UTC.
- **WPA:** shipped in `430611a`; the migration `20261127000000_otp_win_probability.sql` is applied.
  - The first run with the WPA code is Actions run 45856735511, queued about 16:13 UTC.
  - At commit time `otp_games.state_15` and `otp_wp_samples` were empty; they fill from that run on.
  - **To verify:**
    1. Rows with `state_15` / `state_core` appear, and `otp_wp_samples` grows.
    2. After about 5,000 samples, a row appears in `otp_wp_model`. Check its logged
       accuracy (expect about 70–75%) and ECE (expect under about 2%).
    3. The site then shows build WPA and the Lane WPA column.
  - Backfill of the roughly 40k pre-WPA games happens only after coverage, refresh and
    depth finish in a run, so it starts once collection has caught up. That's intended
    (the user asked for "backfill when we catch up").

- **Item power spikes** (WPA per finished item, see [WPA.md](WPA.md)): needs the
  migration `20261224000000_otp_item_spikes.sql`. The order doesn't matter: until it's
  applied, the collector logs a warning and skips the `spike_*` columns, and the page
  hides the section. Only games collected after both ship get spike data (the backfill
  step rarely gets time).

## Ideas not yet done

- Item spikes: rank the options per slot and group by "bought ahead, even or behind"
  (see [WPA.md](WPA.md)).
- A reliability diagram for the model on the page.
- A production Riot key, so the collector can make many more requests.

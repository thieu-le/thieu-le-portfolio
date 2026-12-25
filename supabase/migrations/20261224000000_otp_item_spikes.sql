-- Item power spikes: win probability added per finished item. Method: docs/WPA.md.
--
-- * otp_games gains the first 1-3 finished items (spike_items, in order), the
--   second each was finished (spike_times) and the game state at each
--   (spike_states, 11 numbers per item, flattened; see collector/src/winprob.ts).
--   Null means the timeline was unavailable.
-- * otp_spike_slots() turns one game into one row per finished item k:
--     w  = win probability when item k was finished
--     dw = win probability when the next item was finished (or the result, 1 or 0,
--          when no next item was finished before the game ended) minus w
--   Summed over k, dw telescopes to (result - w at the 1st item): the build WPA.
-- * otp_spike_stats: per champion x region x lane x build-so-far (path) sums.
--   The site divides: window WPA = dw_sum / wp_games, win chance = wp_sum / wp_games.
-- * otp_rollup_spikes keeps the same sums for games past the raw window.
-- * otp_rollup_games_batch fills it; collector/src/prune.ts drops old patches.
-- * A covering index lets the site's directory query (otp_champion_stats) count
--   raw games from the index instead of reading whole rows.
-- Safe to run more than once, and before or after the code that uses it ships.
-- No data is dropped.

alter table public.otp_games add column if not exists spike_items  integer[];
alter table public.otp_games add column if not exists spike_times  integer[];
alter table public.otp_games add column if not exists spike_states integer[];

create table if not exists public.otp_rollup_spikes (
  champion_id integer          not null,
  platform    text             not null,
  position    text             not null,
  patch       text             not null,
  path        integer[]        not null,   -- the first k finished items, in order; k = cardinality(path)
  games       integer          not null,
  wins        integer          not null,
  wp_games    integer          not null,   -- games with win probabilities
  wp_sum      double precision not null,   -- sum of w (win probability when item k was finished)
  dw_sum      double precision not null,   -- sum of dw (window WPA)
  sec_sum     bigint           not null,   -- sum of seconds when item k was finished
  dur_sum     bigint           not null,   -- sum of game durations, seconds
  primary key (champion_id, platform, position, patch, path)
);

alter table public.otp_rollup_spikes enable row level security;
drop policy if exists "otp_rollup_spikes public read" on public.otp_rollup_spikes;
create policy "otp_rollup_spikes public read" on public.otp_rollup_spikes for select to anon, authenticated using (true);
grant select on public.otp_rollup_spikes to anon, authenticated;

-- One row per finished item. w and dw are null without a model.
create or replace function public.otp_spike_slots(c double precision[], items integer[], secs integer[], states integer[], win boolean)
returns table (path integer[], sec integer, w double precision, dw double precision)
language sql immutable
set search_path = ''
as $$
  select items[1:k],
         secs[k],
         public.otp_wp_eval(c, states[(k - 1) * 11 + 1 : k * 11]),
         case when k < cardinality(items)
              then public.otp_wp_eval(c, states[k * 11 + 1 : (k + 1) * 11])
              else case when win then 1.0 else 0.0 end::float8 end
           - public.otp_wp_eval(c, states[(k - 1) * 11 + 1 : k * 11])
  from generate_series(1, coalesce(cardinality(items), 0)) k
  where cardinality(states) >= k * 11 and cardinality(secs) >= k
$$;

-- Replaces otp_games_champion_position_idx, whose columns are its prefix.
create index if not exists otp_games_champion_stats_idx
  on public.otp_games (champion_id, team_position, platform, patch) include (win);
drop index if exists public.otp_games_champion_position_idx;

create or replace view public.otp_spike_stats with (security_invoker = true) as
select champion_id, platform, position, path,
       sum(games)::int as games, sum(wins)::int as wins, sum(wp_games)::int as wp_games,
       sum(wp_sum)::float8 as wp_sum, sum(dw_sum)::float8 as dw_sum,
       sum(sec_sum)::bigint as sec_sum, sum(dur_sum)::bigint as dur_sum
from (
  select g.champion_id, g.platform, coalesce(nullif(g.team_position, ''), 'NONE') as position, sp.path,
         1 as games, case when g.win then 1 else 0 end as wins,
         case when sp.dw is not null then 1 else 0 end as wp_games,
         case when sp.dw is not null then sp.w else 0 end as wp_sum,
         coalesce(sp.dw, 0) as dw_sum,
         sp.sec::bigint as sec_sum, g.game_duration::bigint as dur_sum
  from public.otp_games g
  left join (select coef from public.otp_wp_model order by trained_at desc limit 1) m on true
  cross join lateral public.otp_spike_slots(m.coef, g.spike_items, g.spike_times, g.spike_states, g.win) sp
  where g.spike_items is not null
  union all
  select champion_id, platform, position, path, games, wins, wp_games, wp_sum, dw_sum, sec_sum, dur_sum
  from public.otp_rollup_spikes
) s
group by champion_id, platform, position, path;

grant select on public.otp_spike_stats to anon, authenticated;

-- Same as 20261212000000_otp_rollup_batches.sql, plus the spike rollup.
create or replace function public.otp_rollup_games_batch(cutoff timestamptz, batch_size integer default 2000)
returns integer
language plpgsql
set search_path = public
as $$
declare
  moved integer;
begin
  -- Win probabilities use the newest model at rollup time (null without one).
  create temp table _otp_old on commit drop as
    select g.*, coalesce(nullif(g.team_position, ''), 'NONE') as position,
           otp_wp_eval(m.coef, g.state_core) as w_core,
           otp_wp_eval(m.coef, g.state_15) as w_15
    from (
      select * from otp_games where game_start < cutoff order by game_start limit batch_size
    ) g
    left join (select coef from otp_wp_model order by trained_at desc limit 1) m on true;

  insert into otp_rollup_champion (champion_id, platform, position, patch, games, wins)
    select champion_id, platform, position, patch, count(*), count(*) filter (where win)
    from _otp_old group by 1, 2, 3, 4
  on conflict (champion_id, platform, position, patch) do update
    set games = otp_rollup_champion.games + excluded.games, wins = otp_rollup_champion.wins + excluded.wins;

  insert into otp_rollup_builds (champion_id, opponent_id, platform, position, patch, core_items, games, wins,
                                 wp_games, wp_wins, wp_sum)
    select champion_id, coalesce(opponent_champion_id, 0), platform, position, patch, core_items,
           count(*), count(*) filter (where win),
           count(w_core), count(*) filter (where w_core is not null and win), coalesce(sum(w_core), 0)
    from _otp_old where core_items is not null and cardinality(core_items) = 3 group by 1, 2, 3, 4, 5, 6
  on conflict (champion_id, opponent_id, platform, position, patch, core_items) do update set
    games = otp_rollup_builds.games + excluded.games,
    wins = otp_rollup_builds.wins + excluded.wins,
    wp_games = otp_rollup_builds.wp_games + excluded.wp_games,
    wp_wins = otp_rollup_builds.wp_wins + excluded.wp_wins,
    wp_sum = otp_rollup_builds.wp_sum + excluded.wp_sum;

  insert into otp_rollup_runes (champion_id, opponent_id, platform, position, patch, keystone, primary_style,
                                sub_style, perks, games, wins)
    select champion_id, coalesce(opponent_champion_id, 0), platform, position, patch, keystone, primary_style,
           sub_style, perks, count(*), count(*) filter (where win)
    from _otp_old group by 1, 2, 3, 4, 5, 6, 7, 8, 9
  on conflict (champion_id, opponent_id, platform, position, patch, primary_style, sub_style, perks) do update
    set games = otp_rollup_runes.games + excluded.games, wins = otp_rollup_runes.wins + excluded.wins;

  insert into otp_rollup_skills (champion_id, opponent_id, platform, position, patch, skill_max, games, wins)
    select champion_id, coalesce(opponent_champion_id, 0), platform, position, patch, skill_max,
           count(*), count(*) filter (where win)
    from _otp_old where skill_max is not null group by 1, 2, 3, 4, 5, 6
  on conflict (champion_id, opponent_id, platform, position, patch, skill_max) do update
    set games = otp_rollup_skills.games + excluded.games, wins = otp_rollup_skills.wins + excluded.wins;

  insert into otp_rollup_boots (champion_id, platform, position, patch, boots, games, wins)
    select champion_id, platform, position, patch, boots, count(*), count(*) filter (where win)
    from _otp_old where boots is not null group by 1, 2, 3, 4, 5
  on conflict (champion_id, platform, position, patch, boots) do update
    set games = otp_rollup_boots.games + excluded.games, wins = otp_rollup_boots.wins + excluded.wins;

  insert into otp_rollup_matchups (champion_id, opponent_id, platform, position, patch, games, wins,
                                   lane_games, lane_wins, lane_losses, gold_diff_15_sum, xp_diff_15_sum,
                                   wp15_games, wp15_sum)
    select champion_id, opponent_champion_id, platform, position, patch, count(*), count(*) filter (where win),
           count(*) filter (where gold_diff_15 is not null and xp_diff_15 is not null),
           count(*) filter (where gold_diff_15 > 0 and xp_diff_15 > 0),
           count(*) filter (where gold_diff_15 < 0 and xp_diff_15 < 0),
           coalesce(sum(gold_diff_15) filter (where gold_diff_15 is not null and xp_diff_15 is not null), 0),
           coalesce(sum(xp_diff_15) filter (where gold_diff_15 is not null and xp_diff_15 is not null), 0),
           count(w_15), coalesce(sum(w_15), 0)
    from _otp_old where opponent_champion_id is not null group by 1, 2, 3, 4, 5
  on conflict (champion_id, opponent_id, platform, position, patch) do update set
    games = otp_rollup_matchups.games + excluded.games,
    wins = otp_rollup_matchups.wins + excluded.wins,
    lane_games = otp_rollup_matchups.lane_games + excluded.lane_games,
    lane_wins = otp_rollup_matchups.lane_wins + excluded.lane_wins,
    lane_losses = otp_rollup_matchups.lane_losses + excluded.lane_losses,
    gold_diff_15_sum = otp_rollup_matchups.gold_diff_15_sum + excluded.gold_diff_15_sum,
    xp_diff_15_sum = otp_rollup_matchups.xp_diff_15_sum + excluded.xp_diff_15_sum,
    wp15_games = otp_rollup_matchups.wp15_games + excluded.wp15_games,
    wp15_sum = otp_rollup_matchups.wp15_sum + excluded.wp15_sum;

  insert into otp_rollup_players (champion_id, puuid, position, patch, games, wins)
    select champion_id, puuid, position, patch, count(*), count(*) filter (where win)
    from _otp_old group by 1, 2, 3, 4
  on conflict (champion_id, puuid, position, patch) do update
    set games = otp_rollup_players.games + excluded.games, wins = otp_rollup_players.wins + excluded.wins;

  -- Item power spikes: one row per finished item (slot), keyed by the build so far.
  insert into otp_rollup_spikes (champion_id, platform, position, patch, path, games, wins,
                                 wp_games, wp_sum, dw_sum, sec_sum, dur_sum)
    select champion_id, platform, position, patch, path, count(*), count(*) filter (where win),
           count(dw), coalesce(sum(w) filter (where dw is not null), 0), coalesce(sum(dw), 0),
           sum(sec), sum(game_duration)
    from (
      select o.champion_id, o.platform, o.position, o.patch, o.win, o.game_duration, sp.*
      from _otp_old o
      left join (select coef from otp_wp_model order by trained_at desc limit 1) m on true
      cross join lateral otp_spike_slots(m.coef, o.spike_items, o.spike_times, o.spike_states, o.win) sp
    ) s
    group by 1, 2, 3, 4, 5
  on conflict (champion_id, platform, position, patch, path) do update set
    games = otp_rollup_spikes.games + excluded.games,
    wins = otp_rollup_spikes.wins + excluded.wins,
    wp_games = otp_rollup_spikes.wp_games + excluded.wp_games,
    wp_sum = otp_rollup_spikes.wp_sum + excluded.wp_sum,
    dw_sum = otp_rollup_spikes.dw_sum + excluded.dw_sum,
    sec_sum = otp_rollup_spikes.sec_sum + excluded.sec_sum,
    dur_sum = otp_rollup_spikes.dur_sum + excluded.dur_sum;

  delete from otp_games g using _otp_old o where g.match_id = o.match_id and g.puuid = o.puuid;
  get diagnostics moved = row_count;
  return moved;
end;
$$;

revoke all on function public.otp_rollup_games_batch(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.otp_rollup_games_batch(timestamptz, integer) to service_role;

-- Make the API see the new columns and view right away.
notify pgrst, 'reload schema';

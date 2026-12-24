-- Roll up old games in batches.
--
-- PostgREST requests run under the authenticator role's 8 s statement_timeout.
-- otp_rollup_games moved every game past the raw window in one statement, so
-- after a few days of backlog it always timed out, and each failure made the
-- next attempt bigger (148k games by 2026-12-12). These replace it:
--   otp_rollup_games_batch(cutoff, batch_size): moves at most batch_size of the
--     oldest games past cutoff; the collector calls it until it returns < batch_size.
--   otp_prune_rollup_patches(keep_patches): drops rollup rows for patches older
--     than the newest keep_patches.
-- otp_rollup_games is left in place (unused) so an older collector still works.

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

  delete from otp_games g using _otp_old o where g.match_id = o.match_id and g.puuid = o.puuid;
  get diagnostics moved = row_count;
  return moved;
end;
$$;

create or replace function public.otp_prune_rollup_patches(keep_patches integer default 6)
returns void
language plpgsql
set search_path = public
as $$
begin
  create temp table _otp_keep on commit drop as
    select patch from (
      -- Raw games span at most the 14-day window, so their oldest and newest
      -- game (via the game_start index) name their patches without a full scan.
      select patch from otp_rollup_champion
      union select * from (select patch from otp_games order by game_start desc limit 1) newest
      union select * from (select patch from otp_games order by game_start asc limit 1) oldest
    ) p
    order by string_to_array(patch, '.')::int[] desc
    limit keep_patches;

  delete from otp_rollup_champion where patch not in (select patch from _otp_keep);
  delete from otp_rollup_builds   where patch not in (select patch from _otp_keep);
  delete from otp_rollup_runes    where patch not in (select patch from _otp_keep);
  delete from otp_rollup_skills   where patch not in (select patch from _otp_keep);
  delete from otp_rollup_boots    where patch not in (select patch from _otp_keep);
  delete from otp_rollup_matchups where patch not in (select patch from _otp_keep);
  delete from otp_rollup_players  where patch not in (select patch from _otp_keep);
end;
$$;

revoke all on function public.otp_rollup_games_batch(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.otp_rollup_games_batch(timestamptz, integer) to service_role;
revoke all on function public.otp_prune_rollup_patches(integer) from public, anon, authenticated;
grant execute on function public.otp_prune_rollup_patches(integer) to service_role;

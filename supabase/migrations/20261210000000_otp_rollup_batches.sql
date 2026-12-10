-- Roll old games up in batches.
--
-- otp_rollup_games used to fold every game older than the cutoff in one call. Once the
-- first 14-day backfill aged out (2026-11-28) that was too many rows for the API's
-- statement timeout, so every collector run since then failed at the rollup step and the
-- backlog kept growing. It now takes max_games and moves at most that many of the oldest
-- games per call; the collector calls it until the backlog is gone. Rollups are additive,
-- so splitting the work changes no totals.
--
-- Apply before deploying the matching collector change (it passes max_games).

drop function if exists public.otp_rollup_games(timestamptz, integer);

create function public.otp_rollup_games(cutoff timestamptz, keep_patches integer default 6,
                                        max_games integer default 2000)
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
      -- Oldest first, a batch at a time (uses otp_games_game_start_idx).
      select * from otp_games where game_start < cutoff order by game_start limit max_games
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

  create temp table _otp_keep on commit drop as
    select patch from (
      select patch from otp_rollup_champion union select patch from otp_games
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

  return moved;
end;
$$;

revoke all on function public.otp_rollup_games(timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.otp_rollup_games(timestamptz, integer, integer) to service_role;

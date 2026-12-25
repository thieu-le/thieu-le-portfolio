// Turns a match (and optionally its timeline) into one otp_games row for a player.

import type { ItemCatalog } from './dataDragon.ts';
import type { Match, MatchParticipant, Timeline } from './riot.ts';

export type GameRow = {
  match_id: string;
  puuid: string;
  platform: string;
  patch: string;
  champion_id: number;
  team_position: string | null;
  opponent_champion_id: number | null;
  gold_diff_10: number | null;
  xp_diff_10: number | null;
  gold_diff_15: number | null;
  xp_diff_15: number | null;
  win: boolean;
  game_start: string;
  game_duration: number;
  kills: number;
  deaths: number;
  assists: number;
  items: number[];
  boots: number | null;
  core_items: number[] | null;
  skill_order: string | null;
  skill_max: string | null;
  keystone: number;
  primary_style: number;
  sub_style: number;
  perks: number[];
  stat_perks: number[];
  summoner_spells: number[];
  /** Win probability states (winprob.ts): when the first core item is finished, and at 15:00. */
  state_core: number[] | null;
  state_15: number[] | null;
  /**
   * Item power spikes (docs/WPA.md): the first 1-3 finished items, in order,
   * the second each was finished, and the game state at each, 11 numbers per
   * item, flattened. Null without a timeline.
   */
  spike_items: number[] | null;
  spike_times: number[] | null;
  spike_states: number[] | null;
};

/** "15.23.712.3456" -> "15.23" */
export function patchOf(gameVersion: string): string {
  return gameVersion.split('.').slice(0, 2).join('.');
}

export function findParticipant(match: Match, puuid: string): MatchParticipant | undefined {
  return match.info.participants.find((p) => p.puuid === puuid);
}

/** Remakes carry no build or win-rate signal. */
export function isRemake(match: Match, p: MatchParticipant): boolean {
  return Boolean(p.gameEndedInEarlySurrender) || match.info.gameDuration < 5 * 60;
}

/** The enemy in the same position. Undefined when Riot couldn't assign positions. */
export function findLaneOpponent(match: Match, p: MatchParticipant): MatchParticipant | undefined {
  if (!p.teamPosition) return undefined;
  return match.info.participants.find((x) => x.teamId !== p.teamId && x.teamPosition === p.teamPosition);
}

const SLOT = ['', 'Q', 'W', 'E', 'R'];

type TimelineDerived = {
  core_items: number[] | null;
  boots: number | null;
  skill_order: string | null;
  skill_max: string | null;
  gold_diff_10: number | null;
  xp_diff_10: number | null;
  gold_diff_15: number | null;
  xp_diff_15: number | null;
  /** When the first core item was bought, in ms from game start. */
  core_at_ms: number | null;
  /** The first 1-3 finished items (the core build's prefix) and when each was bought, in ms. */
  spike_items: number[];
  spike_at_ms: number[];
};

/** Player minus lane opponent at `minute`, or nulls when either frame is missing. */
function laneDiff(timeline: Timeline, minute: number, participantId: number, opponentId?: number) {
  const frame = timeline.info.frames[minute]?.participantFrames;
  const me = frame?.[String(participantId)];
  const opp = opponentId ? frame?.[String(opponentId)] : undefined;
  if (!me || !opp) return { gold: null, xp: null };
  return { gold: me.totalGold - opp.totalGold, xp: me.xp - opp.xp };
}

export function fromTimeline(
  timeline: Timeline,
  participantId: number,
  items: ItemCatalog,
  opponentId?: number,
): TimelineDerived {
  const purchases: number[] = [];
  const purchasedAt: number[] = [];
  const skills: string[] = [];

  for (const frame of timeline.info.frames) {
    for (const e of frame.events) {
      if (e.participantId !== participantId) continue;
      if (e.type === 'ITEM_PURCHASED' && e.itemId) {
        purchases.push(e.itemId);
        purchasedAt.push(e.timestamp);
      } else if (e.type === 'ITEM_UNDO' && e.beforeId) {
        // Undo of a purchase: drop the most recent buy of that item.
        const i = purchases.lastIndexOf(e.beforeId);
        if (i !== -1) {
          purchases.splice(i, 1);
          purchasedAt.splice(i, 1);
        }
      } else if (e.type === 'SKILL_LEVEL_UP' && e.levelUpType === 'NORMAL' && e.skillSlot) {
        skills.push(SLOT[e.skillSlot] ?? '?');
      }
    }
  }

  const core: number[] = [];
  const coreAt: number[] = [];
  purchases.forEach((id, i) => {
    if (core.length === 3 || !items.isCompleted(id) || items.isBoots(id) || core.includes(id)) return;
    coreAt.push(purchasedAt[i]);
    core.push(id);
  });

  const at10 = laneDiff(timeline, 10, participantId, opponentId);
  const at15 = laneDiff(timeline, 15, participantId, opponentId);
  return {
    core_items: core.length === 3 ? core : null,
    boots: purchases.find((id) => items.isBoots(id)) ?? null,
    skill_order: skills.length ? skills.slice(0, 18).join('') : null,
    skill_max: skillMax(skills),
    gold_diff_10: at10.gold,
    xp_diff_10: at10.xp,
    gold_diff_15: at15.gold,
    xp_diff_15: at15.xp,
    core_at_ms: core.length === 3 ? coreAt[0] : null,
    spike_items: core,
    spike_at_ms: coreAt,
  };
}

/** Order Q/W/E by when each hit 5 points, e.g. "Q>E>W". Null for short games. */
function skillMax(skills: string[]): string | null {
  const maxedAt: Record<string, number> = {};
  const counts: Record<string, number> = { Q: 0, W: 0, E: 0 };
  skills.forEach((s, i) => {
    if (!(s in counts)) return;
    counts[s]++;
    if (counts[s] === 5) maxedAt[s] = i;
  });
  // Need at least the first ability maxed to say anything meaningful.
  if (Object.keys(maxedAt).length === 0) return null;
  return ['Q', 'W', 'E']
    .sort((a, b) => (maxedAt[a] ?? Infinity) - (maxedAt[b] ?? Infinity) || counts[b] - counts[a])
    .join('>');
}

export function toGameRow(
  match: Match,
  p: MatchParticipant,
  platform: string,
  derived: TimelineDerived | null,
  states: { core: number[] | null; at15: number[] | null; spikes?: number[][] | null } = { core: null, at15: null },
): GameRow {
  // Items with a state only: states stop at the first moment without a frame.
  const n = derived && states.spikes ? states.spikes.length : null;
  const [primary, sub] = p.perks.styles;
  return {
    match_id: match.metadata.matchId,
    puuid: p.puuid,
    platform,
    patch: patchOf(match.info.gameVersion),
    champion_id: p.championId,
    team_position: p.teamPosition || null,
    opponent_champion_id: findLaneOpponent(match, p)?.championId ?? null,
    gold_diff_10: derived?.gold_diff_10 ?? null,
    xp_diff_10: derived?.xp_diff_10 ?? null,
    gold_diff_15: derived?.gold_diff_15 ?? null,
    xp_diff_15: derived?.xp_diff_15 ?? null,
    win: p.win,
    game_start: new Date(match.info.gameStartTimestamp).toISOString(),
    game_duration: match.info.gameDuration,
    kills: p.kills,
    deaths: p.deaths,
    assists: p.assists,
    items: [p.item0, p.item1, p.item2, p.item3, p.item4, p.item5],
    boots: derived?.boots ?? null,
    core_items: derived?.core_items ?? null,
    skill_order: derived?.skill_order ?? null,
    skill_max: derived?.skill_max ?? null,
    keystone: primary?.selections[0]?.perk ?? 0,
    primary_style: primary?.style ?? 0,
    sub_style: sub?.style ?? 0,
    perks: [...(primary?.selections ?? []), ...(sub?.selections ?? [])].map((s) => s.perk),
    stat_perks: [p.perks.statPerks.offense, p.perks.statPerks.flex, p.perks.statPerks.defense],
    summoner_spells: [p.summoner1Id, p.summoner2Id],
    state_core: states.core,
    state_15: states.at15,
    spike_items: n === null ? null : (derived?.spike_items ?? []).slice(0, n),
    spike_times: n === null ? null : (derived?.spike_at_ms ?? []).slice(0, n).map((ms) => Math.round(ms / 1000)),
    spike_states: n === null ? null : (states.spikes ?? []).flat(),
  };
}

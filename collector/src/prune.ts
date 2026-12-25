// Drops rollup rows for patches older than the newest OTP_KEEP_PATCHES.
//
// The SQL version (otp_prune_rollup_patches) scans all seven rollup tables in
// one statement, even when there is nothing to drop, and started hitting the
// 8 s API timeout as they grew. This one finds the work first and then deletes
// a few champions at a time, which every rollup table's primary key
// (champion_id, ...) makes an index lookup.

import { config } from './config.ts';
import { isTimeout, remove, select } from './db.ts';
import { log } from './log.ts';

// otp_rollup_champion is the worklist: every rolled-up game adds a row to it,
// so it names every (champion, patch) the others hold. Delete from it last, so
// an interrupted prune is picked up again by the next run.
const WORKLIST = 'otp_rollup_champion';
const DETAIL_TABLES = [
  'otp_rollup_builds',
  'otp_rollup_runes',
  'otp_rollup_skills',
  'otp_rollup_boots',
  'otp_rollup_matchups',
  'otp_rollup_players',
];

type Patched = { patch: string };

/** Newest patch first: "16.1" is newer than "15.24", which is newer than "15.9". */
export function newestFirst(a: string, b: string): number {
  const [aMajor = 0, aMinor = 0] = a.split('.').map(Number);
  const [bMajor = 0, bMinor = 0] = b.split('.').map(Number);
  return bMajor - aMajor || bMinor - aMinor;
}

/** Patches to drop: everything known except the newest `keep`. */
export function stalePatches(known: Iterable<string>, keep: number): string[] {
  return [...new Set(known)].sort(newestFirst).slice(keep);
}

/**
 * Returns how many champions were pruned. Stops at `deadline`; the next run continues.
 * `extraTables` are rollup tables that may not exist yet.
 */
export async function pruneRollups(deadline: number, extraTables: string[] = []): Promise<number> {
  const rolled = await select<Patched & { champion_id: number }>(
    WORKLIST,
    'select=champion_id,patch&order=champion_id,platform,position,patch',
  );
  // Raw games can be on a patch that has no rollups yet; it counts toward the newest.
  const raw = await select<Patched>('otp_games', 'select=patch&order=game_start.desc&limit=1');
  const stale = new Set(stalePatches([...rolled, ...raw].map((r) => r.patch), config.keepPatches));
  if (!stale.size) return 0;

  const champions = [...new Set(rolled.filter((r) => stale.has(r.patch)).map((r) => r.champion_id))];
  const patch = `in.(${[...stale].map((p) => `"${p}"`).join(',')})`;
  const tables = [...DETAIL_TABLES, ...extraTables];
  let size = 10;
  let done = 0;
  while (done < champions.length && Date.now() < deadline) {
    const some = champions.slice(done, done + size);
    const filter = { champion_id: `in.(${some.join(',')})`, patch };
    try {
      const deletes = await Promise.allSettled(tables.map((table) => remove(table, filter)));
      const failed = deletes.find((d) => d.status === 'rejected');
      if (failed) throw failed.reason;
      await remove(WORKLIST, filter);
    } catch (err) {
      if (!isTimeout(err)) throw err;
      if (size === 1) {
        log.warn(`Pruning champion ${some[0]} timed out; the rest waits for the next run`);
        break;
      }
      size = Math.ceil(size / 2);
      continue;
    }
    done += some.length;
  }
  log.info(`Pruned patches ${[...stale].join(', ')} for ${done} of ${champions.length} champions`);
  return done;
}

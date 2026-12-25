// Tiny PostgREST client for Supabase, so the collector needs no dependencies.
// Uses the service_role key, which bypasses RLS. Never ship this key to a browser.

import { config } from './config.ts';

const base = `${config.supabaseUrl}/rest/v1`;
const headers = {
  apikey: config.supabaseServiceKey,
  Authorization: `Bearer ${config.supabaseServiceKey}`,
  'Content-Type': 'application/json',
};

/**
 * fetch with retries for dropped connections and gateway errors (502-504,
 * Cloudflare 52x). SQL errors (400/500 with a Postgres code) are not retried.
 */
async function send(url: string | URL, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
      const transient = res.status === 502 || res.status === 503 || res.status === 504 || (res.status >= 520 && res.status <= 527);
      if (!transient || attempt >= 4) return res;
    } catch (err) {
      if (attempt >= 4) throw err;
    }
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

async function check(res: Response, what: string): Promise<void> {
  if (!res.ok) throw new Error(`Supabase ${what} failed: ${res.status} ${await res.text()}`);
}

/** Insert or update rows, matching on the table's primary key (or `onConflict`). */
export async function upsert(table: string, rows: object[], onConflict?: string, ignoreDuplicates = false): Promise<void> {
  if (!rows.length) return;
  const url = new URL(`${base}/${table}`);
  if (onConflict) url.searchParams.set('on_conflict', onConflict);
  for (let i = 0; i < rows.length; i += 500) {
    const res = await send(url, {
      method: 'POST',
      headers: {
        ...headers,
        Prefer: `resolution=${ignoreDuplicates ? 'ignore' : 'merge'}-duplicates,return=minimal`,
      },
      body: JSON.stringify(rows.slice(i, i + 500)),
    });
    await check(res, `upsert ${table}`);
  }
}

/** Update rows matching a PostgREST filter, e.g. { puuid: 'eq.abc' }. */
export async function update(table: string, filter: Record<string, string>, patch: object): Promise<void> {
  const url = new URL(`${base}/${table}`);
  for (const [k, v] of Object.entries(filter)) url.searchParams.set(k, v);
  const res = await send(url, {
    method: 'PATCH',
    headers: { ...headers, Prefer: 'return=minimal' },
    body: JSON.stringify(patch),
  });
  await check(res, `update ${table}`);
}

/** Whether a table has a column, for features whose migration may not be applied yet. */
export async function hasColumn(table: string, column: string): Promise<boolean> {
  const res = await send(`${base}/${table}?select=${column}&limit=1`, { headers });
  if (res.ok) return true;
  const text = await res.text();
  if (text.includes('42703')) return false; // undefined_column
  throw new Error(`Supabase column check ${table}.${column} failed: ${res.status} ${text}`);
}

/** True for a statement cancelled by the 8 s API statement timeout. */
export function isTimeout(err: unknown): boolean {
  return String((err as Error)?.message).includes('57014');
}

/** Select rows with a raw PostgREST query string, e.g. 'select=puuid&platform=eq.na1'. Pages through results. */
export async function select<T>(table: string, query: string): Promise<T[]> {
  const out: T[] = [];
  const page = 1000;
  for (let offset = 0; ; offset += page) {
    const res = await send(`${base}/${table}?${query}`, {
      headers: { ...headers, Range: `${offset}-${offset + page - 1}`, 'Range-Unit': 'items' },
    });
    await check(res, `select ${table}`);
    const rows = (await res.json()) as T[];
    out.push(...rows);
    if (rows.length < page) return out;
  }
}

/** Call a Postgres function exposed by PostgREST. */
export async function rpc<T>(fn: string, args: object): Promise<T> {
  const res = await send(`${base}/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  await check(res, `rpc ${fn}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export async function remove(table: string, filter: Record<string, string>): Promise<void> {
  const url = new URL(`${base}/${table}`);
  for (const [k, v] of Object.entries(filter)) url.searchParams.set(k, v);
  const res = await send(url, { method: 'DELETE', headers: { ...headers, Prefer: 'return=minimal' } });
  await check(res, `delete ${table}`);
}

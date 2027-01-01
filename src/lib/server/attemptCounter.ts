// Attempt counting that holds when requests arrive at the same time. The PocketBase counter in lib/rateLimit.ts reads, adds one and writes
// back, so a burst of requests all read the same number and share one attempt. Cloudflare D1 does the whole step in one statement.
// Uses the database already bound for assistant chats (ASSISTANT_DB). Without it (local dev) these return null and the caller falls back.
import { getAssistantDb, type D1Database } from './assistantDb';

const CREATE = 'CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)';
// One statement: start a window, or count into the current one, and report the result.
const TAKE = `INSERT INTO rate_limits (key, count, window_start) VALUES (?1, 1, ?2)
ON CONFLICT(key) DO UPDATE SET
  count = CASE WHEN ?2 - window_start > ?3 THEN 1 ELSE count + 1 END,
  window_start = CASE WHEN ?2 - window_start > ?3 THEN ?2 ELSE window_start END
RETURNING count, window_start`;

const ready = new WeakSet<D1Database>();

async function database(): Promise<D1Database | null> {
  const db = getAssistantDb();
  if (db && !ready.has(db)) {
    await db.prepare(CREATE).run();
    ready.add(db);
  }
  return db;
}

/** Counts one attempt. `count` includes this one. Null when there is no database or it failed. */
export async function takeAttempt(key: string, windowMs: number, now = Date.now()): Promise<{ count: number; windowStart: number } | null> {
  try {
    const row = await (await database())?.prepare(TAKE).bind(key, now, windowMs).first<{ count: number; window_start: number }>();
    return row ? { count: row.count, windowStart: row.window_start } : null;
  } catch (err) {
    console.error('[attemptCounter] could not count in D1:', err);
    return null;
  }
}

export async function returnAttempt(key: string): Promise<void> {
  try {
    await (await database())?.prepare('UPDATE rate_limits SET count = count - 1 WHERE key = ?1 AND count > 0').bind(key).run();
  } catch (err) {
    console.error('[attemptCounter] could not return an attempt:', err);
  }
}

export async function forgetAttempts(key: string): Promise<void> {
  try {
    await (await database())?.prepare('DELETE FROM rate_limits WHERE key = ?1').bind(key).run();
  } catch (err) {
    console.error('[attemptCounter] could not clear a counter:', err);
  }
}

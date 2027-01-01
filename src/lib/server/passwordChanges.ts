// When each account's password last changed, which is what ends older sessions. It is kept in two places: the profile's extras row, and
// D1 where bound. Extras are saved as one whole record, so another save running at the same moment can write over the value there; the D1
// row is written in one statement and nothing else touches it.
import { adminMergeExtras } from '../pbAdmin';
import { getAssistantDb, type D1Database } from './assistantDb';

const CREATE = 'CREATE TABLE IF NOT EXISTS password_changes (profile_id TEXT PRIMARY KEY, changed_at TEXT NOT NULL)';
const ready = new WeakSet<D1Database>();

async function database(): Promise<D1Database | null> {
  const db = getAssistantDb();
  if (db && !ready.has(db)) {
    await db.prepare(CREATE).run();
    ready.add(db);
  }
  return db;
}

/** Ends sessions opened before now. Call it before writing the new password and again after: see the sign-in race in login/route.ts. */
export async function recordPasswordChange(profileId: string, extras: Record<string, unknown> = {}): Promise<void> {
  const changedAt = new Date().toISOString();
  await adminMergeExtras(profileId, { ...extras, passwordChangedAt: changedAt });
  try {
    await (await database())?.prepare('INSERT INTO password_changes (profile_id, changed_at) VALUES (?1, ?2) ON CONFLICT(profile_id) DO UPDATE SET changed_at = ?2')
      .bind(profileId, changedAt).run();
  } catch (err) {
    console.error('[passwordChanges] could not record in D1:', err);
  }
}

/** The later of the two records, or undefined when neither has one. A D1 failure leaves the extras value to decide. */
export async function lastPasswordChange(profileId: string, fromExtras: unknown): Promise<string | undefined> {
  let stored: unknown;
  try {
    stored = (await (await database())?.prepare('SELECT changed_at FROM password_changes WHERE profile_id = ?1').bind(profileId).first<{ changed_at: string }>())?.changed_at;
  } catch (err) {
    console.error('[passwordChanges] could not read D1:', err);
  }
  return [fromExtras, stored].filter((v): v is string => typeof v === 'string').sort().pop();
}

import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const extras = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock('../pbAdmin', () => ({ adminMergeExtras: async (_id: string, patch: Record<string, unknown>) => { Object.assign(extras, patch); } }));

import { recordPasswordChange, lastPasswordChange } from './passwordChanges';

// D1 is SQLite: the real statements run here against an in-memory one behind the same prepare/bind shape.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const CONTEXT = Symbol.for('__cloudflare-request-context__');
const holder = globalThis as unknown as Record<symbol, unknown>;

beforeEach(() => {
  const sqlite = new DatabaseSync(':memory:');
  const statement = (sql: string, values: unknown[]) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    // D1 numbers its parameters (?1, ?2); node:sqlite takes them as named ones.
    first: async () => sqlite.prepare(sql).get(Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v]))) ?? null,
    run: async () => sqlite.prepare(sql).run(...(values.length ? [Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v]))] : [])),
  });
  holder[CONTEXT] = { env: { ASSISTANT_DB: { prepare: (sql: string) => statement(sql, []) } } };
});
afterEach(() => { delete holder[CONTEXT]; });

describe('password change record', () => {
  it('still knows the time after another save has overwritten the extras', async () => {
    await recordPasswordChange('p1');
    const recorded = extras.passwordChangedAt as string;
    delete extras.passwordChangedAt;
    expect(await lastPasswordChange('p1', undefined)).toBe(recorded);
    await recordPasswordChange('p1');
    expect((await lastPasswordChange('p1', recorded))! >= recorded).toBe(true);
  });
  it('uses the extras value without a database', async () => {
    delete holder[CONTEXT];
    expect(await lastPasswordChange('p1', '2026-01-01T00:00:00.000Z')).toBe('2026-01-01T00:00:00.000Z');
    expect(await lastPasswordChange('p1', undefined)).toBeUndefined();
  });
});

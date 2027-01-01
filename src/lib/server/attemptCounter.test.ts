import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { takeAttempt, returnAttempt, forgetAttempts } from './attemptCounter';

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

describe('atomic attempt counter', () => {
  it('gives every simultaneous attempt its own number', async () => {
    const counts = await Promise.all(Array.from({ length: 20 }, () => takeAttempt('k', 60_000)));
    expect(counts.map(c => c?.count).sort((a, b) => a! - b!)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
  it('starts again when the window has passed', async () => {
    await takeAttempt('k', 1000, 5000);
    expect(await takeAttempt('k', 1000, 5500)).toEqual({ count: 2, windowStart: 5000 });
    expect(await takeAttempt('k', 1000, 7000)).toEqual({ count: 1, windowStart: 7000 });
  });
  it('can give one back, or forget the key', async () => {
    await takeAttempt('k', 60_000); await takeAttempt('k', 60_000);
    await returnAttempt('k');
    expect((await takeAttempt('k', 60_000))?.count).toBe(2);
    await forgetAttempts('k');
    expect((await takeAttempt('k', 60_000))?.count).toBe(1);
  });
  it('reports nothing without a database, so the caller falls back', async () => {
    delete holder[CONTEXT];
    expect(await takeAttempt('k', 60_000)).toBeNull();
  });
});

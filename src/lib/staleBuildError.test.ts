import { describe, it, expect, vi, afterEach } from 'vitest';
import { isStaleBuildError, reloadOnceForStaleBuild } from './staleBuildError';

describe('isStaleBuildError', () => {
  it('recognises the errors a tab gets after a new release', () => {
    expect(isStaleBuildError(Object.assign(new Error('x'), { name: 'ChunkLoadError' }))).toBe(true);
    expect(isStaleBuildError(new Error('Loading chunk 123 failed.'))).toBe(true);
    expect(isStaleBuildError(new TypeError('Failed to fetch dynamically imported module: https://hub.delcargo.us/_next/static/chunks/a.js'))).toBe(true);
    expect(isStaleBuildError(new SyntaxError("Unexpected token '<'"))).toBe(true);
  });
  it('recognises the wording Turbopack uses', () => {
    expect(isStaleBuildError(new Error('Failed to load chunk /_next/static/chunks/a.js from module 1'))).toBe(true);
  });
  it('leaves ordinary errors alone', () => {
    expect(isStaleBuildError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isStaleBuildError(null)).toBe(false);
    expect(isStaleBuildError('boom')).toBe(false);
  });
});

describe('reloadOnceForStaleBuild', () => {
  const stale = new Error('Loading chunk 1 failed.');
  const setup = (answers: boolean) => {
    const reload = vi.fn();
    const stored = new Map<string, string>();
    vi.stubGlobal('window', { location: { href: 'https://hub.test/', reload } });
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); } });
    vi.stubGlobal('fetch', answers ? vi.fn(async () => ({ ok: true })) : vi.fn(async () => { throw new TypeError('offline'); }));
    return reload;
  };
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reloads once, not in a loop', async () => {
    const reload = setup(true);
    expect(await reloadOnceForStaleBuild(stale)).toBe(true);
    expect(await reloadOnceForStaleBuild(stale)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('does not reload twice for two crashes at once, or after the error screen is gone', async () => {
    const reload = setup(true);
    expect(await reloadOnceForStaleBuild(stale, () => true)).toBe(false);
    await Promise.all([reloadOnceForStaleBuild(stale), reloadOnceForStaleBuild(stale)]);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('stays put when the server does not answer, or the error is something else', async () => {
    const reload = setup(false);
    expect(await reloadOnceForStaleBuild(stale)).toBe(false);
    expect(await reloadOnceForStaleBuild(new Error('boom'))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

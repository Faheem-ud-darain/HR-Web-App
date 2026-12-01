import { describe, it, expect } from 'vitest';
import { THEME_BOOT_SCRIPT } from './themeBoot';

function run(opts: { native?: boolean; local?: Record<string, string>; session?: Record<string, string> }) {
  const attrs: Record<string, string> = {};
  const store = (o: Record<string, string> = {}) => ({ getItem: (k: string) => (k in o ? o[k] : null) });
  const win = { matchMedia: () => ({ matches: false }), Capacitor: opts.native ? { isNativePlatform: () => true } : undefined };
  new Function('window', 'localStorage', 'sessionStorage', 'document', THEME_BOOT_SCRIPT)(win, store(opts.local), store(opts.session), { documentElement: { setAttribute: (k: string, v: string) => { attrs[k] = v; } } });
  return attrs;
}

describe('THEME_BOOT_SCRIPT signed-in mark', () => {
  it('marks nothing for a signed-out visitor in a browser', () => {
    expect(run({})['data-signed-in']).toBeUndefined();
  });
  it('marks a browser with a saved sign-in (local or session storage)', () => {
    expect(run({ local: { user_email: 'a@x.us', user_role: 'hr' } })['data-signed-in']).toBe('1');
    expect(run({ session: { user_email: 'a@x.us', user_role: 'hr' } })['data-signed-in']).toBe('1');
  });
  it('always marks inside the native app, where the sign-in may only be in native storage yet', () => {
    expect(run({ native: true })['data-signed-in']).toBe('1');
  });
  it('still sets the theme', () => {
    expect(run({})['data-theme']).toBe('light');
  });
});

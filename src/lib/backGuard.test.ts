import { afterEach, describe, expect, it, vi } from 'vitest';
import { installBackGuard } from './backGuard';
import { popModal, pushModal, getModalCount } from './modalStack';

// A small stand-in for the browser's history: entries with a URL and state, and Back that fires popstate.
function fakeWindow(width = 390) {
  const entries: { url: string; state: Record<string, unknown> | null }[] = [{ url: '/home', state: null }, { url: '/tickets', state: null }];
  let at = 1;
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const emit = (type: string, e: unknown) => [...(listeners[type] || [])].forEach(l => l(e));
  const win = {
    matchMedia: () => ({ matches: width < 1024 }),
    location: { get href() { return entries[at].url; } },
    history: {
      get state() { return entries[at].state; },
      pushState(state: Record<string, unknown>, _title: string, url?: string) { entries.splice(at + 1); entries.push({ url: url ?? entries[at].url, state }); at += 1; },
      back() { if (at > 0) { at -= 1; emit('popstate', {}); } },
    },
    addEventListener: (type: string, l: (e: unknown) => void) => { (listeners[type] ||= []).push(l); },
    removeEventListener: (type: string, l: (e: unknown) => void) => { listeners[type] = (listeners[type] || []).filter(x => x !== l); },
    dispatchEvent: (e: { type: string }) => { emit(e.type, e); return true; },
    setTimeout: (fn: () => void) => { fn(); return 0; },
  };
  return { win: win as unknown as Window, url: () => entries[at].url, onEscape: (fn: () => void) => win.addEventListener('keydown', fn) };
}

vi.stubGlobal('KeyboardEvent', class { constructor(public type: string) {} });

let cleanup = () => {};
afterEach(() => { cleanup(); while (getModalCount()) popModal(); });

const setup = (width?: number) => { const f = fakeWindow(width); cleanup = installBackGuard(f.win); return f; };

describe('Back with something open', () => {
  it('closes it and stays on the page', () => {
    const f = setup();
    f.onEscape(() => popModal());
    pushModal();
    f.win.history.back();
    expect([getModalCount(), f.url()]).toEqual([0, '/tickets']);
    f.win.history.back();
    expect(f.url()).toBe('/home');
  });
  it('keeps holding Back for a dialog that must be answered', () => {
    const f = setup();
    pushModal();
    f.win.history.back();
    f.win.history.back();
    expect([getModalCount(), f.url()]).toEqual([1, '/tickets']);
  });
  it('closes one layer at a time', () => {
    const f = setup();
    f.onEscape(() => popModal());
    pushModal();
    pushModal();
    f.win.history.back();
    expect([getModalCount(), f.url()]).toEqual([1, '/tickets']);
    f.win.history.back();
    expect([getModalCount(), f.url()]).toEqual([0, '/tickets']);
  });
  it('needs only one Back after it was closed some other way', () => {
    const f = setup();
    pushModal();
    popModal();
    f.win.history.back();
    expect(f.url()).toBe('/home');
  });
  it('returns to the page it was on after choosing another from it, then carries on back', () => {
    const f = setup();
    pushModal();
    f.win.history.pushState({}, '', '/leaves');
    popModal();
    f.win.history.back();
    expect(f.url()).toBe('/tickets');
    f.win.history.back();
    expect(f.url()).toBe('/home');
  });
  it('adds nothing on a wide screen', () => {
    const f = setup(1366);
    pushModal();
    f.win.history.back();
    expect(f.url()).toBe('/home');
  });
});

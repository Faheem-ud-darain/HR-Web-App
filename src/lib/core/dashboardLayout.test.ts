import { describe, expect, it } from 'vitest';
import { changeLayout, cleanLayout, newerLayout, visibleCards, type CardSpec } from './dashboardLayout';

const specs: CardSpec[] = [
  { id: 'a', sizes: ['s', 'm'], size: 's' },
  { id: 'b', sizes: ['l', 'xl'], size: 'l' },
  { id: 'extra', sizes: ['s'], size: 's', off: true },
];

describe('the cards on a dashboard', () => {
  it('starts with the usual cards, without the optional ones', () => {
    expect(visibleCards(specs, null).map(c => c.id)).toEqual(['a', 'b']);
  });
  it('remembers order, size and removed cards, and shows cards added to the app later', () => {
    let layout = changeLayout(specs, null, { type: 'move', id: 'b', to: 'a' }, 1);
    layout = changeLayout(specs, layout, { type: 'resize', id: 'b', size: 'xl' }, 2);
    layout = changeLayout(specs, layout, { type: 'remove', id: 'a' }, 3);
    expect(visibleCards(specs, layout)).toEqual([{ id: 'b', size: 'xl' }]);
    expect(visibleCards([...specs, { id: 'new', sizes: ['s'], size: 's' }], layout).map(c => c.id)).toEqual(['b', 'new']);
    layout = changeLayout(specs, layout, { type: 'add', id: 'a' }, 4);
    expect(visibleCards(specs, layout).map(c => c.id)).toEqual(['b', 'a']);
    expect(layout.removed).toEqual([]);
  });
  it('keeps the place of a card that cannot be shown right now', () => {
    const layout = { at: 1, cards: [{ id: 'payslip', size: 's' as const }], removed: [] };
    expect(changeLayout(specs, layout, { type: 'remove', id: 'a' }, 2).cards.map(c => c.id)).toContain('payslip');
  });
  it('does not move an unavailable card when another one changes', () => {
    const layout = { at: 1, cards: [{ id: 'a', size: 's' as const }, { id: 'payslip', size: 's' as const }, { id: 'b', size: 'l' as const }], removed: [] };
    expect(changeLayout(specs, layout, { type: 'resize', id: 'b', size: 'xl' }, 2).cards.map(c => c.id)).toEqual(['a', 'payslip', 'b']);
  });
  it('does not take a built-in property name as a size', () => {
    expect(cleanLayout({ cards: [{ id: 'a', size: 'constructor' }, { id: 'b', size: 'toString' }], removed: [] })?.cards).toEqual([]);
  });
  it('falls back to the usual size for a size the card does not come in', () => {
    expect(visibleCards(specs, { at: 1, cards: [{ id: 'a', size: 'xxl' }], removed: ['b'] })).toEqual([{ id: 'a', size: 's' }]);
  });
  it('stores nothing but a readable layout', () => {
    expect(cleanLayout('x')).toBeNull();
    expect(cleanLayout({ cards: {}, removed: [] })).toBeNull();
    expect(cleanLayout({ at: 5, cards: [{ id: 'a', size: 's' }, { id: 'a', size: 'm' }, { id: '<x>', size: 's' }, { id: 'b', size: 'huge' }, null], removed: ['a', 'c', 7] }))
      .toEqual({ at: 5, cards: [{ id: 'a', size: 's' }], removed: ['c'] });
  });
  it('takes whichever copy was saved last', () => {
    const old = { at: 1, cards: [], removed: [] };
    const fresh = { at: 2, cards: [], removed: [] };
    expect(newerLayout(old, fresh)).toBe(fresh);
    expect(newerLayout(fresh, null)).toBe(fresh);
  });
});

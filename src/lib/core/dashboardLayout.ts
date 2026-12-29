// Which cards a person keeps on their dashboard, in what order and how big. Pure, so the server can check what it is
// asked to store and the page can be tested without a browser.

/** The only sizes a card can be: columns × rows on the desktop grid (a phone has two columns). */
export const CARD_SIZES = {
  s: { label: 'Small', className: 'col-span-1 row-span-1' },
  m: { label: 'Wide', className: 'col-span-2 row-span-1' },
  l: { label: 'Large', className: 'col-span-2 row-span-2' },
  xl: { label: 'Full width', className: 'col-span-2 lg:col-span-4 row-span-2' },
  xxl: { label: 'Extra large', className: 'col-span-2 lg:col-span-4 row-span-4' },
} as const;
export type CardSize = keyof typeof CARD_SIZES;

export type PlacedCard = { id: string; size: CardSize };
export type DashboardLayout = { at: number; cards: PlacedCard[]; removed: string[] };
/** What the page offers: its cards in their usual order, and the sizes each one looks right in. */
export type CardSpec = { id: string; sizes: CardSize[]; size: CardSize; off?: boolean };

const MAX_CARDS = 40;
const isId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v);

/** A stored or submitted layout with anything unreadable left out; null when it is not a layout at all. */
export function cleanLayout(value: unknown): DashboardLayout | null {
  if (!value || typeof value !== 'object') return null;
  const { at, cards, removed } = value as Record<string, unknown>;
  if (!Array.isArray(cards) || !Array.isArray(removed)) return null;
  const seen = new Set<string>();
  const placed: PlacedCard[] = [];
  for (const card of cards.slice(0, MAX_CARDS)) {
    const { id, size } = (card ?? {}) as Record<string, unknown>;
    if (!isId(id) || seen.has(id) || typeof size !== 'string' || !Object.prototype.hasOwnProperty.call(CARD_SIZES, size)) continue;
    seen.add(id);
    placed.push({ id, size: size as CardSize });
  }
  return {
    at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
    cards: placed,
    removed: [...new Set(removed.filter(isId))].filter(id => !seen.has(id)).slice(0, MAX_CARDS),
  };
}

/** Of two copies (this device's and the account's), the one saved last. */
export function newerLayout(a: DashboardLayout | null, b: DashboardLayout | null): DashboardLayout | null {
  if (!a || !b) return a ?? b;
  return b.at > a.at ? b : a;
}

/** The cards to draw: the person's own order and sizes, then any card added to the app since they last saved. */
export function visibleCards(specs: CardSpec[], layout: DashboardLayout | null): PlacedCard[] {
  const byId = new Map(specs.map(s => [s.id, s]));
  const kept = (layout?.cards ?? []).flatMap(card => {
    const spec = byId.get(card.id);
    return spec ? [{ id: card.id, size: spec.sizes.includes(card.size) ? card.size : spec.size }] : [];
  });
  const known = new Set([...(layout?.cards ?? []).map(c => c.id), ...(layout?.removed ?? [])]);
  return [...kept, ...specs.filter(s => !s.off && !known.has(s.id)).map(s => ({ id: s.id, size: s.size }))];
}

export type LayoutChange =
  | { type: 'remove'; id: string }
  | { type: 'add'; id: string }
  | { type: 'resize'; id: string; size: CardSize }
  /** Puts a card where another one is, among the cards on screen. */
  | { type: 'move'; id: string; to: string };

/**
 * The layout after one change. Cards this page cannot show right now (a payslip not loaded yet, a team card for someone
 * who stopped leading) keep their place in what is stored.
 */
export function changeLayout(specs: CardSpec[], layout: DashboardLayout | null, change: LayoutChange, at = Date.now()): DashboardLayout {
  const offered = new Set(specs.map(s => s.id));
  const shown = visibleCards(specs, layout);
  let cards = shown;
  let removed = layout?.removed ?? [];
  if (change.type === 'remove') {
    cards = shown.filter(c => c.id !== change.id);
    removed = [...removed, change.id];
  } else if (change.type === 'add') {
    const spec = specs.find(s => s.id === change.id);
    if (spec && !shown.some(c => c.id === spec.id)) cards = [...shown, { id: spec.id, size: spec.size }];
    removed = removed.filter(id => id !== change.id);
  } else if (change.type === 'resize') {
    cards = shown.map(c => (c.id === change.id ? { ...c, size: change.size } : c));
  } else {
    const from = shown.findIndex(c => c.id === change.id);
    const to = shown.findIndex(c => c.id === change.to);
    if (from >= 0 && to >= 0 && from !== to) {
      cards = [...shown];
      cards.splice(to, 0, ...cards.splice(from, 1));
    }
  }
  // Back into the places they held, so changing one card does not quietly move another that is not on screen.
  const merged = [...cards];
  (layout?.cards ?? []).forEach((card, i) => { if (!offered.has(card.id)) merged.splice(Math.min(i, merged.length), 0, card); });
  return { at, cards: merged, removed };
}

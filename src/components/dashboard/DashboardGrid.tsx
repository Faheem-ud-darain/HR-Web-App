'use client';

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, PencilSimpleIcon, PlusIcon, XIcon } from '@/components/ui/icons';
import { CARD_SIZES, visibleCards, type CardSpec } from '@/lib/core/dashboardLayout';
import { useDashboardLayout } from '@/hooks/useDashboardLayout';

export type DashboardCard = CardSpec & {
  title: string;
  /** The card itself. It is stretched to the chosen size and scrolls if it holds more. */
  content: React.ReactNode;
  /** A card that owns a dialog a button elsewhere opens: kept running, unseen, while it is off the dashboard. */
  keepMounted?: boolean;
  /** Fills the card with the brand orange or black, to make one number stand out. */
  tone?: 'orange' | 'ink';
};

// The dashboard: cards on a fixed grid, which each person arranges for themselves. "Customise" shows on every card the
// sizes it comes in, arrows to move it (or drag it) and a button to take it off; removed cards wait under "Add card".
export function DashboardGrid({ cards }: { cards: DashboardCard[] }) {
  // Only which card and what size is ever stored: what the cards show never reaches the layout.
  const specs: CardSpec[] = cards.map(({ id, sizes, size, off }) => ({ id, sizes, size, off }));
  const { layout, change, reset, cancel, save, failed } = useDashboardLayout(specs);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);

  const byId = new Map(cards.map(c => [c.id, c]));
  const placed = visibleCards(specs, layout);
  const off = cards.filter(c => !placed.some(p => p.id === c.id));
  const finish = (keep: boolean) => { setEditing(false); setAdding(false); if (keep) save(); else cancel(); };
  const toolButton = 'h-9 min-w-9 px-2 grid place-items-center rounded-full text-xs font-bold text-white hover:bg-white/15 disabled:opacity-30';

  return (
    // While arranging, room is left under the last card for the floating buttons.
    <section aria-label="Dashboard cards" className={`space-y-3 ${editing ? 'pb-24' : ''}`}>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {failed && <p role="alert" className="mr-auto text-xs font-semibold text-rose-600">Your layout could not be saved to your account. It is kept on this device.</p>}
        {editing ? (
          <>
            <p className="mr-auto text-xs font-semibold text-slate-500">Drag or use the arrows to move cards.</p>
            <Button variant="ghost" size="sm" onClick={reset}>Reset</Button>
            <Button variant="outline" size="sm" onClick={() => setAdding(true)} disabled={off.length === 0}><PlusIcon className="h-4 w-4" aria-hidden="true" /> Add card</Button>
          </>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}><PencilSimpleIcon className="h-4 w-4" aria-hidden="true" /> Customise</Button>
        )}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 grid-flow-row auto-rows-[11.5rem] gap-3 md:gap-4">
        {placed.map((card, i) => {
          const spec = byId.get(card.id)!;
          return (
            <div
              key={card.id}
              data-card={card.id}
              className={`relative min-w-0 min-h-0 ${CARD_SIZES[card.size].className} ${editing ? 'cursor-move' : ''} ${dragged === card.id ? 'opacity-50' : ''}`}
              draggable={editing}
              onDragStart={e => { setDragged(card.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', card.id); }}
              onDragEnd={() => setDragged(null)}
              onDragOver={e => { if (dragged && dragged !== card.id) e.preventDefault(); }}
              onDrop={e => { e.preventDefault(); if (dragged) change({ type: 'move', id: dragged, to: card.id }); setDragged(null); }}
            >
              <div className={`dash-cell ${spec.tone ? `dash-${spec.tone}` : ''}`} inert={editing}>{spec.content}</div>
              {editing && (
                <div role="group" aria-label={`Arrange ${spec.title}`} className="absolute inset-0 rounded-3xl ring-2 ring-inset ring-orange-500 bg-slate-900/10 flex flex-col items-center justify-center gap-2 p-2">
                  <p className="max-w-full truncate rounded-full bg-white px-3 py-1 text-xs font-bold text-slate-900 shadow">{spec.title}</p>
                  <div className="flex flex-wrap justify-center items-center gap-1 rounded-3xl bg-black/85 p-1 shadow-lg">
                    <button type="button" aria-label={`Move ${spec.title} earlier`} disabled={i === 0} onClick={() => change({ type: 'move', id: card.id, to: placed[i - 1].id })} className={toolButton}><ArrowLeftIcon className="h-4 w-4" /></button>
                    {spec.sizes.length > 1 && spec.sizes.map(size => (
                      <button key={size} type="button" aria-pressed={card.size === size} aria-label={`${CARD_SIZES[size].label} size`} onClick={() => change({ type: 'resize', id: card.id, size })} className={`${toolButton} ${card.size === size ? 'bg-orange-600 hover:bg-orange-600' : ''}`}>{size.toUpperCase()}</button>
                    ))}
                    <button type="button" aria-label={`Move ${spec.title} later`} disabled={i === placed.length - 1} onClick={() => change({ type: 'move', id: card.id, to: placed[i + 1].id })} className={toolButton}><ArrowRightIcon className="h-4 w-4" /></button>
                    <button type="button" aria-label={`Remove ${spec.title}`} onClick={() => change({ type: 'remove', id: card.id })} className={toolButton}><XIcon className="h-4 w-4" /></button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="hidden">{off.filter(c => c.keepMounted).map(c => <React.Fragment key={c.id}>{c.content}</React.Fragment>)}</div>

      {/* On the page itself, so no animated parent can stop it floating. On phones it sits above the tab bar, left of Del. */}
      {editing && createPortal(
        <div role="group" aria-label="Save dashboard changes" className="fixed z-[44] bottom-[calc(6.5rem+env(safe-area-inset-bottom))] left-4 right-24 flex gap-2 rounded-full border border-slate-200 bg-white/90 p-2 shadow-xl backdrop-blur-xl md:bottom-6 md:left-1/2 md:right-auto md:w-80 md:-translate-x-1/2">
          <Button variant="outline" className="flex-1" onClick={() => finish(false)}><XIcon className="h-4 w-4" aria-hidden="true" /> Cancel</Button>
          <Button variant="primary" className="flex-1" onClick={() => finish(true)}><CheckIcon className="h-4 w-4" aria-hidden="true" /> Save</Button>
        </div>,
        document.body,
      )}

      <Modal isOpen={adding && off.length > 0} onClose={() => setAdding(false)} title="Add card" className="md:max-w-md">
        <ul className="divide-y divide-slate-100">
          {off.map(card => (
            <li key={card.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-sm font-semibold text-slate-900">{card.title}</span>
              <Button variant="outline" size="sm" aria-label={`Add ${card.title}`} onClick={() => change({ type: 'add', id: card.id })}><PlusIcon className="h-4 w-4" aria-hidden="true" /> Add</Button>
            </li>
          ))}
        </ul>
      </Modal>
    </section>
  );
}

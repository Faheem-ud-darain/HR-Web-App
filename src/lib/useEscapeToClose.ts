'use client';

import { useEffect, useRef } from 'react';

// Escape closes one thing at a time: whatever was opened last. Every dialog, popup and menu listens on window, so
// without an order a single press (or a phone's Back, which arrives as Escape, see lib/backGuard) closes a
// confirmation together with the dialog underneath it.
const open: symbol[] = [];

/** Registers an open layer. `onKey` calls `close` only while this layer is the top one. */
export function escapeLayer(close: () => void) {
  const id = Symbol('layer');
  open.push(id);
  return {
    onKey(e: { key: string; defaultPrevented: boolean; preventDefault: () => void }) {
      if (e.key !== 'Escape' || e.defaultPrevented || open[open.length - 1] !== id) return;
      e.preventDefault(); // so a layer underneath, asked after this one has gone, leaves the press alone
      close();
    },
    remove() {
      const at = open.indexOf(id);
      if (at >= 0) open.splice(at, 1);
    },
  };
}

/** A layer that must be answered (`dismissible` false) still holds Escape, so nothing underneath closes either. */
export function useEscapeToClose(active: boolean, onClose: () => void, dismissible = true) {
  const close = useRef(() => {});
  useEffect(() => { close.current = dismissible ? onClose : () => {}; });
  useEffect(() => {
    if (!active) return;
    const layer = escapeLayer(() => close.current());
    window.addEventListener('keydown', layer.onKey);
    return () => { window.removeEventListener('keydown', layer.onKey); layer.remove(); };
  }, [active]);
}

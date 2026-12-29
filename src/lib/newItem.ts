import { useEffect } from 'react';

// "New task" and "New ticket" can be asked for from anywhere (the phone menu). The page that owns the dialog opens it:
// at once if it is already on screen, or when it arrives. The request is forgotten after a few seconds, so a page
// visited much later does not pop a dialog nobody asked for.
export type NewItem = 'task' | 'ticket';
const EVENT = 'dc:new-item';
const WAIT_MS = 10_000;
let pending: { kind: NewItem; at: number } | null = null;

export function requestNew(kind: NewItem) {
  pending = { kind, at: Date.now() };
  window.dispatchEvent(new Event(EVENT));
}

/** True once for a waiting request of this kind. */
export function takeRequest(kind: NewItem, now = Date.now()): boolean {
  if (pending?.kind !== kind) return false;
  const fresh = now - pending.at < WAIT_MS;
  pending = null;
  return fresh;
}

export function useNewRequest(kind: NewItem, open: () => void) {
  useEffect(() => {
    const take = () => { if (takeRequest(kind)) open(); };
    take();
    window.addEventListener(EVENT, take);
    return () => window.removeEventListener(EVENT, take);
  }, [kind, open]);
}

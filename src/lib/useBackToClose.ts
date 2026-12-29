'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { getModalCount } from '@/lib/modalStack';

const FLAG = '__overlayOpen';
/** Below Tailwind's `lg`, where the panel this is used for covers the whole screen. */
const OVERLAY_QUERY = '(max-width: 1023px)';

function watchWidth(changed: () => void) {
  const query = window.matchMedia(OVERLAY_QUERY);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
}

/**
 * Makes Back close a full-screen panel instead of leaving the page. The panel must already be registered with
 * modalStack. Opening it adds a history step, which covers the browser's Back and the phone's swipe; the
 * Android app's Back button arrives as an Escape key press (NativeBackButtonHandler).
 *
 * Returns the function for the panel's own back arrow, so that using it also removes the history step.
 */
export function useBackToClose(open: boolean, close: () => void): () => void {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  // Followed live, so turning a tablet to portrait with the panel open still gets the history step.
  const isOverlay = useSyncExternalStore(watchWidth, () => window.matchMedia(OVERLAY_QUERY).matches, () => false);
  // history.back() finishes later; a second tap before then must not go back a second page.
  const goingBack = useRef(false);

  const requestClose = useCallback(() => {
    if (goingBack.current) return;
    // With a history step in place, go back and let the popstate listener do the closing.
    if (window.history.state?.[FLAG]) {
      goingBack.current = true;
      window.history.back();
    } else closeRef.current();
  }, []);

  // With the panel closed, its history step is left over: the page was left while it was open and came back to,
  // or Forward returned to it. Step off it, so the next Back is not one that appears to do nothing. The entry is
  // unmarked first, so it is stepped off only once: otherwise Forward could never get past it.
  useEffect(() => {
    if (open) return;
    const skipLeftover = () => {
      if (!window.history.state?.[FLAG] || goingBack.current) return;
      goingBack.current = true;
      window.addEventListener('popstate', () => { goingBack.current = false; }, { once: true });
      // The rest of the state is Next's own, which has to stay for it to restore the page.
      window.history.replaceState({ ...window.history.state, [FLAG]: false }, '');
      window.history.back();
    };
    skipLeftover();
    window.addEventListener('popstate', skipLeftover);
    return () => window.removeEventListener('popstate', skipLeftover);
  }, [open]);

  useEffect(() => {
    // A step added while narrow is still honoured after the screen gets wider.
    if (!open || (!isOverlay && !window.history.state?.[FLAG])) return;
    // Checked first, so running this effect twice (React strict mode) never adds two steps.
    if (!window.history.state?.[FLAG]) window.history.pushState({ [FLAG]: true }, '');

    const onPop = () => {
      goingBack.current = false;
      // Back with a dialog or photo viewer above the panel closes that, and the panel keeps its history step.
      if (getModalCount() > 1) {
        window.history.pushState({ [FLAG]: true }, '');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return;
      }
      closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      // More than one means a dialog or photo viewer is open above the panel: Escape belongs to that.
      // The same for the assistant's window, which floats above the panel without counting as a dialog of ours.
      if (e.key === 'Escape' && getModalCount() === 1 && !document.querySelector('[role="dialog"]:not([aria-modal="true"]):not([inert])')) requestClose();
    };
    window.addEventListener('popstate', onPop);
    // Capture phase: count the open dialogs before any of them reacts to this key press.
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, isOverlay, requestClose]);

  return requestClose;
}

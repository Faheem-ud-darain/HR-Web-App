'use client';

import { useCallback, useEffect, useRef } from 'react';
import { getModalCount } from '@/lib/modalStack';

const FLAG = '__overlayOpen';
/** Below Tailwind's `lg`, where the panel this is used for covers the whole screen. */
const OVERLAY_QUERY = '(max-width: 1023px)';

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

  const requestClose = useCallback(() => {
    // With a history step in place, go back and let the popstate listener do the closing.
    if (window.history.state?.[FLAG]) window.history.back();
    else closeRef.current();
  }, []);

  useEffect(() => {
    if (!open || !window.matchMedia(OVERLAY_QUERY).matches) return;
    // Checked first, so running this effect twice (React strict mode) never adds two steps.
    if (!window.history.state?.[FLAG]) window.history.pushState({ [FLAG]: true }, '');

    const onPop = () => closeRef.current();
    const onKey = (e: KeyboardEvent) => {
      // More than one means a dialog or photo viewer is open above the panel: Escape belongs to that.
      if (e.key === 'Escape' && getModalCount() === 1) requestClose();
    };
    window.addEventListener('popstate', onPop);
    // Capture phase: count the open dialogs before any of them reacts to this key press.
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, requestClose]);

  return requestClose;
}

'use client';

import { useEffect } from 'react';
import { getModalCount, subscribeModalStack } from '@/lib/modalStack';

const FLAG = '__overlayOpen';
/** Phones and small tablets: where a dialog, the menu or an open ticket covers the screen and Back should close it. */
const OVERLAY_QUERY = '(max-width: 1023px)';

/**
 * Makes Back close whatever is open (anything registered with modalStack) instead of leaving the page. Opening one
 * adds a history step, which covers the browser's Back and the phone's swipe; each Back is passed on as an Escape
 * key press, which is what every overlay already closes on. The Android app's button sends Escape itself.
 *
 * Closing by other means (its X, a tap outside, choosing a page) leaves the step behind rather than calling
 * history.back(), which would race a navigation started at the same moment. A Back that would only land on the
 * same page because of that leftover step is carried on one further.
 */
export function installBackGuard(win: Window): () => void {
  const narrow = () => win.matchMedia(OVERLAY_QUERY).matches;
  const onStep = () => !!win.history.state?.[FLAG];
  // The address of the history step while we are on it, or were until moving on from it without Back.
  let stepHref: string | null = onStep() ? win.location.href : null;

  const addStep = () => {
    // Checked first, so there is only ever one, however many things are open.
    if (!onStep()) win.history.pushState({ [FLAG]: true }, '');
    stepHref = win.location.href;
  };

  const unsubscribe = subscribeModalStack(count => { if (count > 0 && narrow()) addStep(); });

  const onPop = () => {
    const left = stepHref;
    stepHref = onStep() ? win.location.href : null;
    if (left === null) return;
    if (getModalCount() > 0) {
      win.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      // Still something open (a second dialog, or one that must be answered): give Back its step again.
      win.setTimeout(() => { if (getModalCount() > 0) addStep(); }, 0);
    } else if (!onStep() && left === win.location.href) {
      win.history.back();
    }
  };
  win.addEventListener('popstate', onPop);

  return () => {
    unsubscribe();
    win.removeEventListener('popstate', onPop);
  };
}

export function BackGuard() {
  useEffect(() => installBackGuard(window), []);
  return null;
}

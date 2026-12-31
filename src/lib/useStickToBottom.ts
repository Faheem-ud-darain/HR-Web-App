import { useCallback, useEffect, useRef, type RefObject } from 'react';

const NEAR_BOTTOM_PX = 120;

// Keeps a message thread scrolled to its newest message, but only while the reader is already at (or near)
// the bottom, so a poll that brings in a reply never drags someone away from the older message they are
// reading. `change` is whatever changes when the thread gets new content; `resetKey` identifies which thread
// is open (switching thread always jumps to the bottom). Smooth scrolling is skipped for people who ask their
// device for reduced motion. The reader also stays at the bottom when the thread itself gets shorter or taller
// (the phone keyboard opening). Returns a jump to the bottom, for when the reader sends something of their own.
export function useStickToBottom(ref: RefObject<HTMLElement | null>, change: unknown, resetKey: unknown) {
  const pinned = useRef(true);
  const lastReset = useRef(resetKey);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => { pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX; };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [ref, resetKey]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let height: number | null = null;
    // The height inside the padding, so a floating message box that grows (and pads the thread) counts too. Only a
    // change of height: the call made on starting to watch must not cut a smooth scroll short.
    const watcher = new ResizeObserver(entries => {
      const next = entries[0].contentRect.height;
      const changed = height !== null && next !== height;
      height = next;
      if (changed && pinned.current) el.scrollTop = el.scrollHeight;
    });
    watcher.observe(el);
    // A picture that loads after the jump makes the thread longer without resizing it.
    const onLoad = () => { if (pinned.current) el.scrollTop = el.scrollHeight; };
    el.addEventListener('load', onLoad, true);
    return () => {
      watcher.disconnect();
      el.removeEventListener('load', onLoad, true);
    };
  }, [ref, change, resetKey]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reset = lastReset.current !== resetKey;
    lastReset.current = resetKey;
    if (!reset && !pinned.current) return;
    const calm = reset || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: calm ? 'auto' : 'smooth' });
    pinned.current = true;
  }, [ref, change, resetKey]);

  // Instant: a smooth scroll reports positions on the way down, which would count as having scrolled away.
  return useCallback(() => {
    pinned.current = true;
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [ref]);
}

// The phone conversation screens float their header and message box over the thread, so messages scroll underneath the
// glass. Each bar reports its height to the card around it as a CSS variable, which the thread uses as padding: the bars
// grow (a two-line draft, an attached file, the phone's notch) without ever hiding a message behind them.
const floating = (name: '--float-top' | '--float-bottom') => (bar: HTMLElement | null) => {
  const card = bar?.parentElement;
  if (!bar || !card || typeof ResizeObserver === 'undefined') return;
  const report = () => card.style.setProperty(name, `${bar.offsetHeight}px`);
  report(); // now, so the thread is already padded when it first scrolls to the newest message
  const watcher = new ResizeObserver(report);
  watcher.observe(bar);
  return () => {
    watcher.disconnect();
    card.style.removeProperty(name);
  };
};

/** Ref for the floating header. */
export const floatingTop = floating('--float-top');
/** Ref for the floating message box. */
export const floatingBottom = floating('--float-bottom');

// Anything (a menu item, an error screen) can ask the one "Report a problem" popup to open.
const EVENT = 'delcargo:report-problem';
export const openProblemReport = (): void => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT)); };
export const onOpenProblemReport = (fn: () => void): (() => void) => {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
};

// Set while that popup is showing, so nothing reloads the page under a half-written note.
let showing = false;
const waiting: (() => void)[] = [];
export const setProblemReportShowing = (value: boolean): void => {
  showing = value;
  if (!value) waiting.splice(0).forEach(done => done());
};
export const isProblemReportShowing = (): boolean => showing;
/** Resolves once the popup is not showing: at once if it is closed already. */
export const whenProblemReportClosed = (): Promise<void> => (showing ? new Promise(done => { waiting.push(done); }) : Promise.resolve());

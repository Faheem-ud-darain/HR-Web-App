/** What stays in the message box once `sent` has gone: anything typed after it while it was on its way. */
export const remainingDraft = (current: string, sent: string): string =>
  current.startsWith(sent) ? current.slice(sent.length).trimStart() : current;

/** What stays in the message box once `sent` has gone: anything typed after it while it was on its way. */
export const remainingDraft = (current: string, sent: string): string =>
  current.startsWith(sent) ? current.slice(sent.length).trimStart() : current;

/** Whether "@name" is still written in `text` (and is not just the start of a longer name). */
export const stillMentions = (text: string, name: string): boolean =>
  new RegExp(`@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(text);

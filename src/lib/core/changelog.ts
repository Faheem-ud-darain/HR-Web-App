// Plain TypeScript. The rules behind "What's New": the entries are written in code (lib/changelogEntries.ts), newest first, and a
// person has seen them up to one entry id.

export type ChangelogPreviewKind = 'stack' | 'dates' | 'readmore' | 'layout' | 'dashboard' | 'profile' | 'landing' | 'theme' | 'motion' | 'phone' | 'arrange' | 'menu' | 'chat' | 'back' | 'resubmit';

/** A release: a named group of entries shown together on the changelog page. */
export interface ChangelogUpdate {
  id: string;
  /** "Update 3" */
  name: string;
  /** "Made for phones" */
  tagline: string;
  /** "October 30, 2026" */
  when: string;
  /** Already old news: it stays on the changelog page, without the badge, and never pops up. */
  read?: boolean;
  entries: ChangelogEntry[];
}

export interface ChangelogEntry {
  /** Stable and unique; also what "seen up to here" is remembered by. */
  id: string;
  title: string;
  /** Two short lines for the card. */
  summary: string;
  /** Which animated mini-preview sits at the top of the card. */
  preview: ChangelogPreviewKind;
  /** The full details, one point each, for "Read more" and the changelog page. */
  details: string[];
}

/** The entries newer than the one the person last saw (all of them when they have seen none, or when that entry is no longer listed). */
export function unseenEntries(entries: ChangelogEntry[], lastSeenId: string | null): ChangelogEntry[] {
  const at = lastSeenId ? entries.findIndex(e => e.id === lastSeenId) : -1;
  return at < 0 ? entries : entries.slice(0, at);
}

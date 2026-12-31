import { describe, expect, it } from 'vitest';
import { CHANGELOG, CHANGELOG_UPDATES, LATEST_CHANGELOG_ID, POPUP_CHANGELOG } from './changelogEntries';
import { unseenEntries } from './core/changelog';

const retired = CHANGELOG_UPDATES.filter(u => u.read).flatMap(u => u.entries);

describe('the What\'s New popup', () => {
  it('never offers an entry of a read update, whatever the person last saw', () => {
    for (const seen of [null, 'gone', ...retired.map(e => e.id)]) {
      expect(unseenEntries(POPUP_CHANGELOG, seen)).toEqual(POPUP_CHANGELOG);
    }
  });
  it('offers nothing once the newest has been seen', () => {
    expect(unseenEntries(POPUP_CHANGELOG, LATEST_CHANGELOG_ID)).toEqual([]);
  });
  it('has entry ids that never repeat', () => {
    expect(new Set(CHANGELOG.map(e => e.id)).size).toBe(CHANGELOG.length);
  });
});

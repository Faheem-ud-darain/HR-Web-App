'use client';

import { useEffect } from 'react';
import { hrActions, type Announcement } from '@/lib/hrData';
import { ignoreNoReply } from '@/lib/issueReports/capture';

// Records the listed announcements as viewed, and draws nothing. markAnnouncementsSeen hands over what had been viewed
// before it writes, and writes nothing when all are recorded, so it is safe to call every time the list changes and to
// repeat after a dropped connection.
export function MarkAnnouncementsSeen({ announcements, email, onBefore }: { announcements: Announcement[]; email?: string; onBefore: (before: Record<string, string[]>) => void }) {
  useEffect(() => {
    if (!email || announcements.length === 0) return;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const mark = () => void hrActions.markAnnouncementsSeen(announcements, email, onBefore).catch(err => {
      ignoreNoReply(err);
      if (!left) retry = setTimeout(mark, 30_000);
    });
    mark();
    return () => { left = true; clearTimeout(retry); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [announcements.length, email]);
  return null;
}

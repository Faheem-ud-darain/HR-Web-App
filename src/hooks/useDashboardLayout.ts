'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { updateProfileSelf, useProfileSelf } from '@/lib/hr/profiles';
import { changeLayout, cleanLayout, newerLayout, type CardSpec, type DashboardLayout, type LayoutChange } from '@/lib/core/dashboardLayout';
import { useSessionEmail } from '@/lib/useSession';
import { getSessionEmail } from '@/lib/session';

const read = (key: string): DashboardLayout | null => {
  if (typeof window === 'undefined') return null;
  try { return cleanLayout(JSON.parse(window.localStorage.getItem(key) || 'null')); } catch { return null; }
};

// One save at a time, in the order asked: an earlier one arriving late would put the old arrangement back.
let saving: Promise<unknown> = Promise.resolve();

// A person's own dashboard layout. It is kept on their account, so it follows them to another device, with a copy on
// this one so the page does not rearrange itself while the account is loading (and for accounts with no profile).
export function useDashboardLayout(specs: CardSpec[]) {
  const email = (useSessionEmail() || '').toLowerCase();
  const key = `dc-dashboard:${email}`;
  const { data: mine } = useProfileSelf();
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState<{ email: string; layout: DashboardLayout } | null>(null);
  const stored = cleanLayout(mine?.dashboardLayout);
  // Changes being tried out: nothing is kept until they are saved, so cancelling only has to drop them.
  const [draft, setDraft] = useState<{ email: string; layout: DashboardLayout } | null>(null);
  // An edit belongs to whoever made it: another account signing in on this browser must not inherit it.
  // The later of this device's copy and the account's, so a newer arrangement from another device takes over.
  const kept = newerLayout(edited?.email === email ? edited.layout : read(key), stored);
  const layout = draft?.email === email ? draft.layout : kept;
  const [failed, setFailed] = useState(false);

  const keep = (next: DashboardLayout) => {
    setEdited({ email, layout: next });
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode: the account copy remains */ }
  };
  return {
    layout,
    failed,
    change: (change: LayoutChange) => setDraft({ email, layout: changeLayout(specs, layout, change) }),
    reset: () => setDraft({ email, layout: { at: Date.now(), cards: [], removed: [] } }),
    cancel: () => setDraft(null),
    /** Keeps the arrangement and sends it to the account: also one an earlier visit could not send. */
    save: () => {
      setDraft(null);
      if (!layout) return;
      // A change made here is newer than every copy seen so far, even when this device's clock is behind.
      const next = layout === kept ? layout : { ...layout, at: Math.max(layout.at, (kept?.at ?? 0) + 1) };
      if (next !== layout) keep(next);
      // The account's arrangement could not be read: sending now might replace a newer one, so it waits for a later save.
      if (mine?.dashboardLayoutUnknown) {
        setFailed(true);
        void queryClient.invalidateQueries({ queryKey: ['profile_self', email] });
        return;
      }
      if (stored && stored.at >= next.at) return;
      setFailed(false);
      saving = saving.then(async () => {
        try {
          if ((getSessionEmail() || '').toLowerCase() !== email) return;
          await updateProfileSelf({ dashboardLayout: next });
          queryClient.setQueryData(['profile_self', email], (old: object | null | undefined) => (old ? { ...old, dashboardLayout: next } : old));
        } catch {
          setFailed(true);
          // It may have been refused for a newer one: fetching the account again brings that one in.
          void queryClient.invalidateQueries({ queryKey: ['profile_self', email] });
        }
      });
    },
  };
}

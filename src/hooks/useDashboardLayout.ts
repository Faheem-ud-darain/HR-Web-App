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
  // An edit belongs to whoever made it: another account signing in on this browser must not inherit it.
  const layout = edited?.email === email ? edited.layout : newerLayout(read(key), stored);
  const [failed, setFailed] = useState(false);

  const keep = (next: DashboardLayout) => {
    setEdited({ email, layout: next });
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode: the account copy remains */ }
  };
  return {
    layout,
    failed,
    change: (change: LayoutChange) => keep(changeLayout(specs, layout, change)),
    reset: () => keep({ at: Date.now(), cards: [], removed: [] }),
    /** Sends the arrangement to the account once editing is done: also one an earlier visit could not send. */
    save: () => {
      if (!layout || (stored && stored.at >= layout.at)) return;
      setFailed(false);
      saving = saving.then(async () => {
        try {
          if ((getSessionEmail() || '').toLowerCase() !== email) return;
          await updateProfileSelf({ dashboardLayout: layout });
          queryClient.setQueryData(['profile_self', email], (old: object | null | undefined) => (old ? { ...old, dashboardLayout: layout } : old));
        } catch {
          setFailed(true);
        }
      });
    },
  };
}

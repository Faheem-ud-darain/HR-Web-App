'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { updateProfileSelf, useProfileSelf } from '@/lib/hr/profiles';
import { changeLayout, cleanLayout, newerLayout, type CardSpec, type DashboardLayout, type LayoutChange } from '@/lib/core/dashboardLayout';
import { useSessionEmail } from '@/lib/useSession';

const read = (key: string): DashboardLayout | null => {
  if (typeof window === 'undefined') return null;
  try { return cleanLayout(JSON.parse(window.localStorage.getItem(key) || 'null')); } catch { return null; }
};

// A person's own dashboard layout. It is kept on their account, so it follows them to another device, with a copy on
// this one so the page does not rearrange itself while the account is loading (and for accounts with no profile).
export function useDashboardLayout(specs: CardSpec[]) {
  const email = (useSessionEmail() || '').toLowerCase();
  const key = `dc-dashboard:${email}`;
  const { data: mine } = useProfileSelf();
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState<DashboardLayout | null>(null);
  const layout = edited ?? newerLayout(read(key), cleanLayout(mine?.dashboardLayout));
  const [failed, setFailed] = useState(false);

  const keep = (next: DashboardLayout) => {
    setEdited(next);
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode: the account copy remains */ }
  };
  return {
    layout,
    failed,
    change: (change: LayoutChange) => keep(changeLayout(specs, layout, change)),
    reset: () => keep({ at: Date.now(), cards: [], removed: [] }),
    /** Sends the arrangement to the account, once editing is done. */
    save: async () => {
      if (!edited) return;
      setFailed(false);
      try {
        await updateProfileSelf({ dashboardLayout: edited });
        queryClient.setQueryData(['profile_self'], (old: object | null | undefined) => (old ? { ...old, dashboardLayout: edited } : old));
      } catch {
        setFailed(true);
      }
    },
  };
}

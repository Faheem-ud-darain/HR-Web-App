'use client';

// One notice for every screen: something on it could not be loaded, so an empty list or a missing figure is not the truth. Reads React
// Query's cache, so a new screen is covered without doing anything. Goes away by itself when a later refresh succeeds.
import { useCallback, useSyncExternalStore } from 'react';
import { useQueryClient, type Query } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';

const failedOnScreen = (query: Query) => query.state.status === 'error' && query.getObserversCount() > 0;

export function LoadErrorBanner() {
  const client = useQueryClient();
  const failed = useSyncExternalStore(
    useCallback(onChange => client.getQueryCache().subscribe(onChange), [client]),
    () => client.getQueryCache().getAll().some(failedOnScreen),
    () => false,
  );
  if (!failed) return null;
  return (
    <div role="alert" className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">
      <span>Some information could not be loaded, so this screen may be incomplete.</span>
      <Button type="button" size="sm" variant="outline" onClick={() => void client.refetchQueries({ type: 'active', predicate: failedOnScreen })}>Retry</Button>
    </div>
  );
}

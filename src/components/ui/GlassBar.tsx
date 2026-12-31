'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { CaretLeftIcon as CaretLeft } from '@/components/ui/icons';
import { floatingTop } from '@/lib/floatingBar';
import { hasMovedWithinApp } from '@/lib/backGuard';

// The top of a conversation on a phone: no solid bar, only separate glass circles and pills over the thread, as in
// iOS 26 messaging apps (back on the left, who you're talking to beside it, that conversation's actions on the right).

/** A round glass button. 44px in real pixels, so the phone scale-down does not shrink it. */
export const GLASS_CIRCLE = 'glass flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-slate-900 transition-transform active:scale-95';
/** A glass capsule holding one or two actions. */
export const GLASS_PILL = 'glass pointer-events-auto flex h-[44px] shrink-0 items-center rounded-full';
/** One action inside a capsule. */
export const GLASS_ACTION = '-my-px flex h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-full px-1.5 text-slate-900 active:bg-slate-500/15 disabled:opacity-40';
export function GlassBack({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className={`${GLASS_CIRCLE} pointer-events-auto`}>
      <CaretLeft weight="bold" className="h-6 w-6" aria-hidden="true" />
    </button>
  );
}

/** Back to the page before, or home when the app was opened straight on this screen. */
export function useGoBack() {
  const router = useRouter();
  return () => { if (hasMovedWithinApp()) router.back(); else router.replace('/'); };
}

/** The floating row itself. `className` says up to which screen width it shows. */
export function GlassHeader({ children, className }: { children: React.ReactNode; className: string }) {
  return (
    <div ref={floatingTop} className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-2 bg-gradient-to-b from-white/80 to-transparent px-2.5 pb-2 pt-[max(8px,env(safe-area-inset-top))] ${className}`}>
      {children}
    </div>
  );
}

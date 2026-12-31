'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAnyModalOpen } from '@/lib/modalStack';
import { AssistantOrb } from './AssistantOrb';
import { ChatPanel } from './ChatPanel';
import { nudgePool, type Nudge } from './nudges';
import { sendAssistantMessage, setAssistantOpen, useAssistantChat, useAssistantOpen } from './assistantStore';

function useReducedMotion(): boolean {
  return useSyncExternalStore(
    onChange => {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    },
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    () => false,
  );
}

// The assistant's floating button (bottom-right) and its small chat window. Rendered by the dashboard
// layout for HR and Admin only. The window is NOT a modal: the page behind stays visible and usable.
export function FloatingAssistant({ role }: { role: 'hr' | 'admin' }) {
  const open = useAssistantOpen();
  const { loading } = useAssistantChat();
  const pathname = usePathname();
  const router = useRouter();
  const reduced = useReducedMotion();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onAssistantPage = pathname.endsWith('/assistant');
  // An open ticket (it counts as a dialog, see TicketsView) reaches the corner the button floats in and would hide its
  // Send button. Del is still in the sidebar and in the reply box's "Draft a reply".
  const coversSend = useAnyModalOpen() && pathname.endsWith('/tickets');
  const [nudge, setNudge] = useState<Nudge | null>(null);
  const [nudgesOff, setNudgesOff] = useState(false);
  // Closing keeps the window mounted until its shrink-into-the-orb animation has played (see globals.css).
  const [wasOpen, setWasOpen] = useState(open);
  const [closing, setClosing] = useState(false);
  // Expanding to the full page unmounts the window mid-animation, so its "closing" flag would never clear.
  if (onAssistantPage && closing) setClosing(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    setClosing(!open && !reduced);
  }

  // Where focus goes when the window closes: back to the orb, or, while it is hidden over a ticket, to that ticket.
  const returnFocus = () => {
    if (!coversSend) return buttonRef.current?.focus();
    [...document.querySelectorAll<HTMLElement>('[data-ticket-focus]')].find(el => el.getClientRects().length > 0)?.focus();
  };

  // While the window is closed, float a small suggestion beside the orb every so often so people
  // notice Del is there. It hides itself after a few seconds and stops for the tab once dismissed twice.
  useEffect(() => {
    if (open || loading || onAssistantPage || nudgesOff) return;
    let dismissed = 0;
    try { dismissed = Number(window.sessionStorage.getItem('assistant_nudge_dismissed') || 0); } catch { /* ignore */ }
    if (dismissed >= 2) return;
    let hide: ReturnType<typeof setTimeout>;
    let next: ReturnType<typeof setTimeout>;
    const show = () => {
      const pool = nudgePool();
      setNudge(pool[Math.floor(Math.random() * pool.length)]);
      hide = setTimeout(() => setNudge(null), 9000);
      next = setTimeout(show, 50_000 + Math.random() * 40_000);
    };
    next = setTimeout(show, 6000 + Math.random() * 6000);
    return () => { clearTimeout(hide); clearTimeout(next); setNudge(null); };
  }, [open, loading, onAssistantPage, nudgesOff]);

  const dismissNudge = () => {
    setNudge(null);
    try {
      const count = Number(window.sessionStorage.getItem('assistant_nudge_dismissed') || 0) + 1;
      window.sessionStorage.setItem('assistant_nudge_dismissed', String(count));
      if (count >= 2) setNudgesOff(true); // stops the schedule straight away, not only after a reload
    } catch { /* ignore */ }
  };

  // Escape closes the small window and hands focus back to the button.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"][aria-modal="true"]')) {
        setAssistantOpen(false);
        returnFocus();
      }
    };
    // On window, not document: the Android app's Back button arrives as an Escape dispatched on window.
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- returnFocus only changes with coversSend
  }, [open, coversSend]);

  // Real dialogs sit above this (z-100) so they cover it; the ticket screen's full-screen panel (z-40) sits below it.
  if (onAssistantPage) return null;

  return (
    <>
      {(open || closing) && (
        <div
          role="dialog"
          aria-label="Assistant"
          onAnimationEnd={e => { if (e.target === e.currentTarget && !open) setClosing(false); }}
          inert={!open}
          className={`${open ? 'del-window-in' : 'del-window-out'} fixed bottom-[6.5rem] right-4 z-[45] h-[560px] max-h-[calc(100vh-8.5rem)] w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-slate-200 shadow-2xl md:bottom-6 md:right-6 md:max-h-[80vh]`}
        >
          <ChatPanel
            variant="window"
            role={role}
            onClose={() => { setAssistantOpen(false); returnFocus(); }}
            onExpand={() => { setAssistantOpen(false); router.push(`/${role}/assistant`); }}
          />
        </div>
      )}
      {nudge && !open && !loading && !onAssistantPage && !coversSend && (
        <div className={`fixed bottom-[7.5rem] right-24 z-[45] flex max-w-[15rem] items-center gap-1 rounded-2xl rounded-br-sm border border-orange-200 bg-white py-1 pl-3 pr-1 text-sm text-slate-800 shadow-lg max-md:hidden md:bottom-9 md:right-28`}>
          <button
            type="button"
            onClick={() => { const q = nudge.question; setNudge(null); setAssistantOpen(true); void sendAssistantMessage(q); }}
            className="py-1 text-left font-medium hover:text-orange-700"
          >
            {nudge.bubble}
          </button>
          <button type="button" onClick={dismissNudge} aria-label="Dismiss suggestion" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600">×</button>
        </div>
      )}
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          // A phone is too narrow for the small window, so Del opens as its own page there.
          if (window.matchMedia('(max-width: 767px)').matches) router.push(`/${role}/assistant`);
          else setAssistantOpen(!open);
        }}
        aria-label={open ? 'Close assistant' : 'Open assistant'}
        aria-expanded={open}
        tabIndex={open ? -1 : 0}
        // Not on phones: Del is in the bottom tab bar there, and in the menu on chat screens, where a floating
        // button covered the messages.
        className={`fixed bottom-[6.5rem] right-4 z-[45] flex h-16 w-16 items-center justify-center rounded-full transition-[transform,opacity] motion-reduce:transition-none md:bottom-6 md:right-6 ${
          // The orb flies into the window while it's open, and comes back as the window shrinks into it.
          open ? 'pointer-events-none scale-0 opacity-0 duration-200' : 'opacity-100 delay-150 duration-300 hover:scale-110'
        } max-md:hidden ${coversSend ? 'invisible' : ''}`}
      >
        <AssistantOrb size={64} />
      </button>
    </>
  );
}

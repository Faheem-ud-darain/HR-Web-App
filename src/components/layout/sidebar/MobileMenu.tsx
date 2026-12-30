'use client';

import { useEscapeToClose } from '@/lib/useEscapeToClose';
import React, { useEffect, useRef } from 'react';
import Link from 'next/link';
import { AnimatePresence, LazyMotion, domAnimation, m, useReducedMotion } from 'framer-motion';
import { XIcon as X, NotePencilIcon as NotePencil, MagnifyingGlassIcon as Search, SunIcon as Sun, MoonIcon as Moon, SignOutIcon as SignOut, FlagIcon as Flag } from '@/components/ui/icons';
import { Avatar } from '@/components/ui/Avatar';
import { compactName } from '@/lib/core/names';
import { useAccountActions } from '../topnav/useAccountActions';
import { openGlobalSearch } from '@/lib/openGlobalSearch';
import { requestNew } from '@/lib/newItem';
import { pushModal, popModal } from '@/lib/modalStack';
import { useDialogFocus } from '@/lib/useDialogFocus';
import { isNavActive, navDotKey, navRoot, type DotKey, type NavGroup, type NavItem, type NavRole } from '@/lib/core/nav';
import { ActivityDot, NavGlyph } from './NavLink';

interface MobileMenuProps {
  role: NavRole;
  pathname: string;
  open: boolean;
  onClose: () => void;
  groups: NavGroup[];
  policy: NavItem;
  dots: Record<DotKey, boolean>;
  /** The signed-in person, for the account actions at the bottom of the menu. */
  account: { name: string; picture: string | null; email: string | null };
}

// The phone's menu: opened from the button in the top bar, it slides in from the left (the side the button is on) over the page with the same
// pages as the desktop sidebar: the most used in large rows, the rest as a plain list, and a floating bar with the
// main "new" action, search and the profile. Closes on a tap outside, on Escape, and on choosing a page.
export function MobileMenu({ role, pathname, open, onClose, groups, policy, dots, account }: MobileMenuProps) {
  const { dark, roleLabel, goToProfile, reportProblem, toggleTheme, signOut } = useAccountActions({ role, email: account.email });
  const panelRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  useDialogFocus(panelRef, open);

  // Registers as an open dialog (see modalStack.ts) and closes on Escape.
  useEffect(() => {
    if (!open) return;
    pushModal();
    return () => popModal();
  }, [open]);
  useEscapeToClose(open, onClose);

  const root = navRoot(role);
  const all = groups.flatMap(group => group.items);
  // The few pages used most get the large rows at the top; everything else is a plain list under its heading.
  const topHrefs = [root, `${root}/assistant`, `${root}/team-chats`, `${root}/chat`, `${root}/tickets`];
  const top = topHrefs.map(href => all.find(item => item.href === href)).filter((item): item is NavItem => !!item);
  const rest = groups
    .map(group => ({ title: group.title, items: group.items.filter(item => !topHrefs.includes(item.href)) }))
    .filter(group => group.items.length > 0);
  // The one thing each person starts most often from anywhere.
  const create = role === 'admin' || role === 'hr' ? { label: 'New task', kind: 'task' as const, href: `${root}/tasks` } : { label: 'New ticket', kind: 'ticket' as const, href: `${root}/tickets` };

  const plainRow = 'w-full flex items-center gap-3 min-h-12 rounded-2xl px-3 text-base text-slate-900 active:bg-slate-100 transition-colors';
  const link = (item: NavItem, large = false) => {
    const active = isNavActive(pathname, item.href, role);
    const dotKey = navDotKey(item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={onClose}
        aria-current={active ? 'page' : undefined}
        className={`flex items-center rounded-2xl px-3 transition-colors active:bg-slate-100 ${large ? 'gap-5 min-h-14 text-xl font-semibold' : 'gap-3 min-h-12 text-base'} ${active ? 'bg-orange-50 text-orange-700 font-semibold' : 'text-slate-900'}`}
      >
        {large && <NavGlyph icon={item.icon} active={active} className={`h-7 w-7 shrink-0 ${active ? 'text-orange-600' : 'text-slate-900'}`} />}
        <span className="truncate">{item.name}</span>
        {dotKey && dots[dotKey] && <span className="relative h-2 w-2 shrink-0"><ActivityDot className="inset-0" /></span>}
      </Link>
    );
  };

  const slide = { duration: reduce ? 0 : 0.28, ease: 'easeOut' as const };

  return (
    <LazyMotion features={domAnimation}>
      <AnimatePresence>
        {open && (
          <div className="md:hidden fixed inset-0 z-[100]">
            <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={slide} onClick={onClose} className="menu-scrim absolute inset-0" />
            <m.div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-label="Main menu"
              tabIndex={-1}
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={slide}
              className="absolute left-0 inset-y-0 w-[min(24rem,88vw)] menu-glass overflow-hidden flex flex-col pt-[env(safe-area-inset-top)]"
            >
              <div className="shrink-0 flex justify-start px-3 pt-2">
                <button type="button" aria-label="Close menu" onClick={onClose} className="glass h-11 w-11 rounded-full grid place-items-center text-slate-900"><X className="h-5 w-5" /></button>
              </div>
              {/* The bottom padding is the room the floating buttons take, so the last row can always be scrolled above them. */}
              <nav aria-label="Main" className="flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pl-3 pr-7 pb-[calc(6rem+env(safe-area-inset-bottom))] space-y-6">
                <div>{top.map(item => link(item, true))}</div>
                {rest.map(group => (
                  <div key={group.title ?? 'home'}>
                    {group.title && <p className="px-3 pb-1 text-sm font-semibold text-slate-500">{group.title}</p>}
                    {group.items.map(item => link(item))}
                  </div>
                ))}
                <div>
                  <p className="px-3 pb-1 text-sm font-semibold text-slate-500">Account</p>
                  {link(policy)}
                  <button type="button" onClick={() => { onClose(); reportProblem(); }} className={plainRow}>
                    <Flag className="h-5 w-5 text-slate-500" aria-hidden="true" /> Report a problem
                  </button>
                  <button type="button" onClick={e => toggleTheme(e.currentTarget)} className={plainRow}>
                    {dark ? <Sun className="h-5 w-5 text-slate-500" aria-hidden="true" /> : <Moon className="h-5 w-5 text-slate-500" aria-hidden="true" />} {dark ? 'Light mode' : 'Dark mode'}
                  </button>
                  <button type="button" onClick={() => { onClose(); void signOut(); }} className={`${plainRow} text-rose-600`}>
                    <SignOut className="h-5 w-5 text-rose-500" aria-hidden="true" /> Sign out
                  </button>
                </div>
              </nav>
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 pl-4 pr-8 pb-[calc(1rem+env(safe-area-inset-bottom))]">
                <Link href={create.href} onClick={() => { onClose(); requestNew(create.kind); }} className="pointer-events-auto flex items-center gap-2 h-14 rounded-full bg-orange-600 px-6 text-base font-semibold text-white shadow-lg active:scale-97 transition-transform">
                  <NotePencil className="h-5 w-5" aria-hidden="true" /> {create.label}
                </Link>
                <div className="pointer-events-auto glass flex items-center gap-1 h-14 rounded-full px-2">
                  <button type="button" aria-label="Search" onClick={() => { onClose(); openGlobalSearch(); }} className="h-11 w-11 rounded-full grid place-items-center text-slate-900"><Search className="h-6 w-6" /></button>
                  <button type="button" aria-label={`My profile: ${compactName(account.name)}, ${roleLabel}`} onClick={() => { onClose(); goToProfile(); }} className="h-11 w-11 rounded-full grid place-items-center">
                    <Avatar src={account.picture} name={account.name || 'User'} size={36} />
                  </button>
                </div>
              </div>
            </m.div>
          </div>
        )}
      </AnimatePresence>
    </LazyMotion>
  );
}

'use client';

import React, { useState, useCallback, useEffect } from 'react';
import { pushModal, popModal } from '@/lib/modalStack';
import { useEscapeToClose } from '@/lib/useEscapeToClose';
import { CaretDownIcon as CaretDown, ChatCircleIcon as MessageCircle, DotsThreeIcon as Dots, FolderOpenIcon as FolderOpen, MegaphoneIcon as Megaphone, SlidersHorizontalIcon as SlidersHorizontal, UsersIcon as Users } from '@/components/ui/icons';
import { Avatar } from '@/components/ui/Avatar';
import { DismissibleArea } from '@/components/ui/DismissibleArea';
import { GlassBack, GlassHeader, GLASS_ACTION, GLASS_PILL, useGoBack } from '@/components/ui/GlassBar';
import { MenuItem } from '@/components/ui/MenuItem';
import { Modal } from '@/components/ui/Modal';
import { SearchInput } from '@/components/ui/SearchInput';
import type { Team } from '@/lib/hrData';
import type { ChatPanel } from './ChatHeader';

interface ChatGlassHeaderProps {
  teams: Team[];
  activeTeamId: string | null;
  onSelect: (teamId: string) => void;
  pictureFor: (team: Team) => string | undefined;
  /** What the switcher's search looks through: the name, and for a direct message the person's e-mail and job. */
  searchTextFor: (team: Team) => string;
  panel: ChatPanel;
  onPanel: (panel: ChatPanel) => void;
  announcementCount: number;
  showAnnouncements: boolean;
  onToggleAnnouncements: () => void;
  memberCount: number;
  onShowMembers: () => void;
  showFilters: boolean;
  onToggleFilters: () => void;
  hasActiveFilters: boolean;
}

// The phone version of ChatHeader. Tapping the name changes conversation (with search) when there is more than one,
// and otherwise shows who is in it.
export function ChatGlassHeader(p: ChatGlassHeaderProps) {
  const back = useGoBack();
  const [menuOpen, setMenuOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const active = p.teams.find(t => t.id === p.activeTeamId);
  const name = active?.name || 'Team Chat';
  const canSwitch = p.teams.length > 1;
  const documents = p.panel === 'documents';
  const matches = p.teams.filter(t => p.searchTextFor(t).toLowerCase().includes(query.trim().toLowerCase()));
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  // Counted as an open layer, so Back (and Escape) closes the menu instead of leaving the conversation.
  useEffect(() => {
    if (!menuOpen) return;
    pushModal();
    return () => popModal();
  }, [menuOpen]);
  useEscapeToClose(menuOpen, closeMenu);
  const closePicker = () => { setPicking(false); setQuery(''); };
  const pick = (action: () => void) => () => { setMenuOpen(false); action(); };

  return (
    <>
      <GlassHeader className="md:hidden">
        <GlassBack label="Back" onClick={back} />
        <button
          type="button"
          onClick={canSwitch ? () => setPicking(true) : p.onShowMembers}
          aria-label={canSwitch ? `${name}. Change conversation` : `${name}. See who's in it`}
          aria-haspopup="dialog"
          className="glass pointer-events-auto flex h-[44px] min-w-0 items-center gap-2 rounded-full pl-1 pr-3.5 active:scale-[0.98]"
        >
          <Avatar src={active ? p.pictureFor(active) : undefined} name={name} size={36} />
          <span className="truncate text-sm font-bold text-slate-900">{name}</span>
          {canSwitch && <CaretDown className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />}
        </button>

        <DismissibleArea open={menuOpen} onClose={() => setMenuOpen(false)} className="pointer-events-auto relative ml-auto shrink-0">
          <div className={GLASS_PILL}>
            <button type="button" className={GLASS_ACTION} aria-label={documents ? 'Back to chat' : 'Documents'} onClick={() => p.onPanel(documents ? 'chat' : 'documents')}>
              {documents ? <MessageCircle className="h-5 w-5" /> : <FolderOpen className="h-5 w-5" />}
            </button>
            <button type="button" className={`${GLASS_ACTION} relative`} aria-label="More options" aria-haspopup="true" aria-expanded={menuOpen} disabled={documents} onClick={() => setMenuOpen(o => !o)}>
              <Dots weight="bold" className="h-5 w-5" />
              {(p.hasActiveFilters || p.announcementCount > 0) && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-orange-600" aria-hidden="true" />}
            </button>
          </div>
          {menuOpen && (
            <div role="menu" className="popover-enter absolute right-0 top-full z-30 mt-2 w-60 origin-top-right rounded-2xl border border-slate-200 bg-white py-1.5 shadow-lg">
              <MenuItem icon={<Users className="h-5 w-5 text-slate-500" />} onClick={pick(p.onShowMembers)}>Members ({p.memberCount})</MenuItem>
              <MenuItem icon={<SlidersHorizontal className="h-5 w-5 text-slate-500" />} checked={p.showFilters} onClick={pick(p.onToggleFilters)}>{p.hasActiveFilters ? 'Filter (on)' : 'Filter messages'}</MenuItem>
              {p.announcementCount > 0 && (
                <MenuItem icon={<Megaphone className="h-5 w-5 text-amber-600" />} checked={p.showAnnouncements} onClick={pick(p.onToggleAnnouncements)}>Announcements ({p.announcementCount})</MenuItem>
              )}
            </div>
          )}
        </DismissibleArea>
      </GlassHeader>

      <Modal isOpen={picking} onClose={closePicker} title="Conversations">
        {p.teams.length > 6 && <SearchInput fieldSize="md" value={query} onChange={setQuery} placeholder="Search..." wrapperClassName="mb-2" />}
        <ul className="space-y-1">
          {matches.map(t => (
            <li key={t.id}>
              <button type="button" aria-current={t.id === p.activeTeamId ? 'true' : undefined} onClick={() => { p.onSelect(t.id); closePicker(); }} className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left ${t.id === p.activeTeamId ? 'bg-orange-50' : 'active:bg-slate-100'}`}>
                <Avatar src={p.pictureFor(t)} name={t.name} size={36} />
                <span className="truncate text-sm font-bold text-slate-900">{t.name}</span>
              </button>
            </li>
          ))}
          {matches.length === 0 && <li className="py-4 text-center text-sm text-slate-500">No conversation matches your search.</li>}
        </ul>
      </Modal>
    </>
  );
}

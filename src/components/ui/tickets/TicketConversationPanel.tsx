'use client';

import React from 'react';
import { HeadsetIcon as Headset, LockIcon as Lock, ArrowCounterClockwiseIcon as RotateCcw, ArrowBendUpRightIcon as Forward, EyeIcon as Eye } from '@/components/ui/icons';
import { Badge } from '@/components/ui/Badge';
import { IconLabelButton } from '@/components/ui/IconLabelButton';
import { EmptyState } from '@/components/ui/EmptyState';
import { TicketReplyLog } from '@/components/ui/tickets/TicketReplyLog';
import { TicketComposer } from '@/components/ui/tickets/TicketComposer';
import { GlassBack, GlassHeader, GLASS_ACTION, GLASS_PILL } from '@/components/ui/GlassBar';
import { Ticket, Profile, TicketSeenState } from '@/lib/hrData';

interface TicketConversationPanelProps {
  selectedTicket: Ticket | null;
  keyboardHeight: number;
  onBack: () => void;
  isEmp: boolean;
  isTicketLiveWithHR: (ticketId: string) => boolean;
  isPrivileged: boolean;
  canCloseOwnTicket: boolean;
  isClosed: boolean;
  handleCloseTicket: (id: string) => void;
  updatingTicketStatusId: string | null;
  handleReopenTicket: (id: string) => void;
  canForwardToHrAdmin: boolean;
  openForward: (ticket: Ticket) => void;
  handleInspectApplicant: (email: string) => void;
  nameFor: (name: string) => string;
  currentEmail: string;
  userProfile: Profile | null;
  profileFor: (name: string) => Profile | undefined;
  role: "admin" | "hr" | "employee" | "team_lead";
  ticketSeenState: TicketSeenState | null | undefined;
  onOpenImage: (src: string, name?: string) => void;
  typingNames: string[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  isAdmin: boolean;
  onReplySent: () => void;
}

export function TicketConversationPanel({ selectedTicket, keyboardHeight, onBack, isEmp, isTicketLiveWithHR, isPrivileged, canCloseOwnTicket, isClosed, handleCloseTicket, updatingTicketStatusId, handleReopenTicket, canForwardToHrAdmin, openForward, handleInspectApplicant, nameFor, currentEmail, userProfile, profileFor, role, ticketSeenState, onOpenImage, typingNames, scrollRef, isAdmin, onReplySent }: TicketConversationPanelProps) {
  return (
    <div
      className={`lg:col-span-7 ${!selectedTicket ? 'hidden lg:block' : 'block fixed inset-0 z-40 bg-white lg:static lg:z-auto lg:bg-transparent'}`}
      style={selectedTicket && keyboardHeight > 0 ? { paddingBottom: keyboardHeight } : undefined}
    >
      {selectedTicket ? (
        <div className="border-0 lg:border border-slate-200 overflow-hidden flex flex-col h-full max-lg:relative lg:h-[calc(100vh-220px)] lg:min-h-[560px] lg:rounded-xl bg-white">
          {/* Header. The top padding clears the phone's status bar and notch (the panel is full-screen on a phone). */}
          {/* On a phone or tablet: separate glass controls floating over the thread. */}
          <GlassHeader className="lg:hidden">
            <GlassBack label="Back to tickets" onClick={onBack} />
            <button type="button" data-ticket-focus onClick={() => handleInspectApplicant(selectedTicket.employeeEmail)} aria-label={`${selectedTicket.title}, opened by ${nameFor(selectedTicket.employeeName)}`} className="glass pointer-events-auto flex h-[44px] min-w-0 flex-col justify-center rounded-full px-4 text-left active:scale-[0.98]">
              <span className="max-w-full truncate text-sm font-bold leading-tight text-slate-900">{selectedTicket.title}</span>
              <span className="max-w-full truncate text-caption font-semibold leading-tight text-slate-600">
                {isClosed ? 'Closed · ' : isEmp && isTicketLiveWithHR(selectedTicket.id) ? 'Live · ' : ''}{nameFor(selectedTicket.employeeName)}
              </span>
            </button>
            {(((isPrivileged || canCloseOwnTicket) && !isClosed) || (isPrivileged && isClosed) || canForwardToHrAdmin) && (
              <div className={`${GLASS_PILL} ml-auto`}>
                {(isPrivileged || canCloseOwnTicket) && !isClosed && (
                  <button type="button" className={`${GLASS_ACTION} text-rose-600`} aria-label="Close Ticket" disabled={updatingTicketStatusId === selectedTicket.id} onClick={() => handleCloseTicket(selectedTicket.id)}><Lock className="h-5 w-5" /></button>
                )}
                {isPrivileged && isClosed && (
                  <button type="button" className={GLASS_ACTION} aria-label="Re-open Ticket" disabled={updatingTicketStatusId === selectedTicket.id} onClick={() => handleReopenTicket(selectedTicket.id)}><RotateCcw className="h-5 w-5" /></button>
                )}
                {canForwardToHrAdmin && (
                  <button type="button" className={GLASS_ACTION} aria-label="Forward to HR & Admin" onClick={() => openForward(selectedTicket)}><Forward className="h-5 w-5" /></button>
                )}
              </div>
            )}
          </GlassHeader>

          <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center gap-2 max-lg:hidden">
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2 truncate min-w-0">
                  <span className="truncate">{selectedTicket.title}</span>
                  {isEmp && isTicketLiveWithHR(selectedTicket.id) && <Badge variant="success" size="sm" className="shrink-0 gap-1"><Headset className="h-3.5 w-3.5" /> Live</Badge>}
                </h3>
                <div className="flex items-center gap-2 shrink-0">
                  {(isPrivileged || canCloseOwnTicket) && !isClosed && (
                    <IconLabelButton variant="softRose" icon={<Lock className="h-3.5 w-3.5 shrink-0" />} label="Close Ticket" title="Close Ticket" loading={updatingTicketStatusId === selectedTicket.id} disabled={updatingTicketStatusId === selectedTicket.id} onClick={() => handleCloseTicket(selectedTicket.id)} />
                  )}
                  {isPrivileged && isClosed && (
                    <IconLabelButton variant="outline" icon={<RotateCcw className="h-3.5 w-3.5 shrink-0" />} label="Re-open Ticket" title="Re-open Ticket" loading={updatingTicketStatusId === selectedTicket.id} disabled={updatingTicketStatusId === selectedTicket.id} onClick={() => handleReopenTicket(selectedTicket.id)} />
                  )}
                  {isClosed && !isPrivileged && <Badge variant="danger" size="sm" className="gap-1 uppercase tracking-wider"><Lock className="h-3.5 w-3.5" /> Closed</Badge>}
                  {/* Forwarding is open on closed tickets too, like the list row's Forward. */}
                  {canForwardToHrAdmin && <IconLabelButton variant="outline" icon={<Forward className="h-3.5 w-3.5 shrink-0" />} label="Forward" title="Forward to HR & Admin" onClick={() => openForward(selectedTicket)} />}
                </div>
              </div>
              <div className="text-caption text-slate-600 font-bold mt-0.5 flex items-center gap-1.5 min-w-0">
                <span className="shrink-0 whitespace-nowrap">Opened by:</span>
                <button data-ticket-focus onClick={() => handleInspectApplicant(selectedTicket.employeeEmail)} className="text-orange-700 hover:underline flex items-center gap-0.5 min-w-0">
                  <span className="truncate min-w-0">{nameFor(selectedTicket.employeeName)}</span>
                  <Eye className="h-3.5 w-3.5 shrink-0" />
                </button>
              </div>
            </div>
          </div>

          {/* Chat replies log */}
          <TicketReplyLog currentEmail={currentEmail} selectedTicket={selectedTicket} userProfile={userProfile} profileFor={profileFor} nameFor={nameFor} role={role} isPrivileged={isPrivileged} ticketSeenState={ticketSeenState} onOpenImage={onOpenImage} typingNames={typingNames} scrollRef={scrollRef} />
    
          <TicketComposer key={selectedTicket.id} isClosed={isClosed} selectedTicket={selectedTicket} isAdmin={isAdmin} role={role} currentEmail={currentEmail} userProfile={userProfile} onSent={onReplySent} />
        </div>
      ) : (
        <EmptyState bordered py={12} size="sm" className="py-32">Select a support ticket from the list to read the conversation.</EmptyState>
      )}
    </div>
  );
}

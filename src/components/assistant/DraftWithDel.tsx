'use client';

import React, { useState } from 'react';
import { ThinkingOrb } from 'thinking-orbs';
import { getAuthToken } from '@/lib/session';
import { API_BASE } from '@/lib/apiBase';
import type { Ticket } from '@/lib/hrData';
import { ORB_BUSY_DOT_SIZE, ORB_BUSY_SPEED, ORB_COLOR, ORB_DOT_SIZE, ORB_IDLE_SPEED } from './assistantStore';
import { timeoutSignal } from '@/lib/fetchRetry';
import { XIcon as X } from '@/components/ui/icons';
import { IconButton } from '@/components/ui/IconButton';

/** Remembers on this device that the person put the block away. */
const HIDDEN_KEY = 'dc-del-draft-hidden';
const readHidden = () => { try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; } };

// "Draft with Del" inside the ticket reply box (HR only). It asks the assistant for a draft and puts it in
// the reply box for the person to edit. It never sends anything: HR reads, edits and presses send.
// The server hides names, e-mails and phone numbers before the ticket text goes to the model.
export function DraftWithDel({ ticket, onDraft }: { ticket: Ticket; onDraft: (text: string) => void }) {
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState(readHidden);
  const hide = (next: boolean) => {
    setHidden(next);
    try { localStorage.setItem(HIDDEN_KEY, next ? '1' : '0'); } catch { /* private window: it just comes back next time */ }
  };

  const draft = async () => {
    if (loading) return;
    setLoading(true); setError(''); setNote('');
    try {
      const res = await fetch(`${API_BASE}/api/assistant`, {
        method: 'POST',
        signal: timeoutSignal(70_000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify({
          ticketDraft: {
            title: ticket.title,
            description: ticket.description,
            employeeName: ticket.employeeName,
            replies: ticket.replies.filter(r => r.message && !r.event).map(r => ({ from: r.senderRole, message: r.message })),
          },
        }),
      });
      const data = await res.json().catch(() => ({})) as { draft?: string; note?: string; error?: string };
      if (!res.ok || !data.draft) throw new Error(data.error || 'Could not write a draft.');
      const first = (ticket.employeeName || '').trim().split(/\s+/)[0] || 'there';
      onDraft(data.draft.replace(/\[EMPLOYEE\]/g, first));
      setNote((data.note || '').replace(/\[EMPLOYEE\]/g, first));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not write a draft.');
    } finally {
      setLoading(false);
    }
  };

  const orb = (
    <span className="flex h-5 w-5 items-center justify-center" aria-hidden="true">
      <ThinkingOrb state={loading ? 'solving' : 'listening'} speed={loading ? ORB_BUSY_SPEED : ORB_IDLE_SPEED} size={20} theme="light" color={ORB_COLOR} dotSize={loading ? ORB_BUSY_DOT_SIZE : ORB_DOT_SIZE} aria-hidden="true" />
    </span>
  );

  // Put away, only a small round button is left to bring it back.
  if (hidden) {
    return (
      <button type="button" onClick={() => hide(false)} aria-label="Show Draft a reply with Del" title="Draft a reply with Del" className="tap-44 flex h-9 w-9 items-center justify-center rounded-full border border-orange-200 bg-orange-50 max-lg:glass">
        {orb}
      </button>
    );
  }

  return (
    <div className="relative pr-9 max-lg:glass max-lg:rounded-2xl max-lg:py-2 max-lg:pl-2">
      <IconButton size="sm" label="Hide Draft with Del" className="absolute! right-1 top-1 text-slate-500" onClick={() => hide(true)}><X className="h-4 w-4" /></IconButton>
      <button
        type="button"
        onClick={draft}
        disabled={loading}
        className="inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50 py-1 pl-1.5 pr-3 text-caption font-semibold text-orange-800 hover:bg-orange-100 disabled:opacity-60"
      >
        {orb}
        {loading ? 'Del is drafting…' : 'Draft a reply with Del'}
      </button>
      {note && <p className="mt-1 text-caption text-amber-700">Check before sending: {note}</p>}
      {error && <p className="mt-1 text-caption text-rose-600" role="alert">{error}</p>}
      {!note && !error && <p className="mt-1 text-caption text-slate-400">Del reads this ticket (names, e-mails and phone numbers hidden) and writes a draft. You edit and send it.</p>}
    </div>
  );
}

'use client';

import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { hrActions, updateProfileSelf, useProfileSelf, type Profile } from '@/lib/hrData';
import {
  CHANGE_ITEMS, DOCS_BUDGET_BYTES, storedDocsBytes, identityScansNeeded, validateBankDetails, type ChangeItem, type ChangeRequest,
} from '@/lib/core/onboarding';
import { AvatarCropperModal } from '@/components/ui/lazy';
import { BankFields } from '@/components/ui/BankFields';
import { Button } from '@/components/ui/Button';
import { FormError } from '@/components/ui/FormError';
import { UploadSlot } from '@/components/ui/UploadSlot';
import { readDocument, type UploadedDoc } from './readDocument';

// Only the items HR marked, each with HR's reason and a place to re-enter or re-upload it. Sending them puts the person
// back in line for approval; everything else they submitted before stays as it was.
export function ChangesForm({ profile, changes }: { profile: Profile; changes: ChangeRequest[] }) {
  const queryClient = useQueryClient();
  const usa = profile.region === 'USA';
  const scansNeeded = identityScansNeeded(profile.region);
  const [bank, setBank] = useState({ bankName: profile.bankName || '', accountNumber: profile.accountNumber || '', iban: profile.iban || '' });
  const [picture, setPicture] = useState<string | null>(null);
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null);
  const [cv, setCv] = useState<UploadedDoc | null>(null);
  const [identity, setIdentity] = useState<UploadedDoc[]>([]);
  const [passport, setPassport] = useState<UploadedDoc | null>(null);
  const [busy, setBusy] = useState<ChangeItem | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const { data: stored } = useProfileSelf();

  // The documents not asked for again stay stored, so they count against the same size budget.
  const retained = (['cv', 'identity', 'passport'] as const)
    .filter(item => !changes.some(c => c.item === item))
    .reduce((sum, item) => sum + (stored?.docSizes?.[item] ?? 0), 0);

  const pick = (item: ChangeItem, kind: 'pdf' | 'image', store: (doc: UploadedDoc) => void) => async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setBusy(item);
    try {
      // A CV or passport chosen a second time replaces the first, so the first does not count.
      // Counted as the server counts it: the whole stored record, with its keys and file names.
      const chosen = storedDocsBytes({
        ...(item !== 'cv' && cv ? { cvFileName: cv.name, cvFileData: cv.data } : {}),
        identityDocs: identity.map(d => ({ name: d.name, data: d.data })),
        ...(item !== 'passport' && passport ? { passportFileName: passport.name, passportFileData: passport.data } : {}),
      });
      // Room for the new file's own name and keys, and the keys of the documents being kept.
      const overhead = 300 + JSON.stringify(file.name).length;
      store(await readDocument(file, kind, DOCS_BUDGET_BYTES - retained - chosen - overhead));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that file. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const problem = (item: ChangeItem): string => {
    if (item === 'bank') return validateBankDetails(bank, profile.region);
    const done = item === 'picture' ? !!picture : item === 'cv' ? !!cv : item === 'passport' ? !!passport : identity.length >= scansNeeded;
    return done ? '' : `Please add your new ${CHANGE_ITEMS[item].label.toLowerCase()}${item === 'identity' && scansNeeded > 1 ? ` (${scansNeeded} scans)` : ''}.`;
  };

  const send = async () => {
    setError('');
    const first = changes.map(c => problem(c.item)).find(Boolean);
    if (first) return setError(first);
    const asked = new Set(changes.map(c => c.item));
    setSending(true);
    try {
      await updateProfileSelf({
        ...(asked.has('bank') ? bank : {}),
        ...(asked.has('picture') && picture ? { profilePicture: picture } : {}),
        ...(asked.has('cv') && cv ? { cvFileName: cv.name, cvFileData: cv.data } : {}),
        ...(asked.has('identity') ? { identityDocs: identity.map((d, i) => ({ name: d.name || (usa ? 'License' : i === 0 ? 'CNIC Front' : 'CNIC Back'), data: d.data })) } : {}),
        ...(asked.has('passport') && passport ? { passportFileName: passport.name, passportFileData: passport.data } : {}),
        approvalStatus: 'pending',
      });
    } catch (err) {
      console.error('Sending the changes failed:', err);
      setSending(false);
      return setError(err instanceof Error ? err.message : 'Could not send your changes. Please try again.');
    }
    // Saved. Telling HR is best effort: a failure here must not ask the person to send it all again.
    // Not awaited: a notification that hangs must not hold the button.
    void Promise.allSettled(['hr', 'admin'].map(r => hrActions.addNotification('all', r, `${profile.fullName} sent the requested changes and is waiting for approval.`)));
    await queryClient.invalidateQueries({ queryKey: ['hr_profiles'] });
    setSending(false);
  };

  const field = (item: ChangeItem) => {
    switch (item) {
      case 'bank':
        return <div className="space-y-4"><BankFields bank={bank} onChange={setBank} region={profile.region} fieldSize="lg" /></div>;
      case 'picture':
        return <UploadSlot title="Profile picture" required hint="A front-facing photo. You can crop it after choosing." accept="image/*" replaceable pickLabel="Upload photo" files={picture ? [{ name: 'Your photo', preview: picture }] : []} onPick={f => f && setPendingPhoto(f)} onRemove={() => setPicture(null)} />;
      case 'cv':
        return <UploadSlot title="Curriculum Vitae (CV)" required hint="PDF only." accept="application/pdf,.pdf" pickLabel="Upload PDF" files={cv ? [{ name: cv.name }] : []} busy={busy === 'cv'} onPick={pick('cv', 'pdf', setCv)} onRemove={() => setCv(null)} />;
      case 'identity':
        return <UploadSlot title={usa ? 'Driver License / Work Permit' : 'CNIC card (both sides)'} required max={scansNeeded} accept="image/*" pickLabel="Upload scan" hint={usa ? 'Upload 1 front scan.' : 'Upload 2 scans: the front and the back.'} files={identity.map(f => ({ name: f.name }))} busy={busy === 'identity'} onPick={pick('identity', 'image', d => setIdentity(prev => [...prev, d].slice(0, scansNeeded)))} onRemove={i => setIdentity(prev => prev.filter((_, n) => n !== i))} />;
      case 'passport':
        return <UploadSlot title="Passport" required hint="An image scan." accept="image/*" pickLabel="Upload scan" files={passport ? [{ name: passport.name }] : []} busy={busy === 'passport'} onPick={pick('passport', 'image', setPassport)} onRemove={() => setPassport(null)} />;
    }
  };

  return (
    <div className="space-y-5 text-left">
      {changes.map(c => (
        <section key={c.item} className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900">{CHANGE_ITEMS[c.item].label}</h2>
          <FormError>{c.reason}</FormError>
          {field(c.item)}
        </section>
      ))}
      <FormError>{error}</FormError>
      <Button type="button" variant="primary" size="lg" fullWidth loading={sending} disabled={!!busy} onClick={send}>Send for approval</Button>
      <AvatarCropperModal file={pendingPhoto} onClose={() => setPendingPhoto(null)} onSave={webp => { setPicture(webp); setPendingPhoto(null); }} />
    </div>
  );
}

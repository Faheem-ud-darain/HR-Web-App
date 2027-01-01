// src/lib/hr/profiles.ts
// Profile CRUD (hr_profiles), profile "extras"/documents overlay storage,
// onboarding/increment/password admin actions, and multi-device session
// enforcement (an Employee/Team Lead login concern, not cleanly any of the
// plan's other 9 domains — placed here as the closest fit; see plan 014's
// implementation notes for this judgment call). Extracted from the former
// hrData.ts monolith (plan 014). See plans/014-split-hrdata-monolith.md.

'use client';
import type { DashboardLayout } from '@/lib/core/dashboardLayout';
import { describeChanges, type ChangeRequest } from '../core/onboarding';
import { OVERLAY_KEYS, PROFILE_DOC_KEYS, fromProfileFields } from '../profileFields';
import { useQuery } from '@tanstack/react-query';
import { pb } from '../pocketbase';
import { getOrCreateDeviceId, getAuthToken, getSessionEmail, replaceAuthToken } from '../session';
import { API_BASE } from '../apiBase';
import type { Profile, UserSessionSlot, Screenshot, ProfileSelf } from './types';
import { pbFilter } from '../pbFilter';
import {
  pbList, pbListStrict, pbListByEmailField, pbCreate, pbUpdate, pbDelete, pbFindByField, pbUpsertByField, pbDeleteByField, pbDeleteKVByKeys, pbGetKV,
  looksLikeRealId, viewsRowEmail } from './shared';
import {
  hrActions, getPayrollForEmployeeAdmin, deletePayrollForEmployeeAdmin,
  getCareerApplicationsForEmailAdmin, deleteCareerApplicationsForEmailAdmin,
} from '../hrData';
import { mapProfileRecord } from '../core/profiles';
import { hasDocs, legacyDocsKey, parseLegacyDocs } from '../core/profileDocs';
import type { PbRow } from '@/lib/pbTypes';

export function isTechnicalSupportMember(teams?: string[] | null): boolean {
  if (!teams || !Array.isArray(teams)) return false;
  return teams.some(t => {
    const lower = (t || '').toLowerCase().trim();
    return lower === 'technical support' || lower === 'internal technical support';
  });
}

export function displayName(profile: { fullName: string; alias?: string } | null | undefined, viewerRole: 'employee' | 'hr' | 'admin' | 'team_lead' | null | undefined): string {
  if (!profile) return '';
  const canSeeRealName = viewerRole === 'hr' || viewerRole === 'admin';
  if (canSeeRealName) {
    return profile.alias ? `${profile.fullName} (${profile.alias})` : profile.fullName;
  }
  return profile.alias || profile.fullName;
}

export const MAX_USER_SESSION_DEVICES = 2;
// If a device's slot hasn't heartbeated in this long, it's treated as
// abandoned (browser/tab closed without hitting Log Out) and doesn't count
// against the cap — so an employee whose old laptop just silently died
// isn't ever permanently locked out of one of their 2 slots.
export const USER_SESSION_STALE_MS = 3 * 60 * 1000; // 3 minutes tolerance for multi-device heartbeat check
// Plan 027: multi-device sessions moved off the generic hr_delcargo_store
// KV table (keyed by a lossy slugified email, `user_session_<slug>`) onto
// their own hr_user_sessions collection — one row per email (the real,
// un-slugified address, via pbFindByField/pbUpsertByField's exact-match
// field lookup), same pattern already proven out for hr_tracking_settings/
// hr_ticket_presence. Existing hr_delcargo_store session rows are NOT
// migrated (the slug can't be reversed back to an exact email losslessly);
// they're simply abandoned — every session function below already
// re-claims a slot from scratch when none is found, exactly as it does
// today for a brand-new device, so this is a one-time "everyone's already-
// open sessions look like a fresh device on next check-in" event, not a
// breaking change.
//
// hr_user_sessions already existed in PocketBase before this plan (created
// ahead of time in earlier prep work, never wired into any app code) —
// its payload field is `data`, not the `slots` name used elsewhere in this
// plan's own admin-only collections, so this file follows the collection
// that's actually there rather than renaming it.
const USER_SESSIONS_COLLECTION = 'hr_user_sessions';
const userSessionEmailKeyFor = (email: string) => (email || '').toLowerCase().trim();

// Plan 027 Phase 2: profile overlays moved off hr_delcargo_store onto
// their own hr_profile_extras/hr_profile_docs collections — one row per
// profile, keyed by profile_id, via pbFindByField/pbUpsertByField (same
// generic find-or-create-by-field shape already used for
// hr_tracking_settings/hr_ticket_presence/hr_user_sessions).
const PROFILE_EXTRAS_COLLECTION = 'hr_profile_extras';
const PROFILE_DOCS_COLLECTION = 'hr_profile_docs';

export async function getProfileExtras(profileId: string): Promise<Partial<Profile>> {
  if (!profileId) return {};
  const row = await pbFindByField(PROFILE_EXTRAS_COLLECTION, 'profile_id', profileId);
  return (row?.data as Partial<Profile>) || {};
}

export async function saveProfileExtras(profileId: string, extras: Partial<Profile>): Promise<void> {
  if (!profileId) return;
  const existing = await getProfileExtras(profileId);
  await pbUpsertByField(PROFILE_EXTRAS_COLLECTION, 'profile_id', profileId, { data: { ...existing, ...extras } });
}

export async function getProfileDocuments(profileId: string): Promise<Partial<Profile>> {
  if (!profileId) return {};
  const row = await pbFindByField(PROFILE_DOCS_COLLECTION, 'profile_id', profileId);
  const docs = (row?.data as Partial<Profile>) || {};
  if (hasDocs(docs)) return docs;
  // Documents uploaded before the move to their own collection are still in the old key-value row (see core/profileDocs).
  return parseLegacyDocs(await pbGetKV(legacyDocsKey(profileId))) as Partial<Profile>;
}

export async function saveProfileDocuments(profileId: string, docs: Partial<Profile>): Promise<void> {
  if (!profileId) return;
  const existing = await getProfileDocuments(profileId);
  await pbUpsertByField(PROFILE_DOCS_COLLECTION, 'profile_id', profileId, { data: { ...existing, ...docs } });
}

function toProfile(p: PbRow, extras: Partial<Profile> = {}): Profile {
  // Prefer the real PocketBase file field (profile_picture_file) — a proper
  // uploaded file served via PocketBase's own file URL — over the legacy
  // `profile_picture` text column that used to hold the whole picture as a
  // base64 string (OneSignal's push large-icon needs a real fetchable URL, and
  // every profile list load was downloading everyone's full-size photo).
  const pictureUrl = p.profile_picture_file ? pb.files.getURL(p, p.profile_picture_file) : undefined;
  return mapProfileRecord(p, extras, pictureUrl);
}

// Writing a profile uses the same field map as the server route (fromProfileFields in ../profileFields): one list of columns.
// profilePicture is deliberately not in it: updateProfileDetails sends the photo as a file upload instead.

// ---------------------------------------------------------------------------
// QUERY HOOKS — the only supported way to read data. In-memory cache only.
// ---------------------------------------------------------------------------

// The signed-in user's own profile via /api/me — two small lookups instead of the whole company
// roster. Lets the dashboard shell and the user's own data requests start straight away instead of
// after the (much larger) roster has downloaded. The key starts with 'hr_profiles', so everything
// that invalidates the roster (profile edits, the realtime listener) refreshes this too.
// Asks the server for the signed-in person's own profile. Only a definite "no" gives null (not signed in, not allowed, no such profile,
// or a server too old to have /api/me). Anything that is not an answer (a dropped connection, a timeout, a server error, a web page where
// JSON was expected) THROWS, so the query retries and the dashboard knows the profile has not been ruled out: a flaky connection must never
// look like "your saved login was rejected".
export async function fetchMyProfile(token: string | null): Promise<Profile | null> {
  if (!token) return null;
  const res = await fetch(`${API_BASE}/api/me`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (res.status === 401 || res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw new Error(`Profile request failed (${res.status})`);
  const body = await res.json(); // a firewall or error page instead of JSON throws here
  return (body?.profile || null) as Profile | null;
}

export function useMyProfile() {
  const email = (getSessionEmail() || '').toLowerCase();
  return useQuery({
    queryKey: ['hr_profiles', 'me', email],
    enabled: !!email,
    staleTime: 2 * 60 * 1000,
    retry: 3,
    refetchInterval: query => (query.state.status === 'error' ? 15000 : false), // after the retries give up, keep trying: the page opens by itself once the connection recovers
    queryFn: () => fetchMyProfile(getAuthToken()),
  });
}

export function useProfiles() {
  return useQuery({
    queryKey: ['hr_profiles'],
    // The roster changes rarely and is read by almost every page; mutations
    // invalidate this key, so a longer freshness window only saves refetches
    // on navigation. See also teams/warehouses in ./teams.ts.
    staleTime: 2 * 60 * 1000,
    queryFn: async (): Promise<Profile[]> => {
      // Normal path: the server builds the roster for THIS caller (own record
      // in full, colleagues' public fields only; HR/Admin everything but
      // password hashes) — see /api/roster.
      const token = getAuthToken();
      if (token) {
        try {
          const res = await fetch(`${API_BASE}/api/roster`, { headers: { Authorization: `Bearer ${token}` } });
          if (res.ok) return ((await res.json()).profiles || []) as Profile[];
          // 401/403 mean "you're not allowed" — don't paper over that.
          if (res.status === 401 || res.status === 403) return [];
        } catch { /* offline / server not updated yet — fall through */ }
      }
      // Fallback for a server that doesn't have /api/roster yet (e.g. a native
      // app talking to an older deployment): the previous direct read.
      // Strict reads: if even this fails the query ERRORS (and retries) instead of caching an empty company for two minutes.
      const [records, extraRows] = await Promise.all([
        pbListStrict('hr_profiles', { sort: 'full_name' }),
        pbListStrict(PROFILE_EXTRAS_COLLECTION),
      ]);
      const extrasById: Record<string, Partial<Profile>> = {};
      extraRows.forEach((row: PbRow) => { extrasById[row.profile_id] = row.data || {}; });
      return records.map((r: PbRow) => toProfile(r, extrasById[r.id] || {}));
    },
  });
}

export function useProfileDocuments(profileId: string | null | undefined) {
  return useQuery({
    queryKey: ['hr_profile_docs', profileId],
    queryFn: () => getProfileDocuments(profileId as string),
    enabled: !!profileId,
  });
}

export function useProfileSelf() {
  // Per account: another tab can change who is signed in, and one person's record must not be shown as another's.
  const email = (getSessionEmail() || '').toLowerCase();
  return useQuery({
    queryKey: ['profile_self', email],
    queryFn: async (): Promise<ProfileSelf | null> => {
      const token = getAuthToken();
      if (!token) return null;
      const res = await fetch(`${API_BASE}/api/profile/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return res.json();
    },
  });
}

export async function updateProfileSelf(fields: Partial<{
  bankName: string; accountNumber: string; iban: string;
  personalPhone: string; companyPhone: string;
  cvFileName: string; cvFileData: string;
  identityDocs: { name: string; data: string }[];
  passportFileName: string; passportFileData: string;
  profilePicture: string;
  onboardingCompleted: boolean;
  approvalStatus: string;
  dashboardLayout: DashboardLayout;
}>): Promise<void> {
  const token = getAuthToken();
  if (!token) throw new Error('Not signed in.');
  const res = await fetch(`${API_BASE}/api/profile/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(fields),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || `Update failed: ${res.status}`);
  }
}

export async function changeOwnPassword(currentPassword: string, newPassword: string): Promise<void> {
  const token = getAuthToken();
  if (!token) throw new Error('Not signed in.');
  const res = await fetch(`${API_BASE}/api/profile/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || 'Current password is incorrect.');
  }
  // The change signed out every older token, this one included: keep the new one where the old one was.
  const data = await res.json().catch(() => ({}));
  if (data?.token) replaceAuthToken(data.token);
}

async function adminProfileRequest(
  method: 'POST' | 'PUT' | 'PATCH',
  body: PbRow
): Promise<PbRow> {
  const token = getAuthToken();
  if (!token) throw new Error('Not signed in.');
  const res = await fetch(`${API_BASE}/api/admin/profile`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || `Request failed: ${res.status}`);
  }
  return res.json().catch(() => ({}));
}

// General-purpose field update on ANY profileId — role/teams/leadTeams/
// warehouses/baseSalary/offboarding/alias/etc. Mirrors
// hrActions.updateProfileDetails' real/overlay/docs split (done server-side
// via src/lib/profileFields.ts) and additionally routes a `password` field
// through a hashed write instead of ever writing it in plaintext (see the
// route's comment on this — the old client path silently rewrote the
// plaintext password on every profile save, whether or not it changed).
export async function updateProfileAdmin(profileId: string, updates: PbRow): Promise<void> {
  await adminProfileRequest('POST', { profileId, updates });
}

export async function approveOnboardingServer(profile: Profile, _reviewerEmail?: string): Promise<void> {
  await adminProfileRequest('PUT', { action: 'approveOnboarding', profileId: profile.id });
  // Notification-send is unrelated to hr_profiles/hr_payroll access control
  // (hr_notifications isn't part of this migration) — kept on the existing
  // public path via hrActions, same as before.
  await hrActions.addNotification(profile.email, 'employee', 'Your onboarding documents were approved — your dashboard is now unlocked!');
}

export async function rejectOnboardingServer(profile: Profile, _reviewerEmail: string, reason: string, changes: ChangeRequest[] = []): Promise<void> {
  await adminProfileRequest('PUT', { action: 'rejectOnboarding', profileId: profile.id, rejectionReason: reason, changes });
  await hrActions.addNotification(profile.email, 'employee', `Your onboarding documents need another look: ${describeChanges(changes, reason)}`);
}

export async function resetPasswordServer(profileId: string, newPassword: string): Promise<void> {
  await adminProfileRequest('PUT', { action: 'resetPassword', profileId, newPassword });
}

export async function applyIncrementServer(profile: Profile, currentBaseSalary: number, incrementAmount: number): Promise<void> {
  if (incrementAmount <= 0) return;
  const anniversarySource = profile.salaryStartDate || profile.joinedDate;
  const anniversaryDate = anniversarySource ? new Date(anniversarySource) : null;
  const now = new Date();
  let processedThroughYear = now.getFullYear();
  if (anniversaryDate && !isNaN(anniversaryDate.getTime())) {
    let eventsElapsed = now.getFullYear() - anniversaryDate.getFullYear();
    const thisYearAnniversary = new Date(now.getFullYear(), anniversaryDate.getMonth(), anniversaryDate.getDate());
    if (thisYearAnniversary > now) eventsElapsed -= 1;
    processedThroughYear = anniversaryDate.getFullYear() + Math.max(0, eventsElapsed);
  }
  await adminProfileRequest('PUT', {
    action: 'applyIncrement',
    profileId: profile.id,
    newBaseSalary: currentBaseSalary + incrementAmount,
    processedYear: processedThroughYear,
  });
}

export async function addEmployeeServer(emp: Omit<Profile, 'id' | 'onboardingCompleted'>): Promise<{ id: string; tempPassword?: string }> {
  return adminProfileRequest('PATCH', { action: 'addEmployee', profile: emp }) as Promise<{ id: string; tempPassword?: string }>;
}

export async function updateEmployeeTeamsAdmin(profileId: string, newTeams: string[]): Promise<void> {
  await updateProfileAdmin(profileId, { teams: newTeams });
}

export async function setTeamLeadAdmin(profileId: string, leadTeams: string[]): Promise<void> {
  await updateProfileAdmin(profileId, { isTeamLead: leadTeams.length > 0, leadTeams });
}

export type ArchiveProgress = { phase: 'records' | 'screenshots' | 'zip' | 'done'; label: string; percent: number; done?: number; total?: number };

export const profileActions = {
  // ── Profiles ──────────────────────────────────────────────────────────
  addEmployee: async (emp: Omit<Profile, 'id' | 'onboardingCompleted'>): Promise<Profile> => {
    const fields = fromProfileFields({ ...emp, onboardingCompleted: false });
    const created = await pbCreate('hr_profiles', fields);
    // accountCreationDate is an overlay-only field (no hr_profiles column),
    // so fromProfileFields drops it — persist it separately or it's lost.
    if (emp.accountCreationDate) {
      await saveProfileExtras(created.id, { accountCreationDate: emp.accountCreationDate });
    }
    // clear tombstone if this email was previously deleted — plan 027:
    // hr_deleted_profile_emails is one row per email now, so this is a
    // single find-and-delete instead of a read-whole-array/filter/write
    // round trip.
    if (emp.email) {
      const lower = emp.email.toLowerCase();
      const tombstone = await pbFindByField('hr_deleted_profile_emails', 'email', lower);
      if (tombstone) await pbDelete('hr_deleted_profile_emails', tombstone.id);
    }
    return toProfile(created, emp.accountCreationDate ? { accountCreationDate: emp.accountCreationDate } : {});
  },

  updateProfileDetails: async (profileId: string, updates: Partial<Profile>): Promise<void> => {
    const overlay: Partial<Profile> = {};
    const docs: Partial<Profile> = {};
    const real: Partial<Profile> = {};
    (Object.keys(updates) as (keyof Profile)[]).forEach(k => {
      // profilePicture never goes through the plain-JSON `real` path — see
      // uploadProfilePicture below, called separately a few lines down.
      if (k === 'profilePicture') return;
      if (PROFILE_DOC_KEYS.includes(k)) (docs as PbRow)[k] = (updates as PbRow)[k];
      else if (OVERLAY_KEYS.includes(k)) (overlay as PbRow)[k] = (updates as PbRow)[k];
      else (real as PbRow)[k] = (updates as PbRow)[k];
    });
    if (Object.keys(real).length > 0) await pbUpdate('hr_profiles', profileId, fromProfileFields(real));
    if (Object.keys(overlay).length > 0) await saveProfileExtras(profileId, overlay);
    if (Object.keys(docs).length > 0) await saveProfileDocuments(profileId, docs);
    if (updates.profilePicture !== undefined) await hrActions.uploadProfilePicture(profileId, updates.profilePicture);
  },

  // Uploads a profile picture as a REAL PocketBase file (multipart), into
  // the profile_picture_file field — not the legacy profile_picture text
  // column, which used to store the entire image as an inline base64
  // string. That base64 approach had two real problems: (1) OneSignal's
  // push-notification large-icon field needs a URL it can actually fetch
  // over HTTP(S) — it can't render an inline base64 data URI, so shift/
  // ticket/chat push notifications could never show a real profile photo;
  // (2) every useProfiles() load (basically every dashboard page) was
  // downloading every employee's full-size encoded photo inline in the
  // JSON response, whether or not that page even displays it.
  //
  // dataUrl is whatever AvatarCropperModal.tsx already produces (a
  // `data:image/webp;base64,...` string from canvas.toDataURL) — this
  // function is the ONLY place that needs to change to make that work with
  // a real file field; the cropper itself doesn't need touching.
  //
  // Passing an empty string clears the picture (removes the file).
  uploadProfilePicture: async (profileId: string, dataUrl: string): Promise<void> => {
    if (!dataUrl) {
      // PocketBase's convention for clearing a single file field via
      // multipart: send the field name with an empty value.
      const formData = new FormData();
      formData.append('profile_picture_file', '');
      await pb.collection('hr_profiles').update(profileId, formData);
      return;
    }
    const blob = await (await fetch(dataUrl)).blob();
    const formData = new FormData();
    formData.append('profile_picture_file', blob, `profile_${profileId}.webp`);
    await pb.collection('hr_profiles').update(profileId, formData);
  },

  // Onboarding approval gate — see approvalStatus on Profile and the gate
  // screen in (dashboard)/layout.tsx. Approving unlocks the employee's
  // dashboard on their next load; rejecting keeps them locked out with a
  // reason HR/Admin can leave for them.
  approveOnboarding: async (profile: Profile, reviewerEmail: string): Promise<void> => {
    await saveProfileExtras(profile.id, {
      approvalStatus: 'approved',
      approvalReviewedBy: reviewerEmail,
      approvalReviewedAt: new Date().toISOString(),
      approvalRejectionReason: undefined,
    });
    await hrActions.addNotification(profile.email, 'employee', 'Your onboarding documents were approved — your dashboard is now unlocked!');
  },
  rejectOnboarding: async (profile: Profile, reviewerEmail: string, reason: string): Promise<void> => {
    await saveProfileExtras(profile.id, {
      approvalStatus: 'rejected',
      approvalReviewedBy: reviewerEmail,
      approvalReviewedAt: new Date().toISOString(),
      approvalRejectionReason: reason,
    });
    await hrActions.addNotification(profile.email, 'employee', `Your onboarding documents need another look: ${reason}`);
  },

  // Purges every trace of this employee across the database, not just the
  // hr_profiles row. Previously "Delete Permanently" only removed the
  // profile row and left everything else (documents, payroll, leaves,
  // tasks, tickets, timesheets, screenshots, notifications, tracking
  // token) orphaned in place indefinitely — this now actually deletes it.
  // Callers should prompt HR/Admin to download an export first (see
  // exportEmployeeArchive below) since this is irreversible.
  // NOTE: hr_messages (Team Chat) is deliberately NOT included in this
  // purge — team chat history is a shared, team-owned record, not this one
  // person's individual data, so their sent messages/files stay visible to
  // the rest of the team even after a full account deletion (same as they
  // already do through offboarding, see confirmOffboard in
  // UserProfileModal.tsx). Don't add hr_messages here without asking first.
  deleteEmployee: async (id: string, email: string, fullName?: string): Promise<void> => {
    const lower = (email || '').toLowerCase();

    // Revoke tracking: remove their row from the tracking-settings list so
    // an already-installed desktop tracker can't keep polling with a
    // still-valid token and silently uploading screenshots after they're
    // gone. Also drop their heartbeat row.
    if (email) {
      const settingsRow = await pbFindByField('hr_tracking_settings', 'employeeEmail', lower)
        ?? (await pbList('hr_tracking_settings', { filter: pbFilter('employeeEmail ~ {:email}', { email: lower }) }))
          .find((r: PbRow) => (r.employeeEmail || '').toLowerCase() === lower);
      if (settingsRow) await pbDelete('hr_tracking_settings', settingsRow.id);
      await pbDeleteByField('hr_tracker_signals', 'email', lower);
    }

    // Screenshots — both the real hr_screenshots collection and any
    // legacy base64 rows still in hr_delcargo_store. Best-effort: a single
    // stale/already-gone screenshot row must not abort the whole deletion
    // (deleteScreenshots itself now uses allSettled, but guard here too in
    // case getScreenshots/the call itself throws for an unrelated reason).
    if (email) {
      try {
        const shots = await hrActions.getScreenshots({ employeeEmail: email });
        if (shots.length) await hrActions.deleteScreenshots(shots.map(s => s.id));
      } catch (err) {
        console.error('[hrData] deleteEmployee: screenshot cleanup failed, continuing:', err);
      }
    }

    // Pay and job-application records go through the server and must really be gone: if either fails, stop here with the account
    // still in place, so the deletion can be run again.
    if (email) {
      await Promise.all([deletePayrollForEmployeeAdmin(id), deleteCareerApplicationsForEmailAdmin(email)]);
    }

    // Everything else, deleted in parallel — each resource type is
    // independent, so one failing shouldn't block the others.
    const deletions: Promise<unknown>[] = [];
    if (email) {
      deletions.push(
        pbListByEmailField('hr_timesheets', 'employee_id', email)
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_timesheets', r.id)))),
        pbListByEmailField('hr_tasks', 'assigned_email', email)
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_tasks', r.id)))),
        pbListByEmailField('hr_tickets', 'employee_email', email)
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_tickets', r.id)))),
        // Absence records (with the deductions they carry), mouse-idle logs and the shift-tab heartbeat: all keyed by this email, and
        // all used to survive the deletion, so a removed employee kept showing (and counting) on the Absence Deductions screen.
        pbListByEmailField('hr_absence_records', 'employeeEmail', email)
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_absence_records', r.id)))),
        pbListByEmailField('hr_inactivity_logs', 'employee_email', email)
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_inactivity_logs', r.id)))),
        pbListByEmailField('hr_shift_tab_heartbeats', 'email', email)
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_shift_tab_heartbeats', r.id)))),
        pbListByEmailField('hr_notifications', 'recipient_email', email)
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_notifications', r.id)))),
      );
    }
    if (fullName) {
      // hr_leaves has no email field — matched by name everywhere else in
      // this app (see getApprovedLeaveDays/getRemainingPTO), so do the same here.
      deletions.push(
        pbList('hr_leaves', { filter: pbFilter('employee_name = {:name}', { name: fullName }) })
          .then(rows => Promise.allSettled(rows.map((r: PbRow) => pbDelete('hr_leaves', r.id))))
      );
    }
    if (email) {
      // Remove them from any team member lists so they don't linger as a
      // dangling member reference.
      deletions.push(
        pbList('hr_teams').then(teams => Promise.allSettled(
          teams
            .filter((t: PbRow) => (t.members || []).some((m: string) => (m || '').toLowerCase() === lower))
            .map((t: PbRow) => pbUpdate('hr_teams', t.id, { members: (t.members || []).filter((m: string) => (m || '').toLowerCase() !== lower) }))
        ))
      );
      // Per-user notification/announcement/message read-state rows (plan
      // 027 Phase 3 — hr_notification_reads/hr_notification_cleared/
      // hr_announcement_reads/hr_message_reads/hr_notification_prefs are
      // each one row per email) — remove the departing employee's own row
      // from each so a future re-add with this same email starts clean.
      deletions.push((async () => {
        await Promise.all([
          pbDeleteByField('hr_notification_reads', 'email', lower),
          pbDeleteByField('hr_notification_cleared', 'email', lower),
          pbDeleteByField('hr_announcement_reads', 'email', lower),
          pbDeleteByField('hr_announcement_reads', 'email', viewsRowEmail(lower)),
          pbDeleteByField('hr_message_reads', 'email', lower),
          pbDeleteByField('hr_notification_prefs', 'email', lower),
          pbDeleteByField('hr_user_sessions', 'email', lower),
          pbDeleteByField('hr_activity_seen', 'email', lower),
        ]);
      })());
    }
    await Promise.allSettled(deletions);

    // Finally the profile row itself, plus the tombstone (so a future
    // re-add with this same email starts clean rather than tripping over
    // stale overlay-key assumptions).
    await pbDelete('hr_profiles', id);
    if (email) {
      await pbUpsertByField('hr_deleted_profile_emails', 'email', lower, { deletedAt: new Date().toISOString() });
    }

    // Profile-extras overlay (offboarded/offboardDate/offboardingStatus etc.)
    // and the separate profile-documents overlay (CV/passport/identity
    // scans — see profileDocsKey). This runs LAST, deliberately: if
    // anything above throws, the overlay (and therefore the "Offboarded"
    // status) must stay intact so a failed, partial delete doesn't silently
    // revert the employee to "active".
    {
      const [extraRow, docRow] = await Promise.all([
        pbFindByField(PROFILE_EXTRAS_COLLECTION, 'profile_id', id),
        pbFindByField(PROFILE_DOCS_COLLECTION, 'profile_id', id),
      ]);
      await Promise.allSettled([
        extraRow ? pbDelete(PROFILE_EXTRAS_COLLECTION, extraRow.id) : Promise.resolve(),
        docRow ? pbDelete(PROFILE_DOCS_COLLECTION, docRow.id) : Promise.resolve(),
      ]);
    }
  },

  // Bundles everything the app knows about one employee into a downloadable
  // ZIP — profile + decoded documents (CV/passport/identity docs, using
  // their original filenames), payroll/leaves/tasks/tickets/timesheets/
  // career-application/notification records as JSON, and actual screenshot
  // image files. Meant to be offered right before "Delete Permanently"
  // (which is irreversible and, as of the fix above, actually purges all
  // of this).
  exportEmployeeArchive: async (
    profile: Profile,
    opts: { onProgress?: (p: ArchiveProgress) => void; signal?: AbortSignal } = {},
  ): Promise<{ filename: string; blob: Blob; screenshotsTotal: number; screenshotsSkipped: number }> => {
    const { onProgress, signal } = opts;
    const report = (p: ArchiveProgress) => onProgress?.(p);
    const abortIfCancelled = () => { if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError'); };
    report({ phase: 'records', label: 'Collecting profile, documents and records…', percent: 2 });
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    const email = profile.email;

    const { password, ...profileMeta } = profile as PbRow;
    zip.file('profile.json', JSON.stringify(profileMeta, null, 2));

    // Documents no longer travel with the Profile object (see
    // profileDocsKey above) — fetch this one employee's on demand here.
    const { cvFileName, cvFileData, passportFileName, passportFileData, identityDocs } = await getProfileDocuments(profile.id);

    const addDataUrlFile = (filename: string | undefined, dataUrl: string | undefined) => {
      if (!dataUrl || !filename) return;
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      zip.file(`documents/${filename}`, base64, { base64: true });
    };
    addDataUrlFile(cvFileName, cvFileData);
    addDataUrlFile(passportFileName, passportFileData);
    (identityDocs || []).forEach((doc: { name?: string; data?: string }, i: number) => {
      if (!doc?.data) return;
      const base64 = doc.data.includes(',') ? doc.data.split(',')[1] : doc.data;
      zip.file(`documents/${doc.name || `identity_${i}`}`, base64, { base64: true });
    });

    abortIfCancelled();
    const [payrollRows, timesheetRows, taskRows, ticketRows, appRows, notifRows, leaveRows, shots] = await Promise.all([
      getPayrollForEmployeeAdmin(profile.id),
      pbListByEmailField('hr_timesheets', 'employee_id', email),
      pbListByEmailField('hr_tasks', 'assigned_email', email),
      pbListByEmailField('hr_tickets', 'employee_email', email),
      email ? getCareerApplicationsForEmailAdmin(email) : Promise.resolve([]),
      pbListByEmailField('hr_notifications', 'recipient_email', email),
      pbList('hr_leaves', { filter: pbFilter('employee_name = {:name}', { name: profile.fullName }) }),
      email ? hrActions.getScreenshots({ employeeEmail: email }) : Promise.resolve([]),
    ]);
    zip.file('payroll.json', JSON.stringify(payrollRows, null, 2));
    zip.file('timesheets.json', JSON.stringify(timesheetRows, null, 2));
    zip.file('tasks.json', JSON.stringify(taskRows, null, 2));
    zip.file('tickets.json', JSON.stringify(ticketRows, null, 2));
    zip.file('career_applications.json', JSON.stringify(appRows, null, 2));
    zip.file('notifications.json', JSON.stringify(notifRows, null, 2));
    zip.file('leaves.json', JSON.stringify(leaveRows, null, 2));

    // Screenshots can number in the thousands, so they are fetched through a small pool (not all at
    // once, which stalls the browser and exhausts memory) with a per-image timeout and live progress.
    const SCREENSHOT_CONCURRENCY = 6;
    const SCREENSHOT_TIMEOUT_MS = 20_000;
    let shotsDone = 0;
    let shotsSkipped = 0;
    const reportShots = () => report({
      phase: 'screenshots',
      label: `Downloading screenshots… ${shotsDone} of ${shots.length}`,
      percent: 10 + (shots.length ? Math.round((shotsDone / shots.length) * 75) : 75),
      done: shotsDone,
      total: shots.length,
    });
    reportShots();
    let nextShot = 0;
    const worker = async () => {
      while (nextShot < shots.length) {
        abortIfCancelled();
        const i = nextShot++;
        const shot = shots[i];
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), SCREENSHOT_TIMEOUT_MS);
        const onCancel = () => ctrl.abort();
        signal?.addEventListener('abort', onCancel);
        try {
          const res = await fetch(shot.imageUrl, { signal: ctrl.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : 'jpg';
          // Images are already compressed — store them as-is so zipping thousands stays fast.
          zip.file(`screenshots/${new Date(shot.timestamp).toISOString().replace(/[:.]/g, '-')}_${i}.${ext}`, blob, { compression: 'STORE' });
        } catch {
          // Best-effort — one broken/expired/slow image shouldn't abort the whole export (a user
          // cancel is re-raised just below).
          shotsSkipped++;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onCancel);
        }
        shotsDone++;
        reportShots();
      }
    };
    await Promise.all(Array.from({ length: Math.min(SCREENSHOT_CONCURRENCY, Math.max(1, shots.length)) }, worker));
    abortIfCancelled();

    report({ phase: 'zip', label: 'Building the download file…', percent: 85 });
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }, meta => {
      report({ phase: 'zip', label: `Building the download file… ${Math.round(meta.percent)}%`, percent: 85 + Math.round(meta.percent * 0.15) });
    });
    const filename = `${profile.fullName.replace(/\s+/g, '_')}_data_export_${new Date().toISOString().split('T')[0]}.zip`;
    report({ phase: 'done', label: 'Ready', percent: 100 });
    return { filename, blob, screenshotsTotal: shots.length, screenshotsSkipped: shotsSkipped };
  },

  updateOnboardingStatus: (profileId: string, completed: boolean) =>
    pbUpdate('hr_profiles', profileId, { onboarding_completed: completed }),

  updateEmployeeTeams: (profileId: string, newTeams: string[]) =>
    pbUpdate('hr_profiles', profileId, { teams: newTeams }),

  setTeamLead: (profileId: string, leadTeams: string[]) =>
    pbUpdate('hr_profiles', profileId, { is_team_lead: String(leadTeams.length > 0), lead_teams: leadTeams }),

  resetPassword: (profileId: string, newPass: string) =>
    pbUpdate('hr_profiles', profileId, { password: newPass }),

  // Applies the full pending increment (including any back-filled missed
  // years) in one shot and stamps lastIncrementProcessedYear to the calendar
  // year of the most recent anniversary event that's now caught up — not
  // just "this year" — so a multi-year backfill doesn't get silently
  // re-triggered next time this runs.
  applyAnniversaryIncrement: async (profile: Profile, currentBaseSalary: number, incrementAmount: number): Promise<void> => {
    if (incrementAmount <= 0) return;
    const anniversarySource = profile.salaryStartDate || profile.joinedDate;
    const anniversaryDate = anniversarySource ? new Date(anniversarySource) : null;
    const now = new Date();
    let processedThroughYear = now.getFullYear();
    if (anniversaryDate && !isNaN(anniversaryDate.getTime())) {
      let eventsElapsed = now.getFullYear() - anniversaryDate.getFullYear();
      const thisYearAnniversary = new Date(now.getFullYear(), anniversaryDate.getMonth(), anniversaryDate.getDate());
      if (thisYearAnniversary > now) eventsElapsed -= 1;
      processedThroughYear = anniversaryDate.getFullYear() + Math.max(0, eventsElapsed);
    }
    await pbUpdate('hr_profiles', profile.id, { base_salary: currentBaseSalary + incrementAmount });
    await saveProfileExtras(profile.id, { lastIncrementProcessedYear: processedThroughYear });
  },

  // ── Multi-device session enforcement (Employee/Team Lead only) ──────────
  // Reads the raw KV row and normalizes it into an array — a pre-existing
  // session written before this multi-device migration is a bare
  // {email, sessionToken, deviceLabel, loggedInAt, lastSeenAt} object with
  // no deviceId; treated as one legacy slot (deviceId 'legacy') so an
  // in-flight session from right before this shipped doesn't just vanish
  // and force everyone to re-login.
  getUserSessions: async (email: string): Promise<UserSessionSlot[]> => {
    const row = await pbFindByField(USER_SESSIONS_COLLECTION, 'email', userSessionEmailKeyFor(email));
    const raw = row?.data;
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    return [{
      deviceId: 'legacy',
      deviceLabel: raw.deviceLabel || 'Unknown device',
      sessionToken: raw.sessionToken,
      loggedInAt: raw.loggedInAt,
      lastSeenAt: raw.lastSeenAt,
    }];
  },
  isSessionSlotLive: (s: UserSessionSlot | null | undefined): boolean =>
    !!s?.lastSeenAt && (Date.now() - new Date(s.lastSeenAt).getTime()) < USER_SESSION_STALE_MS,
  // Attempts to claim a device slot at login. If this exact deviceId
  // already has a (possibly stale) slot, it's just refreshed — logging out
  // and back in on the same device never counts as a new one. Otherwise, a
  // new slot is added only if fewer than MAX_USER_SESSION_DEVICES OTHER
  // devices are currently live; if the cap is already full, returns
  // `{ ok: false, liveSessions }` (the other live devices) so the caller
  // can show which devices are blocking the login, without claiming
  // anything.
  claimUserSessionSlot: async (
    email: string, deviceId: string, deviceLabel: string, sessionToken: string
  ): Promise<{ ok: boolean; liveSessions: UserSessionSlot[] }> => {
    const all = await hrActions.getUserSessions(email);
    const live = all.filter(s => hrActions.isSessionSlotLive(s));
    const others = live.filter(s => s.deviceId !== deviceId);
    if (others.length >= MAX_USER_SESSION_DEVICES) {
      return { ok: false, liveSessions: others };
    }
    const existing = live.find(s => s.deviceId === deviceId);
    const now = new Date().toISOString();
    const next: UserSessionSlot[] = [
      ...others,
      { deviceId, deviceLabel, sessionToken, loggedInAt: existing?.loggedInAt || now, lastSeenAt: now },
    ];
    try {
      await pbUpsertByField(USER_SESSIONS_COLLECTION, 'email', userSessionEmailKeyFor(email), { data: next });
    } catch (err) {
      // Fails OPEN — never block someone's login over a session-tracking
      // storage hiccup (e.g. hr_user_sessions not existing yet mid-
      // migration, see plan 027). The 2-device cap simply doesn't get
      // enforced for this one login attempt; nothing about auth itself
      // depends on this write succeeding.
      console.warn('[session] claimUserSessionSlot storage error, allowing login without persisting the slot:', err);
    }
    return { ok: true, liveSessions: next };
  },
  // Called periodically while a dashboard session is open. Returns false if
  // this device's slot is gone — either removed remotely (the employee hit
  // "Log out" on this device from the Devices card on another device/tab)
  // or evicted by a "log out everywhere" forced login — the caller should
  // force a local logout when this happens.
  touchUserSessionSlot: async (email: string, deviceId: string, sessionToken: string): Promise<boolean> => {
    try {
      const cleanEmail = (email || '').toLowerCase().trim();
      if (!cleanEmail || !deviceId || !sessionToken) return true;

      const all = await hrActions.getUserSessions(cleanEmail);
      const mine = all.find(s => s.deviceId === deviceId);

      if (!mine) {
        // Device slot was cleared or predates current session — re-claim slot for this active device session
        await hrActions.claimUserSessionSlot(cleanEmail, deviceId, typeof navigator !== 'undefined' ? (navigator.userAgent.includes('Chrome') ? 'Browser' : 'Device') : 'Device', sessionToken);
        return true;
      }

      // If slot exists but sessionToken was explicitly changed by another login on this device -> superseded
      if (mine.sessionToken && mine.sessionToken !== sessionToken) {
        return false;
      }

      const next = all.map(s => s.deviceId === deviceId ? { ...s, sessionToken, lastSeenAt: new Date().toISOString() } : s);
      await pbUpsertByField(USER_SESSIONS_COLLECTION, 'email', userSessionEmailKeyFor(cleanEmail), { data: next });
      return true;
    } catch (err) {
      console.warn('[session] touchUserSessionSlot network/server error, maintaining local session:', err);
      return true; // Never log user out on a temporary network error or fetch timeout
    }
  },
  // Removes exactly one device's slot — used both by the Profile page's
  // "Logged-in Devices" card (logging out another device remotely) and by
  // this device's own explicit Log Out (see logoutSession below).
  removeUserSessionDevice: async (email: string, deviceId: string): Promise<void> => {
    const all = await hrActions.getUserSessions(email);
    const next = all.filter(s => s.deviceId !== deviceId);
    await pbUpsertByField(USER_SESSIONS_COLLECTION, 'email', userSessionEmailKeyFor(email), { data: next });
  },
  // Wipes every device slot at once — used by "Log out from everywhere and
  // sign in here" on the login screen when the 2-device cap is already full.
  clearAllUserSessions: async (email: string): Promise<void> => {
    const row = await pbFindByField(USER_SESSIONS_COLLECTION, 'email', userSessionEmailKeyFor(email));
    if (row) await pbDelete(USER_SESSIONS_COLLECTION, row.id);
  },
  // Frees just THIS device's slot on explicit logout — skipped for Admin/HR,
  // who never claim one in the first place.
  logoutSession: async (email: string, role: string | null, deviceId: string): Promise<void> => {
    if (!email || role === 'admin' || role === 'hr' || !deviceId) return;
    try { await hrActions.removeUserSessionDevice(email, deviceId); } catch { /* best-effort */ }
  },

  // Single entry point for every "Log Out" button in the app (Sidebar,
  // TopNav, the onboarding-pending gate screen). For Employee/Team Lead
  // accounts this also auto-ends any currently open shift — logging out
  // shouldn't leave a shift silently running with nobody at the desk — and
  // frees the single-session slot so the employee (or someone else) can log
  // back in immediately elsewhere. Returns whether a shift was actually
  // stopped, so the caller can show a heads-up on next login.
  performLogout: async (email: string, role: string | null): Promise<{ shiftStopped: boolean }> => {
    let shiftStopped = false;
    if (email && role !== 'admin' && role !== 'hr') {
      try {
        const open = await hrActions.getOpenShift(email);
        if (open) {
          // One repeat after a failure (ending an open shift is safe to repeat). If it still cannot be confirmed the shift is left for the
          // server's safety net, which ends it at the last time the tab was seen: nothing is credited for the time after the person left.
          try { await hrActions.clockOut(email); } catch { await new Promise(r => setTimeout(r, 1500)); await hrActions.clockOut(email); }
          shiftStopped = true;
          await hrActions.addNotification(email, 'employee', 'Your shift was automatically ended because you logged out.');
          // performLogout only ever gets a bare email/role — unlike the other
          // 3 shift notification call sites (manual button, GPS geofence,
          // closeStaleManualShiftIfAbandoned), it never had a full Profile
          // object to pull a name/alias/photo from, which is why this used
          // to just print the raw email. Fetching it fresh here is a bit
          // heavier, but logout is infrequent enough that it doesn't matter,
          // and it's what lets this notification carry the same name+alias+
          // profile-picture treatment as every other shift event.
          let actorLabel = email;
          const actorEmailForPush: string | undefined = email;
          try {
            const rawMatches = await pbList('hr_profiles', { filter: pbFilter('email ~ {:email}', { email }) });
            const rawProfile = rawMatches.find((r: PbRow) => (r.email || '').toLowerCase() === email.toLowerCase());
            if (rawProfile) {
              const extras = await getProfileExtras(rawProfile.id);
              actorLabel = displayName(toProfile(rawProfile, extras), 'hr');
            }
          } catch {
            // Best-effort — worst case this notification falls back to the
            // raw email, same as before this fetch existed.
          }
          await hrActions.addNotification('all', 'hr', `${actorLabel} logged out while on shift — their shift was ended automatically.`, 'shift', actorLabel, actorEmailForPush);
          // Dashboard-only for Admin — HR already got the pushable copy above.
          await hrActions.addNotification('all', 'admin', `${actorLabel} logged out while on shift — their shift was ended automatically.`, undefined, undefined, actorEmailForPush);
          // Durable (localStorage, not the per-tab session storage used for
          // the "signed in elsewhere" notice) flag read by auth/page.tsx the
          // next time this exact email logs back in — even if that's after
          // fully closing the browser — so the employee gets a clear heads-up
          // that their shift didn't just keep running unattended.
          if (typeof window !== 'undefined') {
            try { window.localStorage.setItem(`shift_auto_stopped_${email.toLowerCase()}`, '1'); } catch { /* ignore */ }
          }
        }
      } catch { /* best-effort — never block logout on this */ }
    }
    try {
      const deviceId = await getOrCreateDeviceId();
      await hrActions.logoutSession(email, role, deviceId);
    } catch { /* best-effort — never block logout on this */ }
    return { shiftStopped };
  },
  // 2026-09-07: moved off the public PocketBase client onto an
  // authenticated route (/api/tracking/screenshots) — hr_screenshots'
  // List/View rules are locked down as part of the PocketBase public-access
  // audit, so an unauthenticated fetch here would now just 401/403. The
  // route replicates the exact same real-collection + legacy-KV merge this
  // function used to do client-side; see that route's own comment.
  // The WHOLE window (`all=1`) — only for flows that truly need every row:
  // ZIP export, the profile download and the employee-purge cleanup. The
  // interactive viewer uses getScreenshotsPage so it never loads 1,000+ at once.
  getScreenshots: async (filters: { employeeEmail: string; sinceISO?: string; untilISO?: string }): Promise<Screenshot[]> => {
    const token = getAuthToken();
    if (!token) return [];
    const params = new URLSearchParams({ employeeEmail: filters.employeeEmail, all: '1' });
    if (filters.sinceISO) params.set('sinceISO', filters.sinceISO);
    if (filters.untilISO) params.set('untilISO', filters.untilISO);
    const res = await fetch(`${API_BASE}/api/tracking/screenshots?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.items || []) as Screenshot[];
  },
  // One page (50 max) of a window, newest first, plus the window's total.
  getScreenshotsPage: async (
    filters: { employeeEmail: string; sinceISO?: string; untilISO?: string },
    page = 1,
  ): Promise<{ items: Screenshot[]; page: number; totalItems: number; totalPages: number }> => {
    const empty = { items: [] as Screenshot[], page, totalItems: 0, totalPages: 1 };
    const token = getAuthToken();
    if (!token) return empty;
    const params = new URLSearchParams({ employeeEmail: filters.employeeEmail, page: String(page) });
    if (filters.sinceISO) params.set('sinceISO', filters.sinceISO);
    if (filters.untilISO) params.set('untilISO', filters.untilISO);
    const res = await fetch(`${API_BASE}/api/tracking/screenshots?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return empty;
    const data = await res.json();
    return { items: (data.items || []) as Screenshot[], page: data.page ?? page, totalItems: data.totalItems ?? 0, totalPages: data.totalPages ?? 1 };
  },
  // Retained for the deleteEmployee purge flow (still on the public client
  // for now — see the standing note on that migration in
  // /api/admin/profile/route.ts). The routine monthly sweep no longer calls
  // this directly — see checkScreenshotRetention below.
  deleteScreenshots: async (ids: string[]): Promise<void> => {
    const realIds = ids.filter(id => looksLikeRealId(id));
    const legacyIds = ids.filter(id => !looksLikeRealId(id));
    // allSettled, not all: a single already-gone/stale screenshot row must
    // not abort deletion of the rest of the batch (this used to bubble up
    // and kill the whole employee-delete flow on one bad row).
    await Promise.allSettled([
      ...realIds.map(id => pbDelete('hr_screenshots', id)),
      legacyIds.length ? pbDeleteKVByKeys(legacyIds.map(id => `screenshot_${id}`)) : Promise.resolve(),
    ]);
  },
};

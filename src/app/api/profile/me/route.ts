import { NextResponse } from 'next/server';
import { requireSession, verifyPassword, hashPassword, signSessionToken } from '@/lib/serverAuth';
import type { PbRow } from '@/lib/pbTypes';
import { recordPasswordChange } from '@/lib/server/passwordChanges';
import { classifySelfProfilePatch } from '@/lib/profileSelfFields';
import { cleanLayout } from '@/lib/core/dashboardLayout';
import { DOCS_BUDGET_BYTES, cleanChangeRequests, docSizesByItem, missingResubmissions, overBudgetMessage, storedDocsBytes } from '@/lib/core/onboarding';
import {
  adminFindProfileByEmail,
  adminUpdateProfile,
  adminGetExtras,
  adminGetDashboardLayout,
  adminSetDashboardLayout,
  adminMergeExtras,
  adminMergeDocs,
  adminUploadProfilePicture,
  adminGetProfileDocs,
} from '@/lib/pbAdmin';

export const runtime = 'edge';

// Server-side replacement for employee/profile/page.tsx's bank details /
// contact numbers / CV / ID scans / passport / profile picture — the exact
// same set of fields hrActions.updateProfileDetails handles client-side,
// just scoped here so the caller can only ever read or write their OWN
// record (identified by their verified session JWT), never anyone else's.
// This is the second collection of fields moved off the fully-public
// hr_profiles/hr_delcargo_store path, after the login/salary migration —
// see Notes on the auth refactor for what's still NOT covered yet (HR/Admin
// managing OTHER employees' profiles — role changes, onboarding approval,
// offboarding, base salary edits — which remain on the public client for
// now and need their own follow-up pass).
// approvalStatus is included here so a new employee's own onboarding
// submission can set it to 'pending' server-side — the counterpart to
// onboardingCompleted below. HR/Admin's actual approve/reject decision
// (setting it to 'approved'/'rejected' + reviewer fields) goes through the
// separate hr/admin-gated /api/admin/profile route, never this one.
// approvalStatus is NOT written from the body: classifySelfProfilePatch only reports that the
// employee is submitting for review, and the route stores 'pending' itself.
const KV_EXTRA_KEYS = ['personalPhone', 'companyPhone'] as const;
const KV_DOC_KEYS = ['cvFileName', 'cvFileData', 'identityDocs', 'passportFileName', 'passportFileData'] as const;
const REAL_FIELD_MAP: Record<string, string> = {
  bankName: 'bank_name',
  accountNumber: 'account_number',
  iban: 'iban',
  // Self-service onboarding completion flag — written by the new-employee
  // onboarding form and by the "resubmit after rejection" reset in
  // (dashboard)/layout.tsx (both mutate the CURRENT session's own profile,
  // so this stays in the self-scoped route rather than the HR/Admin one).
  onboardingCompleted: 'onboarding_completed',
};

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });

  try {
    const profile = await adminFindProfileByEmail(session.email);
    if (!profile) return NextResponse.json({ error: 'Profile not found.' }, { status: 404 });

    let layoutUnknown = false;
    const [extras, docs, layout] = await Promise.all([
      adminGetExtras(profile.id),
      adminGetProfileDocs(profile.id),
      // A layout that cannot be read must not hide the profile, but it must not look like there is none either.
      adminGetDashboardLayout(profile.id).catch(() => { layoutUnknown = true; return null; }),
    ]);

    return NextResponse.json({
      id: profile.id,
      bankName: profile.bank_name || '',
      accountNumber: profile.account_number || '',
      iban: profile.iban || '',
      personalPhone: extras?.personalPhone || '',
      companyPhone: extras?.companyPhone || '',
      cvFileName: docs?.cvFileName || '',
      identityDocs: docs?.identityDocs || [],
      dashboardLayout: cleanLayout(layout),
      dashboardLayoutUnknown: layoutUnknown,
      passportFileName: docs?.passportFileName || '',
      // How much of the shared documents budget is used (the files themselves are never sent here).
      docsBytes: storedDocsBytes(docs),
      docSizes: docSizesByItem(docs),
      // File *data* (base64) is intentionally omitted from the GET response
      // beyond what's needed to show "a document is on file" — the profile
      // page only needs the filenames to render its "Uploaded" state, not
      // the raw bytes, unless/until it actually needs to display or
      // re-download them. Keeps this response small.
    });
  } catch (err) {
    console.error('[profile/me GET] error:', err);
    return NextResponse.json({ error: 'Could not load profile.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await requireSession(request);
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });

  let body: PbRow;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  // Employees may only change an explicit allow-list of their own fields (see profileSelfFields.ts);
  // anything HR-controlled (approvalStatus decision, role, salary, ...) is refused here.
  const checked = classifySelfProfilePatch(body);
  if (!checked.ok) return NextResponse.json({ error: checked.error, fields: checked.fields }, { status: checked.status });
  body = checked.fields as PbRow;

  try {
    const profile = await adminFindProfileByEmail(session.email);
    if (!profile) return NextResponse.json({ error: 'Profile not found.' }, { status: 404 });

    // Change-password path — deliberately handled first and separately from
    // the plain field passthrough below. This replaces
    // employee/profile/page.tsx's old client-side check
    // (`profile.password !== currentPass`), which compared against the
    // plaintext password field returned by the fully-public useProfiles()
    // list — meaning literally anyone fetching hr_profiles anonymously
    // already saw it, current-password check or not. Here the real stored
    // value never leaves the server: verifyPassword handles both a
    // pre-migration plaintext row and a post-migration bcrypt hash (see
    // src/lib/serverAuth.ts), and the new password is always stored hashed.
    if (body.currentPassword !== undefined && body.newPassword !== undefined) {
      const ok = await verifyPassword(body.currentPassword, profile.password);
      if (!ok) {
        return NextResponse.json({ error: 'Current password is incorrect.' }, { status: 400 });
      }
      if (typeof body.newPassword !== 'string' || body.newPassword.length < 6) {
        return NextResponse.json({ error: 'New password must be at least 6 characters.' }, { status: 400 });
      }
      const hashed = await hashPassword(body.newPassword);
      // Signs out every session opened with the old password; this one gets a fresh token below.
      await recordPasswordChange(profile.id);
      await adminUpdateProfile(profile.id, { password: hashed });
      await recordPasswordChange(profile.id);
      // Plan 013 step 2: a successful self-service password change is
      // exactly the event mustChangePassword (set on onboarding approval
      // or an admin-triggered reset — see admin/profile/route.ts) exists
      // to require, so clear it here rather than leaving it forever true.
      const existingExtras = await adminGetExtras(profile.id);
      if (existingExtras.mustChangePassword) {
        await adminMergeExtras(profile.id, { mustChangePassword: false });
      }
      return NextResponse.json({ ok: true, token: await signSessionToken({ email: session.email, role: session.role }) });
    }

    // Someone HR sent back must send every item HR marked. Checked before anything is written.
    const current = checked.submitsOnboarding ? await adminGetExtras(profile.id) : null;
    const asked = current?.approvalStatus === 'rejected' ? cleanChangeRequests(current.approvalChanges) : [];
    if (asked.length > 0) {
      const missing = missingResubmissions(asked, body, profile.region);
      if (missing.length > 0) return NextResponse.json({ error: `Still needed: ${missing.join(', ')}.` }, { status: 400 });
    }

    if (body.onboardingCompleted === false) {
      const extras = current ?? await adminGetExtras(profile.id);
      if (cleanChangeRequests(extras.approvalChanges).length > 0) {
        return NextResponse.json({ error: 'Send the items HR asked for instead.' }, { status: 400 });
      }
    }

    // The documents (CV, identity scans, passport) share one stored record with a size limit. Check that BEFORE
    // anything is written, so a too-large file cannot leave the bank details or phones half-saved.
    const docUpdates: PbRow = {};
    for (const key of KV_DOC_KEYS) {
      if (body[key] !== undefined) docUpdates[key] = body[key];
    }
    const existingDocs: PbRow = Object.keys(docUpdates).length > 0 ? await adminGetProfileDocs(profile.id) : {};
    if (Object.keys(docUpdates).length > 0) {
      const kept = Object.fromEntries(Object.entries(existingDocs).filter(([key]) => !(key in docUpdates)));
      const left = DOCS_BUDGET_BYTES - storedDocsBytes(kept);
      if (storedDocsBytes({ ...kept, ...docUpdates }) > DOCS_BUDGET_BYTES) {
        return NextResponse.json({ error: overBudgetMessage(left) }, { status: 413 });
      }
    }

    // Another device may have saved a newer arrangement since this one was loaded. (A check, not a lock: the database has
    // no conditional write, so two saves in the same instant can still cross.)
    const layout = body.dashboardLayout !== undefined ? cleanLayout(body.dashboardLayout) : null;
    if (layout) {
      const current = cleanLayout(await adminGetDashboardLayout(profile.id));
      if (current && current.at > layout.at) {
        return NextResponse.json({ error: 'A newer dashboard layout was saved on another device.' }, { status: 409 });
      }
    }

    const realFields: PbRow = {};
    for (const [clientKey, pbKey] of Object.entries(REAL_FIELD_MAP)) {
      if (body[clientKey] !== undefined) realFields[pbKey] = body[clientKey];
    }
    // Finishing onboarding opens the dashboard unless a status says otherwise, so that flag is saved after everything else.
    const completes = realFields.onboarding_completed === true;
    if (completes) delete realFields.onboarding_completed;
    if (Object.keys(realFields).length > 0) {
      await adminUpdateProfile(profile.id, realFields);
    }

    const extraUpdates: PbRow = {};
    for (const key of KV_EXTRA_KEYS) {
      if (body[key] !== undefined) extraUpdates[key] = body[key];
    }
    if (layout) await adminSetDashboardLayout(profile.id, layout);
    if (Object.keys(docUpdates).length > 0) {
      await adminMergeDocs(profile.id, docUpdates, existingDocs);
    }

    if (body.profilePicture !== undefined) {
      await adminUploadProfilePicture(profile.id, body.profilePicture);
    }

    // Written last, so a submission only reaches HR once everything in it has been saved.
    // HR may have decided again while the files were uploading; that newer decision stands.
    const resubmits = !!current && current.approvalStatus !== 'approved';
    if (resubmits || Object.keys(extraUpdates).length > 0) {
      // Server decides the status: 'pending' (HR/Admin approve or reject elsewhere). An already approved profile is
      // left approved, and a decision HR made while the files were uploading stands.
      await adminMergeExtras(profile.id, (stored: { approvalReviewedAt?: string }) => ({
        ...extraUpdates,
        ...(resubmits && stored.approvalReviewedAt === current!.approvalReviewedAt ? { approvalStatus: 'pending', approvalChanges: [] } : {}),
      }));
    }
    if (completes) await adminUpdateProfile(profile.id, { onboarding_completed: true });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[profile/me PATCH] error:', err);
    return NextResponse.json({ error: 'Could not save changes. Please try again.' }, { status: 500 });
  }
}

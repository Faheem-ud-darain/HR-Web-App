'use client';
// Payroll domain — extracted from hrData.ts (plan 014).
import { useQuery } from '@tanstack/react-query';
import { getAuthToken } from '../session';
import { API_BASE } from '../apiBase';
import type { PayrollRecord, PayrollSelf } from './types';
import { computePayrollView } from '../core/payroll';
import type { PayrollCorrection } from '../core/payrollCorrections';

// Migrated off the public pb.collection('hr_payroll').getFullList() call —
// hr_payroll's PocketBase rules are locked to admins-only (plan 012 Phase
// 1). The route itself (src/app/api/admin/payroll/route.ts, GET) decides
// scope from the verified session: HR/Admin get the full company-wide
// list (unchanged behavior for admin/payroll, hr/payroll, the admin
// dashboard, and admin/insights — all already role-gated pages), anyone
// else gets only their OWN records (needed because TopNav's search bar
// calls this hook unconditionally for every role).
export function usePayroll(options: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: ['hr_payroll'],
    queryFn: async (): Promise<PayrollRecord[]> => {
      const token = getAuthToken();
      if (!token) return [];
      const res = await fetch(`${API_BASE}/api/admin/payroll`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 || res.status === 403) return [];
      if (!res.ok) throw new Error(`Payroll request failed (${res.status})`); // not "no payroll": a failed read must not look empty
      const data = await res.json();
      return data.records || [];
    },
  });
}

// HR/Admin-only: one employee's payroll rows, via the same route's
// ?employeeId= scope. Used by exportEmployeeArchive's "Download Archive"
// action (was previously a direct public pbList call against hr_payroll).
export async function getPayrollForEmployeeAdmin(employeeId: string): Promise<PbRow[]> {
  const token = getAuthToken();
  if (!token) return [];
  const res = await fetch(`${API_BASE}/api/admin/payroll?employeeId=${encodeURIComponent(employeeId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.records || [];
}

// HR/Admin-only: purges one employee's payroll rows. Used by
// deleteEmployee's permanent-delete purge flow (was previously a direct
// public pbList+pbDelete pair against hr_payroll). Best-effort, like the
// career-applications equivalent — a failed purge here shouldn't abort the
// rest of deleteEmployee's cleanup.
export async function deletePayrollForEmployeeAdmin(employeeId: string): Promise<void> {
  const token = getAuthToken();
  if (!token) throw new Error('Not signed in.');
  const res = await fetch(`${API_BASE}/api/admin/payroll?employeeId=${encodeURIComponent(employeeId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error('Could not delete the payroll records.');
}

// Employee/HR/Admin's OWN salary data, via the new server-side
// /api/payroll/me route (see that route's comment) — replaces the old
// pattern of usePayroll() + useProfiles() fetching EVERY employee's salary
// and base pay into the browser just to filter down to one person's own
// numbers. Requires a valid session JWT (src/lib/session.ts's
// getAuthToken()) from the new server-side login — see src/app/auth/page.tsx.
// The signed-in person's own pay. Only a definite "no" gives null; a failed or half-answered request THROWS, so the screen shows an error and
// retries instead of a salary of 0 and "no salary slips" (which reads as "you have no pay record").
export async function fetchPayrollSelf(token: string | null): Promise<PayrollSelf | null> {
  if (!token) return null;
  const res = await fetch(`${API_BASE}/api/payroll/me`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401 || res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw new Error(`Pay request failed (${res.status})`);
  // Route responds as { profile: {...}, pendingIncrement, payrollRecord } — flattened here into one PayrollSelf object for callers.
  const data = await res.json();
  if (!data?.profile) return null;
  return { ...data.profile, pendingIncrement: data.pendingIncrement || 0, payrollRecord: data.payrollRecord || null };
}

export function usePayrollSelf() {
  return useQuery({
    queryKey: ['payroll_self'],
    retry: 2,
    queryFn: () => fetchPayrollSelf(getAuthToken()),
  });
}

// HR/Admin payroll writes (see /api/admin/payroll). The browser only says WHO, WHICH MONTH and WHAT HR typed (a bonus): the
// server works out every figure itself, adds any raise and the held-back first-month pay in a safe order, and returns the
// record it saved.
export type PayrollAdminAction =
  | { action: 'pay' | 'recordPaid'; employeeId: string; month: string }
  | { action: 'setBonus'; employeeId: string; month: string; bonus: number };

export async function payrollAdminAction(body: PayrollAdminAction): Promise<{ status?: 'paid' | 'already_paid'; record: PayrollRecord }> {
  const token = getAuthToken();
  if (!token) throw new Error('Not signed in.');
  const res = await fetch(`${API_BASE}/api/admin/payroll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Request failed: ${res.status}`);
  return data;
}

// ── Corrections after payment (lib/core/payrollCorrections.ts; route /api/admin/payroll/corrections) ──
export function usePayrollCorrections(options: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: ['hr_payroll_corrections'],
    staleTime: 30_000,
    queryFn: async (): Promise<{ configured: boolean; corrections: PayrollCorrection[] }> => {
      const token = getAuthToken();
      if (!token) return { configured: true, corrections: [] };
      const res = await fetch(`${API_BASE}/api/admin/payroll/corrections`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('Could not load corrections.');
      const data = await res.json();
      return { configured: data.configured !== false, corrections: data.corrections || [] };
    },
  });
}

export async function createPayrollCorrection(args: { employeeId: string; month: string; correctedAmount: number; reason: string }): Promise<PayrollCorrection> {
  const token = getAuthToken();
  if (!token) throw new Error('Not signed in.');
  const res = await fetch(`${API_BASE}/api/admin/payroll/corrections`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Request failed: ${res.status}`);
  return data.correction;
}

export async function settlePayrollCorrection(id: string, note = ''): Promise<void> {
  const token = getAuthToken();
  if (!token) throw new Error('Not signed in.');
  const res = await fetch(`${API_BASE}/api/admin/payroll/corrections`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ id, note }),
  });
  if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data?.error || `Request failed: ${res.status}`); }
}

// Counts how many anniversary "events" (same month/day as salaryStartDate,
// one per year) have occurred on or before today, and have not yet been
// applied to base_salary. This intentionally catches up multiple missed
// years at once — e.g. a salaryStartDate set 4 years in the past with no
// prior processing history returns 4, not 0 or 1 — so setting a backdated
// salaryStartDate correctly backfills every increment that should already
// have happened, rather than only ever firing one at a time going forward.
//
// These 3 functions now just delegate to src/lib/incrementMath.ts, which
// holds the actual (identical, unchanged) implementation — pulled out into
// its own file with no client-only imports so the new server-side
// /api/payroll/me route (see that route + Notes on the auth refactor) can
// reuse the exact same math without dragging hrData.ts's React/React-Query/
// browser-`pb`-instance imports into the Edge runtime bundle. Re-exported
// here under their original names so no existing call site anywhere in the
// app needs to change.
import { getMissedIncrementEvents, getPendingIncrement, getIncrementHistory, getPendingIncrementForPayrollMonth } from '../incrementMath';
import type { PbRow } from '@/lib/pbTypes';
export { getMissedIncrementEvents, getPendingIncrement, getIncrementHistory, getPendingIncrementForPayrollMonth };
export type { IncrementEvent } from '../incrementMath';

export { getFinalLeavePayout, getAbsenceDeductionForMonth, getShiftShortfallDeduction, canReviewPreviousMonthPayroll, previousPayrollMonthKey } from '../core/payroll';

export const payrollActions = {
  // computePayrollView is pure (no writes) and lives in ../core/payroll so the
  // server can share it; callers decide whether/when to persist via
  // payrollAdminAction (e.g. only on "Process").
  computePayrollView,
};

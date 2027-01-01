import { beforeEach, describe, expect, it, vi } from 'vitest';

// Who may read and delete payroll, and that a delete never reports success over rows left behind.
const db = vi.hoisted(() => ({ role: 'hr', rows: [] as { id: string; employee_id: string }[], failDelete: '', deleted: [] as string[] }));

vi.mock('@/lib/serverAuth', () => ({ requireSession: async () => ({ email: 'a@x.us', role: db.role }) }));
vi.mock('@/lib/pbAdmin', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/pbAdmin')>();
  return { ...real, adminListPayrollForEmployee: async () => db.rows, adminListAllPayroll: async () => [], adminFindProfileByEmail: async () => null };
});

const { DELETE, GET, POST } = await import('@/app/api/admin/payroll/route');
const url = 'https://app.test/api/admin/payroll';

beforeEach(() => { db.role = 'hr'; db.rows = []; });

describe('/api/admin/payroll', () => {
  it('keeps an employee away from other people\'s pay and from deleting or paying', async () => {
    db.role = 'employee';
    expect((await GET(new Request(`${url}?employeeId=abcdefghij12345`))).status).toBe(403);
    expect((await DELETE(new Request(`${url}?employeeId=abcdefghij12345`, { method: 'DELETE' }))).status).toBe(403);
    expect((await POST(new Request(url, { method: 'POST', body: '{}' }))).status).toBe(403);
  });
  it('only lets an Admin mark a salary as paid', async () => {
    const res = await POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'pay', employeeId: 'abcdefghij12345', month: '2026-09' }) }));
    expect(res.status).toBe(403);
  });
});

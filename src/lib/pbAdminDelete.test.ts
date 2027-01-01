import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminDeletePayrollForEmployee, adminListAllPayroll, pbAdminFetch } from './pbAdmin';

// The real paging and delete helpers, with the network replaced.
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const serve = (handler: (url: string, method: string) => Response) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
  url.includes('auth-with-password') ? json({ token: 't' }) : handler(url, init?.method || 'GET')));

process.env.PB_ADMIN_EMAIL = 'a@x.us';
process.env.PB_ADMIN_PASSWORD = 'test';
afterEach(() => { vi.unstubAllGlobals(); });

describe('payroll rows', () => {
  it('reads past the first 500', async () => {
    serve(url => json({ items: Array.from({ length: url.includes('&page=1&') ? 500 : 20 }, (_, i) => ({ id: String(i) })) }));
    expect(await adminListAllPayroll()).toHaveLength(520);
  });
  it('fails loudly when a row cannot be deleted, but not when it was already gone', async () => {
    let status = 400;
    serve((_url, method) => (method === 'DELETE' ? json({ message: 'no' }, status) : json({ items: [{ id: 'r1' }] })));
    await expect(adminDeletePayrollForEmployee('abc')).rejects.toThrow(/could not be deleted/);
    status = 404;
    await expect(adminDeletePayrollForEmployee('abc')).resolves.toBeUndefined();
  });
  it('refuses a path that hides ".." behind a tab', async () => {
    await expect(pbAdminFetch('/api/collections/x/records/.\t./y')).rejects.toThrow(/Refusing/);
  });
});

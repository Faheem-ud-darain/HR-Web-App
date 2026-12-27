import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real self-service route with the session and database mocked: someone sent back must send every marked item.
const merge = vi.fn(async (_id: string, _patch: Record<string, unknown>) => {});
const update = vi.fn(async () => {});
let extras: Record<string, unknown> = {};

vi.mock('@/lib/serverAuth', () => ({ requireSession: vi.fn(async () => ({ email: 'e@x.us', role: 'employee' })), verifyPassword: vi.fn(), hashPassword: vi.fn() }));
vi.mock('@/lib/pbAdmin', () => ({
  adminFindProfileByEmail: vi.fn(async () => ({ id: 'abcdefghij12345' })),
  adminUpdateProfile: update,
  adminGetExtras: vi.fn(async () => extras),
  adminMergeExtras: merge,
  adminMergeDocs: vi.fn(async () => {}),
  adminUploadProfilePicture: vi.fn(async () => {}),
  adminGetProfileDocs: vi.fn(async () => ({})),
}));

const { PATCH } = await import('@/app/api/profile/me/route');
const send = (body: unknown) => PATCH(new Request('http://x/api/profile/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  extras = { approvalStatus: 'rejected', approvalChanges: [{ item: 'cv', reason: 'old' }, { item: 'bank', reason: 'wrong' }] };
});

describe('sending requested changes', () => {
  it('refuses a submission that leaves a marked item out, and writes nothing', async () => {
    const res = await send({ cvFileName: 'cv.pdf', cvFileData: 'data:application/pdf;base64,AA', approvalStatus: 'pending' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Bank details/);
    expect(merge).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
  it('goes back to pending with nothing left marked once all are sent', async () => {
    const res = await send({ cvFileName: 'cv.pdf', cvFileData: 'data:application/pdf;base64,AA', bankName: 'B', accountNumber: '123456', iban: '', approvalStatus: 'pending' });
    expect(res.status).toBe(200);
    expect(merge).toHaveBeenCalledWith('abcdefghij12345', { approvalStatus: 'pending', approvalChanges: [] });
  });
});

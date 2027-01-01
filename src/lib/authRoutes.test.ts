import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Sign-in and Forgot Password, run through the real routes, hashing and counters with only the database and e-mail replaced.
const db = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  rows: new Map<string, { id: string; data: unknown }>(),
  extras: {} as Record<string, unknown>,
  mails: [] as { to: string; otp: string }[],
}));

vi.mock('@/lib/serverEmail', () => ({ sendOtpEmail: async (to: string, otp: string) => { db.mails.push({ to, otp }); } }));
const admin = () => ({
  adminFindProfileByEmail: async (email: string) => (db.profile && db.profile.email === email ? db.profile : null),
  adminFindByField: async (c: string, _f: string, key: string) => (c === 'hr_profile_extras' ? { id: 'x', data: db.extras } : db.rows.get(`${c}:${key}`) ?? null),
  adminUpsertByField: async (c: string, _f: string, key: string, data: unknown) => { db.rows.set(`${c}:${key}`, { id: key, data }); },
  adminDeleteByField: async (c: string, _f: string, key: string) => { db.rows.delete(`${c}:${key}`); },
  adminMergeExtras: async (_id: string, patch: Record<string, unknown>) => { Object.assign(db.extras, patch); },
  adminUpdateProfile: async (_id: string, fields: Record<string, unknown>) => { Object.assign(db.profile!, fields); },
  rememberAdminUpsertId: () => {},
  pbAdminFetch: async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PATCH') { Object.assign(db.profile!, JSON.parse(init.body!)); return {}; }
    return url.includes('/hr_profiles/records?') && db.profile ? { items: [{ ...db.profile, full_name: 'E' }] } : { items: [] };
  },
});
vi.mock('@/lib/pbAdmin', () => admin());
vi.mock('./pbAdmin', () => admin());

const login = (await import('@/app/api/auth/login/route')).POST;
const forgot = (await import('@/app/api/auth/forgot-password/route')).POST;
const reset = (await import('@/app/api/auth/reset-password/route')).POST;
const { hashPassword } = await import('@/lib/serverAuth');
const { NextRequest } = await import('next/server');

const call = (route: (r: never) => Promise<Response>, body: unknown) =>
  route(new NextRequest('https://app.test/api/auth', { method: 'POST', body: JSON.stringify(body) }) as never);

beforeAll(() => { process.env.SESSION_JWT_SECRET = 'test-secret-test-secret-test-secret'; });
beforeEach(async () => {
  db.rows.clear(); db.extras = {}; db.mails = [];
  db.profile = { id: 'p1', email: 'e@x.us', role: 'employee', password: await hashPassword('right-password') };
});

describe('sign-in', () => {
  it('accepts the right password and refuses a wrong one, locking after five tries', async () => {
    const ok = await call(login, { email: 'E@x.us', password: 'right-password' });
    expect(await ok.json()).toMatchObject({ role: 'employee', email: 'e@x.us', token: expect.any(String) });
    for (let i = 0; i < 5; i++) expect((await call(login, { email: 'e@x.us', password: 'nope' })).status).toBe(401);
    expect((await call(login, { email: 'e@x.us', password: 'right-password' })).status).toBe(429);
  });
  it('refuses an offboarded account', async () => {
    db.extras = { offboarded: true };
    expect((await call(login, { email: 'e@x.us', password: 'right-password' })).status).toBe(403);
  });
});

describe('forgot password', () => {
  it('answers the same for an address with no account, and sends it nothing', async () => {
    const real = await (await call(forgot, { email: 'e@x.us' })).json();
    const unknown = await (await call(forgot, { email: 'nobody@x.us' })).json();
    expect(unknown).toEqual(real);
    expect(db.mails.map(m => m.to)).toEqual(['e@x.us']);
    // The cooldown answers alike too.
    expect((await call(forgot, { email: 'e@x.us' })).status).toBe(429);
    expect((await call(forgot, { email: 'nobody@x.us' })).status).toBe(429);
  });
  it('sets the new password with the e-mailed code, once, and ends older sessions', async () => {
    await call(forgot, { email: 'e@x.us' });
    const otp = db.mails[0].otp;
    expect(otp).toMatch(/^\d{6}$/);
    expect((await call(reset, { email: 'e@x.us', otp, newPassword: '12345' })).status).toBe(400);
    expect((await call(reset, { email: 'e@x.us', otp, newPassword: 'brand-new' })).status).toBe(200);
    expect(db.extras.passwordChangedAt).toEqual(expect.any(String));
    expect((await call(reset, { email: 'e@x.us', otp, newPassword: 'again-new' })).status).toBe(400);
    expect((await call(login, { email: 'e@x.us', password: 'brand-new' })).status).toBe(200);
  });
  it('stops accepting guesses after five, even the right one', async () => {
    await call(forgot, { email: 'e@x.us' });
    const otp = db.mails[0].otp;
    const wrong = otp === '100000' ? '100001' : '100000';
    for (let i = 0; i < 5; i++) await call(reset, { email: 'e@x.us', otp: wrong, newPassword: 'brand-new' });
    expect((await call(reset, { email: 'e@x.us', otp, newPassword: 'brand-new' })).status).toBe(400);
  });
});

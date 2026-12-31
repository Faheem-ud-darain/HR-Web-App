import { describe, it, expect, vi, beforeEach } from 'vitest';

// The collection, as rows keyed by their address.
const rows = new Map<string, string[]>();
let writesFail = false;
const addressIn = (filter: string) => [...filter.matchAll(/['"]([^'"]*)['"]/g)].map(m => m[1]);
const write = async (email: string, ids: string[]) => { if (writesFail) throw new Error('no reply'); rows.set(email, ids); };
vi.mock('../pocketbase', () => ({
  pb: {
    collection: () => ({
      getFullList: async ({ filter }: { filter: string }) => addressIn(filter).filter(e => rows.has(e)).map(email => ({ email, read_ids: rows.get(email) })),
      getFirstListItem: async (filter: string) => {
        const [email] = addressIn(filter);
        if (!rows.has(email)) throw Object.assign(new Error('not found'), { status: 404 });
        return { id: email, read_ids: rows.get(email) };
      },
      update: (id: string, data: { read_ids: string[] }) => write(id, data.read_ids),
      create: (data: { email: string; read_ids: string[] }) => write(data.email, data.read_ids),
    }),
    filter: (s: string, params: Record<string, string>) => s.replace(/\{:(\w+)\}/g, (_, k) => JSON.stringify(params[k])),
  },
}));
const { notificationActions } = await import('./notifications');

const ann = (id: string, important = false) => ({ id, important }) as Parameters<typeof notificationActions.markAnnouncementsSeen>[0][number];
const readMap = () => notificationActions.getAnnouncementReadMap({ emails: ['a@b.us'] });

// Each test starts a minute later, so no read saved by an earlier one is reused.
let clock = Date.now();
beforeEach(() => { rows.clear(); rows.set('a@b.us', ['old']); writesFail = false; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(clock += 60_000); });

describe('viewing announcements', () => {
  it('records views apart from acknowledgments, and returns what was there before', async () => {
    let before = {};
    await notificationActions.markAnnouncementsSeen([ann('old'), ann('new'), ann('big', true)], 'a@b.us', b => { before = b; });
    expect(rows.get('a@b.us')).toEqual(['old']);
    expect(rows.get('a@b.us.seen.invalid')).toEqual(['new', 'seen:big']);
    expect(Object.keys(before)).toEqual(['old']);
    const after = await readMap();
    expect(after).toEqual({ old: ['a@b.us'], new: ['a@b.us'], 'seen:big': ['a@b.us'] });
    expect(notificationActions.isAnnouncementRead(ann('big', true), 'a@b.us', after)).toBe(false);
    expect(notificationActions.isAnnouncementSeen(ann('big', true), 'a@b.us', after)).toBe(true);
  });

  it('hands over the earlier state even when the write gets no reply', async () => {
    writesFail = true;
    let before = {};
    await expect(notificationActions.markAnnouncementsSeen([ann('new')], 'a@b.us', b => { before = b; })).rejects.toThrow('no reply');
    expect(Object.keys(before)).toEqual(['old']);
  });

  it('keeps both when a view and an acknowledgment are saved together', async () => {
    await Promise.all([notificationActions.markAnnouncementsSeen([ann('x')], 'a@b.us'), notificationActions.markAnnouncementRead('y', 'a@b.us')]);
    expect(Object.keys(await readMap()).sort()).toEqual(['old', 'x', 'y']);
  });
});

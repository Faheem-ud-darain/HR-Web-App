import { describe, it, expect, vi, beforeEach } from 'vitest';

const getFirstListItem = vi.fn();
const update = vi.fn();
vi.mock('../pocketbase', () => ({ pb: { collection: () => ({ getFirstListItem, update }), filter: (s: string) => s } }));
const { notificationActions } = await import('./notifications');

const ann = (id: string, important = false) => ({ id, important }) as Parameters<typeof notificationActions.markAnnouncementsSeen>[0][number];

beforeEach(() => { getFirstListItem.mockReset(); update.mockReset(); });

describe('viewing announcements', () => {
  it('records an important one as seen, not as acknowledged, and returns what was there before', async () => {
    getFirstListItem.mockResolvedValue({ id: 'r1', read_ids: ['old'] });
    let before = {};
    await notificationActions.markAnnouncementsSeen([ann('old'), ann('new'), ann('big', true)], 'a@b.us', b => { before = b; });
    expect(update).toHaveBeenCalledWith('r1', { read_ids: ['old', 'new', 'seen:big'] }, expect.anything());
    expect(Object.keys(before)).toEqual(['old']);
    const after = { 'seen:big': ['a@b.us'] };
    expect(notificationActions.isAnnouncementRead(ann('big', true), 'a@b.us', after)).toBe(false);
    expect(notificationActions.isAnnouncementSeen(ann('big', true), 'a@b.us', after)).toBe(true);
  });

  it('hands over the earlier state even when the write gets no reply', async () => {
    getFirstListItem.mockResolvedValue({ id: 'r1', read_ids: ['old'] });
    update.mockRejectedValue(new Error('no reply'));
    let before = {};
    await expect(notificationActions.markAnnouncementsSeen([ann('new')], 'a@b.us', b => { before = b; })).rejects.toThrow('no reply');
    expect(Object.keys(before)).toEqual(['old']);
  });
  it('does not let a view and an acknowledgment saved together overwrite each other', async () => {
    let row: string[] = [];
    getFirstListItem.mockImplementation(async () => ({ id: 'r1', read_ids: row }));
    update.mockImplementation(async (_id: string, data: { read_ids: string[] }) => { row = data.read_ids; });
    await Promise.all([notificationActions.markAnnouncementsSeen([ann('x')], 'a@b.us'), notificationActions.markAnnouncementRead('y', 'a@b.us')]);
    expect(row).toEqual(['x', 'y']);
  });
});

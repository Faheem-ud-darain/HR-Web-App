import { describe, expect, it } from 'vitest';
import type { InactivityLog, Profile, TimesheetEntry } from '../hr/types';
import { detectAbsences, fullDayCompletedAt } from './absences';

// A 37-minute idle stretch only makes the day an absence if it started BEFORE the person had completed their full day (8 hours, 5 if
// part-time). After that, the day is a present day.
const NOW = new Date('2026-09-11T16:00:00Z'); // a Friday; the day under test is the Wednesday before
const DATE = '2026-09-09';
const emp = (over: Partial<Profile> = {}): Profile => ({
  id: 'p1', fullName: 'Test Employee', email: 'test@delcargo.us', role: 'employee', joinedDate: '2020-01-01',
  onboardingCompleted: true, baseSalary: 22000, teams: [], region: 'Pakistan', ...over,
} as Profile);
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 8, 9, h, m)).toISOString(); // UTC time on the test day
const shift = (from: string, to: string): TimesheetEntry => ({ id: from, employeeEmail: 'test@delcargo.us', date: DATE, clockIn: from, clockOut: to, status: 'completed', approvalStatus: 'pending' } as TimesheetEntry);
const idle = (from: string, to: string): InactivityLog => ({ id: from, employeeEmail: 'test@delcargo.us', startAt: from, endAt: to, durationSeconds: (Date.parse(to) - Date.parse(from)) / 1000 } as InactivityLog);
const run = (p: Profile, timesheets: TimesheetEntry[], inactivityLogs: InactivityLog[]) =>
  detectAbsences({ employees: [p], timesheets, leaves: [], inactivityLogs, ignoredKeys: new Set(), now: NOW }).filter(c => c.date === DATE);

describe('fullDayCompletedAt', () => {
  it('is the instant the shifts add up to the required hours, across several shifts', () => {
    const shifts = [{ clockIn: at(13), clockOut: at(14) }, { clockIn: at(15), clockOut: at(23) }];
    expect(fullDayCompletedAt(shifts, 480, NOW.getTime())).toBe(Date.parse(at(22))); // 1h + 7h
  });
  it('is undefined when the day never reaches the required hours', () => {
    expect(fullDayCompletedAt([{ clockIn: at(13), clockOut: at(19) }], 480, NOW.getTime())).toBeUndefined();
  });
  it('lets an open shift run until now', () => {
    expect(fullDayCompletedAt([{ clockIn: at(13), clockOut: null }], 480, Date.parse(at(23)))).toBe(Date.parse(at(21)));
  });
});

describe('inactivity after the full day is complete', () => {
  const day = [shift(at(13), at(14)), shift(at(15), at(23))]; // 8 hours are done at 22:00

  it('is NOT an absence: the 38-minute stretch starts after 8 hours were completed', () => {
    expect(run(emp(), day, [idle(at(22, 30), at(23, 8))])).toEqual([]);
  });
  it('is still an absence when the 37-minute stretch happens before the day is complete', () => {
    const found = run(emp(), day, [idle(at(18), at(18, 40))]);
    expect(found.map(c => c.reason)).toEqual(['inactivity']);
    expect(found[0].inactivityMinutes).toBe(40);
  });
  it('counts only the part before the full day for a stretch that crosses the line', () => {
    expect(run(emp(), day, [idle(at(21, 30), at(22, 30))])).toEqual([]); // 30 minutes before the line, 30 after
    const found = run(emp(), day, [idle(at(21, 15), at(22, 30))]); // 45 minutes before the line
    expect(found[0].inactivityMinutes).toBe(45);
  });
  it('does not excuse a day that never reaches the full hours', () => {
    const short = [shift(at(13), at(14)), shift(at(15), at(21, 30))]; // 7.5 hours: never completes the day
    expect(run(emp(), short, [idle(at(20, 40), at(21, 30))]).map(c => c.reason)).toEqual(['inactivity']);
  });
  it('uses 5 hours for a part-time employee', () => {
    const part = [shift(at(13), at(19))]; // 5 hours done at 18:00
    expect(run(emp({ partTime: true }), part, [idle(at(18, 10), at(18, 55))])).toEqual([]);
    expect(run(emp(), part, [idle(at(18, 10), at(18, 55))]).map(c => c.reason)).toEqual(['inactivity']); // full-time: only 6 hours, not complete
  });
});

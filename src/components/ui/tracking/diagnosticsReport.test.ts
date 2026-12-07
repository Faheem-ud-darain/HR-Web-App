import { describe, it, expect } from 'vitest';
import { formatDiagnosticsReport } from './diagnosticsReport';
import type { Profile, TrackerDiagnostics } from '@/lib/hrData';

const emp = { id: '1', fullName: 'Esha Irshad', email: 'sofia@delcargo.us', role: 'employee' } as unknown as Profile;
const base: TrackerDiagnostics = {
  employeeEmail: 'sofia@delcargo.us', respondedAt: '2026-12-07T17:06:52Z', appVersion: '31', platform: 'Darwin', deviceLabel: 'Mac',
  connected: true, enabled: false, enabledByHr: true, shiftActive: false, isLocked: false, autostart: true,
};

describe('formatDiagnosticsReport', () => {
  it('says "none" when there is no error and prints no history section', () => {
    const text = formatDiagnosticsReport(emp, base, 'admin');
    expect(text).toContain('Last error: none');
    expect(text).not.toContain('Recent errors');
  });

  it('shows the lasting error with when it started, and the error history', () => {
    const text = formatDiagnosticsReport(emp, {
      ...base, lastError: 'Screen capture blocked', lastErrorAt: '2026-12-07T16:00:00Z',
      errorHistory: [{ at: '2026-12-07T16:00:00Z', kind: 'Capture/upload failed', message: 'Screen capture blocked' }],
    }, 'admin');
    expect(text).toMatch(/Last error: Screen capture blocked \(since /);
    expect(text).toContain('Recent errors (oldest first):');
    expect(text).toContain('Capture/upload failed: Screen capture blocked');
  });
});

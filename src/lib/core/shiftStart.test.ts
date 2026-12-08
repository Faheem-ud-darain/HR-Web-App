import { describe, it, expect } from 'vitest';
import { shiftStartBlock } from './shiftStart';
import { TRACKER_MIN_VERSION } from '../trackerSetup';
import type { TrackerHeartbeat } from '../hr/types';

const hb = (over: Partial<TrackerHeartbeat> = {}): TrackerHeartbeat => ({ agentVersion: TRACKER_MIN_VERSION, captureEnabled: true, ...over }) as TrackerHeartbeat;
const base = { mobile: false, tracked: true, trackerReplied: true, heartbeat: hb(), heartbeatLive: true };

describe('shiftStartBlock', () => {
  it('lets an untracked employee start from a computer', () => {
    expect(shiftStartBlock({ ...base, tracked: false, trackerReplied: false, heartbeat: null, heartbeatLive: false })).toBeNull();
  });
  it('never lets a phone or tablet start a shift, tracked or not', () => {
    expect(shiftStartBlock({ ...base, mobile: true })).toBe('mobile');
    expect(shiftStartBlock({ ...base, mobile: true, tracked: false })).toBe('mobile');
  });
  it('lets a tracked employee start when the tracker answered and is current', () => {
    expect(shiftStartBlock(base)).toBeNull();
  });
  it('lets a tracked employee start on a live heartbeat even when the tracker did not answer', () => {
    expect(shiftStartBlock({ ...base, trackerReplied: false })).toBeNull();
  });
  it('blocks when the tracker neither answered nor has a live heartbeat', () => {
    expect(shiftStartBlock({ ...base, trackerReplied: false, heartbeatLive: false })).toBe('tracker_missing');
    expect(shiftStartBlock({ ...base, trackerReplied: false, heartbeat: null, heartbeatLive: false })).toBe('tracker_missing');
  });
  it('blocks a tracker running a build older than the minimum', () => {
    expect(shiftStartBlock({ ...base, heartbeat: hb({ agentVersion: '0.0.1' }) })).toBe('tracker_outdated');
  });
  it('blocks a current tracker that still uses an old setup code', () => {
    expect(shiftStartBlock({ ...base, heartbeat: hb({ captureEnabled: false, lastCaptureError: 'Setup token not recognized' }) })).toBe('tracker_reconnect');
  });
  it('says connection, not tracker_missing, when the heartbeat could not be READ (a failed check is not a missing tracker)', () => {
    expect(shiftStartBlock({ ...base, trackerReplied: false, heartbeat: null, heartbeatLive: false, heartbeatReadFailed: true })).toBe('connection');
  });
  it('lets a tracker that answered start even if the heartbeat read failed', () => {
    expect(shiftStartBlock({ ...base, trackerReplied: true, heartbeatReadFailed: true })).toBeNull();
  });
});

describe('shiftStartBlock: missing permissions', () => {
  it('blocks when the tracker says in its live reply that a permission is missing', () => {
    expect(shiftStartBlock({ ...base, missingPermissions: ['screen_recording'] })).toBe('tracker_permission');
  });
  it('blocks when the heartbeat lists a missing permission', () => {
    expect(shiftStartBlock({ ...base, heartbeat: hb({ missingPermissions: ['screen_recording'] }) })).toBe('tracker_permission');
  });
  it('blocks an older tracker that only reports the macOS refusal as its capture error', () => {
    expect(shiftStartBlock({ ...base, heartbeat: hb({ lastCaptureError: 'Capture/upload failed: Screen capture blocked - macOS Screen Recording permission not granted.' }) })).toBe('tracker_permission');
  });
  it('lets a tracker with every permission start', () => {
    expect(shiftStartBlock({ ...base, missingPermissions: [], heartbeat: hb({ missingPermissions: [] }) })).toBeNull();
  });
  it('does not add the block for an untracked employee', () => {
    expect(shiftStartBlock({ ...base, tracked: false, missingPermissions: ['screen_recording'] })).toBeNull();
  });
  it('keeps the older reasons first', () => {
    expect(shiftStartBlock({ ...base, missingPermissions: ['screen_recording'], heartbeat: hb({ agentVersion: '0.0.1' }) })).toBe('tracker_outdated');
  });
});

describe('shiftStartBlock: which missing permissions block', () => {
  it('blocks on Accessibility alone (keyboard activity cannot be read without it)', () => {
    expect(shiftStartBlock({ ...base, missingPermissions: ['accessibility'], heartbeat: hb({ missingPermissions: ['accessibility'] }) })).toBe('tracker_permission');
  });
  it('blocks on Screen Recording even when Accessibility is also reported', () => {
    expect(shiftStartBlock({ ...base, missingPermissions: ['accessibility', 'screen_recording'] })).toBe('tracker_permission');
  });
  it('blocks on any permission id it does not know, so a future one needs no web change', () => {
    expect(shiftStartBlock({ ...base, missingPermissions: ['input_monitoring'] })).toBe('tracker_permission');
  });
});

describe('shiftStartBlock: the newest permission reading wins', () => {
  it('an empty list from the tracker means granted, even with an old capture error still in the heartbeat', () => {
    const old = hb({ missingPermissions: [], lastCaptureError: 'Screen capture blocked - macOS Screen Recording permission not granted.' });
    expect(shiftStartBlock({ ...base, heartbeat: old })).toBeNull();
    expect(shiftStartBlock({ ...base, missingPermissions: [], heartbeat: old })).toBeNull();
  });
});

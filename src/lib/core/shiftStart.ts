// Plain TypeScript. Whether a remote employee may start a shift by hand right now, and if not, why. The order of the checks
// matters and is the product rule: a phone or tablet never starts a shift; an employee whose screen tracking is on needs the
// desktop tracker running (it answered, or its heartbeat is live), on a current build, with its current setup code, and with every
// permission it needs (a Mac that has not allowed Screen Recording cannot take screenshots, so no shift may start on it).
import { needsTrackerUpdate } from '../trackerSetup';
import type { TrackerHeartbeat } from '../hr/types';
import { blockingMissingPermissions, hasMissingTrackerPermission, hasStaleTrackerToken } from './timesheets';

export type StartBlock = 'mobile' | 'connection' | 'tracker_missing' | 'tracker_outdated' | 'tracker_reconnect' | 'tracker_permission';

export function shiftStartBlock(input: {
  /** A phone or tablet (see isMobileDevice). */
  mobile: boolean;
  /** HR/Admin have screen tracking on for this employee. */
  tracked: boolean;
  /** The tracker answered the live check. */
  trackerReplied: boolean;
  /** Permissions the tracker named as missing in its live reply (newer than the heartbeat). */
  missingPermissions?: string[];
  /** The latest heartbeat the tracker sent, if any. */
  heartbeat: TrackerHeartbeat | null;
  /** That heartbeat is recent enough to count as running. */
  heartbeatLive: boolean;
  /** The heartbeat could not be READ (connection or server trouble). That is "could not check", not "tracker not running". */
  heartbeatReadFailed?: boolean;
}): StartBlock | null {
  if (input.mobile) return 'mobile';
  if (!input.tracked) return null;
  if (!input.trackerReplied && input.heartbeatReadFailed) return 'connection';
  if (!input.trackerReplied && !input.heartbeatLive) return 'tracker_missing';
  if (needsTrackerUpdate(input.heartbeat?.agentVersion, input.heartbeat?.deviceLabel)) return 'tracker_outdated';
  if (hasStaleTrackerToken(input.heartbeat)) return 'tracker_reconnect';
  // The newest reading (checkTracker picks it) is authoritative when there is one; otherwise judge the heartbeat alone.
  const blocked = input.missingPermissions ? blockingMissingPermissions(input.missingPermissions).length > 0 : hasMissingTrackerPermission(input.heartbeat);
  if (blocked) return 'tracker_permission';
  return null;
}

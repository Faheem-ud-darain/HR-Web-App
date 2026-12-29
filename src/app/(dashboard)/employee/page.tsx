'use client';

import { ignoreNoReply } from '@/lib/issueReports/capture';

import { NoticeModal } from '@/components/ui/NoticeModal';
import { TaskDetailModal } from './_components/TaskDetailModal';
import { ShortShiftModal } from './_components/ShortShiftModal';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useProfiles, useMyProfile, useTimesheets, useAnnouncements, useWarehouses, useLeaves, useMyTasks, useTrackingSettings, hrActions, LeaveApplication, Profile, Task, Warehouse, Announcement, TimesheetEntry, TrackerHeartbeat, isAnnouncementForProfile, TRACKER_HEARTBEAT_GRACE_MS, usePayrollSelf } from '@/lib/hrData';
import { Modal } from '@/components/ui/Modal';
import { WarningIcon as AlertTriangle, WifiSlashIcon as WifiOff, DeviceMobileIcon as Smartphone } from '@/components/ui/icons';
import { TRACKER_MIN_VERSION } from '@/lib/trackerSetup';
import { useGeofenceShift } from '@/lib/useGeofenceShift';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useRouter } from 'next/navigation';
import { TimesheetReviewModal } from "@/app/(dashboard)/employee/_components/TimesheetReviewModal";
import { DashboardGreeting } from './_components/DashboardGreeting';
import { useEmployeeStatCards } from './_components/EmployeeStats';
import { DashboardGrid } from '@/components/dashboard/DashboardGrid';
import type { CardSize } from '@/lib/core/dashboardLayout';
import { TasksCard } from './_components/TasksCard';
import { RecentLeavesCard } from './_components/RecentLeavesCard';
import { AnnouncementsCard } from './_components/AnnouncementsCard';
import { TeamCard } from './_components/TeamCard';
import { TeamMonitorCard } from './_components/TeamMonitorCard';
import { ReferralCard } from './_components/ReferralCard';
import { ShiftControlCard } from "@/app/(dashboard)/employee/_components/ShiftControlCard";
import type { StartBlock } from '@/lib/core/shiftStart';
import { blockingMissingPermissions, TRACKER_PERMISSION_LABELS } from '@/lib/core/timesheets';
import { useNow } from '@/lib/useNow';
import { useSessionEmail } from '@/lib/useSession';
import { isTrackingOn } from '@/lib/core/trackingSettings';

// Stable empties, so memos and effects that depend on them don't re-run every render.
const NO_ANNOUNCEMENTS: Announcement[] = [];
const NO_WAREHOUSES: Warehouse[] = [];
const NO_PROFILES: Profile[] = [];

export default function EmployeeDashboard() {
  const now = useNow(); // wall clock for due-date checks (see lib/useNow.ts)
  const { data: allProfiles } = useProfiles();
  // Own profile (small, fast) — lets this page and its own data requests start without waiting for the full roster.
  const { data: myProfile } = useMyProfile();
  // Own leaves only (all of them — the PTO balance needs the full history).
  const sessionEmail = useSessionEmail() || undefined;
  const myLeaveName = allProfiles?.find(p => p.email && p.email.toLowerCase() === (sessionEmail || '').toLowerCase())?.fullName ?? myProfile?.fullName;
  const { data: allLeaves } = useLeaves({ employeeName: myLeaveName ?? null });
  // Own net-payable figure only, via the authenticated self-only
  // /api/payroll/me route (see usePayrollSelf's comment in hrData.ts) — not
  // the public useProfiles()/usePayroll() combo, which would leak every
  // employee's base salary to this employee's browser just to show their
  // own number.
  const { data: payrollSelf } = usePayrollSelf();
  // Scoped to just this employee's own tasks server-side (see useMyTasks'
  // comment in hrData.ts) instead of fetching every task assigned to
  // everyone in the company and filtering to "mine" client-side.
  const { data: allTasks, refetch: refetchTasks } = useMyTasks(sessionEmail ?? null);
  const { data: allAnnouncements } = useAnnouncements();
  const { data: allWarehouses } = useWarehouses();
  // Own shifts only (server-side) — not the whole company's 60-day history.
  const { data: allTimesheets, refetch: refetchTimesheets, isError: timesheetsFailed } = useTimesheets({ email: sessionEmail, enabled: !!sessionEmail });
  // Live tracking-enabled source of truth, same hr_tracking_settings
  // collection Sidebar.tsx checks — hr_profiles.trackingEnabled can lag
  // behind this if tracking was toggled from the Tracking Monitor page, so
  // the Team Lead widget below checks both instead of trusting the profile
  // flag alone.
  const { data: trackingSettingsList = [] } = useTrackingSettings();
  const isTrackingLiveFor = (emp: Profile) =>
    isTrackingOn(emp.trackingEnabled, trackingSettingsList.find(s => s.employeeEmail?.toLowerCase() === emp.email?.toLowerCase()));

  const router = useRouter();
  // Everything below is derived from the queries above — not copied into state by an effect.
  const userProfile: Profile | null = useMemo(
    () => allProfiles?.find(e => e.email && sessionEmail && e.email.toLowerCase() === sessionEmail.toLowerCase()) || myProfile || null,
    [allProfiles, myProfile, sessionEmail],
  );
  const leaves: LeaveApplication[] = useMemo(
    () => (userProfile && allLeaves ? allLeaves.filter(l => l.employeeName === userProfile.fullName) : []),
    [allLeaves, userProfile],
  );
  // allTasks is already server-scoped to this employee via useMyTasks above — this filter is a
  // harmless no-op kept as a defensive safety net rather than assuming the server-side email
  // match is always exact.
  const myTasks: Task[] = useMemo(
    () => (userProfile && allTasks ? allTasks.filter(t => t.assignedEmail === userProfile.email) : []),
    [allTasks, userProfile],
  );
  const [searchQuery, setSearchQuery] = useState('');
  const announcements: Announcement[] = allAnnouncements ?? NO_ANNOUNCEMENTS;
  const warehouses: Warehouse[] = allWarehouses ?? NO_WAREHOUSES;
  const allEmployees: Profile[] = allProfiles ?? NO_PROFILES;
  // Snapshotted once per visit (not re-fetched after markAnnouncementsSeen
  // writes) so an announcement that was unread when this page loaded stays
  // visibly highlighted for the rest of this visit, instead of the
  // highlight vanishing the instant markAnnouncementsSeen's write lands —
  // same "seen on arrival, not seen on render" reasoning as the sidebar's
  // unseen ticket/chat dots.
  const [announcementReadMap, setAnnouncementReadMap] = useState<Record<string, string[]>>({});
  const announcementSeenRef = useRef(false);
  
  // Geofencing states
  const [shiftActive, setShiftActive] = useState(false);
  // Tracker-connection gate for manually-started shifts (Pakistan/remote
  // employees). If HR/Admin has screen tracking enabled for this employee,
  // they must have the desktop tracker app actually running/connected
  // before they're allowed to hit "Start Shift" — otherwise a shift could
  // run un-monitored simply because the employee never opened the tracker.
  // USA employees on automatic GPS-geofence clock-in are unaffected.
  const [trackerHeartbeat, setTrackerHeartbeat] = useState<TrackerHeartbeat | null>(null);
  // Why a manual Start Shift was refused (shiftStartBlock in core/shiftStart.ts), shown as a prompt: not on a phone or tablet,
  // tracker not running, tracker out of date, or tracker needs its new setup code.
  const [startBlock, setStartBlock] = useState<StartBlock | null>(null);
  // Fixed 2026-08-18 — a heartbeat-is-live check alone isn't enough to let
  // Start Shift through: an outdated tracker build can still answer pings
  // and heartbeats perfectly (that's exactly the alex@delcargo.us case —
  // v10, live heartbeat, zero screenshots for 6 days). Previously an
  // employee could leave that build's own "update required" popup sitting
  // open and just click Start Shift from here instead, and the dashboard
  // would happily start tracked time against a tracker that isn't actually
  // capturing anything current. See showTrackerUpdateRequiredModal below.
  // Added 2026-08-19, explicit request: block Start Shift when the connected
  // agent is answering pings/heartbeats but authenticating with a stale
  // agentToken — i.e. HR/Admin regenerated this employee's setup code, but
  // their desktop tracker app still has the OLD code pasted in. The agent
  // itself detects this (get_tracking_settings() finds no row matching its
  // token) and reports it in the heartbeat via lastCaptureError containing
  // "Setup token not recognized" (see hasStaleTrackerToken() in hrData.ts).
  // Previously this looked identical to "connected and up to date" from the
  // Start Shift button's point of view — pong/heartbeat both succeed, and
  // agentVersion can be current — so a shift could start while the desktop
  // tracker was silently incapable of ever recording a screenshot. This is
  // the exact zara@delcargo.us / alex@delcargo.us incident from
  // PROJECT_HISTORY.md.
  // Grace-period tracking for heartbeat-based auto-clock-out. Only clock out
  // if heartbeat has been dead > TRACKER_HEARTBEAT_GRACE_MS AND no quit intent
  // signal exists. Timestamp (ms) of when the heartbeat first went dead, or
  // null while the heartbeat is live.
  const [heartbeatFirstDeadAt, setHeartbeatFirstDeadAt] = useState<number | null>(null);
  // True while the ping/pong pre-flight handshake for Start Shift is running.
  const [pingingTracker, setPingingTracker] = useState(false);
  const [shortShift, setShortShift] = useState<{ workedMinutes: number; remainingMinutes: number; requiredMinutes: number } | null>(null);

  // Popped up the moment the desktop tracker app tells the server it just
  // auto-ended this employee's shift because it was closed mid-shift (see
  // notify_shift_auto_stopped in agent_gui.py / getShiftStopSignal in
  // hrData.ts) — as opposed to the shift_auto_stopped_<email> localStorage
  // flag, which only surfaces this at the *next login*. This one shows
  // immediately if the dashboard happens to already be open in a browser.
  const [shiftStopModal, setShiftStopModal] = useState(false);
  // Which signal reason triggered the modal above — 'tracker_closed' (the
  // original case) or 'inactivity_absence' (37+ continuous idle minutes —
  // see ShiftStopSignal in hrData.ts). Drives which copy the modal shows.
  const [shiftStopReason, setShiftStopReason] = useState<'tracker_closed' | 'inactivity_absence'>('tracker_closed');

  const profileRef = useRef<Profile | null>(null);
  const shiftActiveRef = useRef(false);
  // Current open shift's id + clockIn timestamp, kept current for the
  // pagehide beacon below (manual/non-USA shifts only) — a pagehide handler
  // can't afford to await a fresh getOpenShift() lookup as the tab is
  // actually closing, so this is refreshed synchronously wherever a manual
  // shift is started or discovered already-open.
  const openShiftRef = useRef<{ id: string; clockIn: string } | null>(null);
  // Guards the one-time "was this shift abandoned by a closed tab?" check
  // below so it only runs once per profile per page load, not on every
  // re-render triggered by a data refetch.
  const staleShiftCheckedForEmailRef = useRef<string | null>(null);

  // Detailed Task Modal state
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);

  // Team Lead review tracker states
  const [selectedReviewEmp, setSelectedReviewEmp] = useState<Profile | null>(null);
  const [reviewEntries, setReviewEntries] = useState<TimesheetEntry[]>([]);

  const handleOpenReviewModal = (emp: Profile) => {
    setSelectedReviewEmp(emp);
    // Real, Supabase-synced shift history — visible regardless of which
    // device/region the employee actually clocked in from.
    const entries = (allTimesheets || [])
      .filter(t => t.employeeEmail.toLowerCase() === emp.email.toLowerCase())
      .sort((a, b) => (b.clockIn || '').localeCompare(a.clockIn || ''));
    setReviewEntries(entries);
  };

  // BUGFIX 2026-09-08: this dashboard was rendering every right-rail widget
  // (Announcements, My Team) in its final "empty" shape (a single italic
  // "No X found" line) the instant the page mounted, then popping the real
  // content in — sometimes a stack of several cards worth of height — the
  // moment this data actually arrived a beat later. Cloudflare Web
  // Analytics flagged this page with the worst Cumulative Layout Shift
  // score in the app (maximum possible shift value) for exactly this
  // reason. isInitialLoading mirrors the guard below so those widgets can
  // render a fixed-height skeleton instead of the empty state while
  // waiting, so the real content arriving doesn't shove anything else on
  // the page around.
  const isInitialLoading = !allProfiles || !allLeaves || !allTasks || !allAnnouncements || !allWarehouses || !allTimesheets;

  // Reconciles the shift state machine (shiftActive / geofenceStatus / the open-shift ref) with the
  // server's record of this person's shifts. The setState calls here are the point of the effect:
  // they mirror server state into a state machine that button clicks and geofence events also drive.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!allTimesheets) return;

    const profile = userProfile;
    if (profile) {
      const openShift = allTimesheets.find(t => t.employeeEmail.toLowerCase() === (profile.email).toLowerCase() && !t.clockOut);
      setShiftActive(!!openShift);
      if (openShift) {
        openShiftRef.current = { id: openShift.id, clockIn: openShift.clockIn };
        // First time this profile's dashboard load finds an already-open
        // manual shift, check whether it was actually abandoned (tab
        // closed, crashed, force-quit) rather than genuinely still running
        // — see closeStaleManualShiftIfAbandoned in hrData.ts.
        if (profile.region !== 'USA' && staleShiftCheckedForEmailRef.current !== profile.email) {
          staleShiftCheckedForEmailRef.current = profile.email;
          hrActions.closeStaleManualShiftIfAbandoned(profile).then(closed => {
            if (closed) {
              shiftActiveRef.current = false;
              setShiftActive(false);
              openShiftRef.current = null;
              refetchTimesheets();
              setShiftStopModal(true);
            }
          }).catch(() => { /* best-effort */ });
        }
      } else {
        openShiftRef.current = null;
      }
    }
  }, [userProfile, allTimesheets, refetchTimesheets]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // The header search box (TopNav) broadcasts what's typed as a window event.
  useEffect(() => {
    const handleSearch = (e: Event) => {
      setSearchQuery((e as CustomEvent).detail || '');
    };
    window.addEventListener('globalSearch', handleSearch);
    return () => window.removeEventListener('globalSearch', handleSearch);
  }, []);

  // Keep refs in sync so the long-lived geolocation callback always reads
  // fresh data without needing to be re-registered on every render.
  useEffect(() => { profileRef.current = userProfile; }, [userProfile]);
  useEffect(() => { shiftActiveRef.current = shiftActive; }, [shiftActive]);
  // The long-lived timers below depend only on who is signed in (their email/region), so they
  // aren't torn down and restarted whenever the profile object is re-created. They read the
  // newest profile / tracking check through these refs instead.
  const userEmail = userProfile?.email;
  const isTrackingLiveForRef = useRef(isTrackingLiveFor);
  useEffect(() => { isTrackingLiveForRef.current = isTrackingLiveFor; });

  // Poll the desktop tracker app's connection heartbeat. Uses a 15-minute
  // grace period before auto-clocking out — a dead heartbeat alone is NOT
  // enough to end a shift, because PocketBase timeouts (slow server, large
  // screenshot uploads) can make the heartbeat go stale without the tracker
  // actually closing. Only clock out when EITHER:
  //   (a) A deliberate quit intent signal (Signal 2) is present, OR
  //   (b) The heartbeat has been continuously dead for > 15 minutes (crash)
  useEffect(() => {
    if (!userEmail) return;
    let cancelled = false;
    let lastCheckAt = 0;
    const check = async () => {
      // A failed read is "could not check", never "the tracker is dead": nothing changes, and the next poll tries again.
      let hb: TrackerHeartbeat | null;
      try { hb = await hrActions.getTrackerHeartbeatStrict(userEmail); } catch { return; }
      if (cancelled) return;
      setTrackerHeartbeat(hb);
      // This tab was frozen or offline for a while (a laptop that slept): the "dead since" clock must not run across that gap, or the first
      // poll after waking would find the grace period already expired and end the shift at once.
      const gapMs = lastCheckAt ? Date.now() - lastCheckAt : 0;
      lastCheckAt = Date.now();
      if (gapMs > 2 * 60 * 1000) setHeartbeatFirstDeadAt(null);

      const profile = profileRef.current;
      const trackingEnabled = !!profile && isTrackingLiveForRef.current(profile);
      const heartbeatDead = trackingEnabled && !hrActions.isHeartbeatLive(hb);

      if (!heartbeatDead) {
        // Heartbeat is live — reset the dead-since timer
        setHeartbeatFirstDeadAt(null);
        return;
      }

      // Heartbeat is dead — record the first time we saw it dead
      setHeartbeatFirstDeadAt(prev => prev ?? Date.now());

      if (!shiftActiveRef.current) return; // shift already ended

      // Check Signal 2: deliberate quit intent
      const quitIntent = await hrActions.getTrackerQuitIntent(userEmail);
      const quitIntentRecent = !!quitIntent?.timestamp &&
        (Date.now() - new Date(quitIntent.timestamp).getTime()) < TRACKER_HEARTBEAT_GRACE_MS;

      // Check grace period: has heartbeat been dead for > 15 min?
      const gracePeriodExpired = heartbeatFirstDeadAt !== null &&
        (Date.now() - heartbeatFirstDeadAt) > TRACKER_HEARTBEAT_GRACE_MS;

      if (!quitIntentRecent && !gracePeriodExpired) {
        // Server blip — do NOT clock out. Wait out the grace period.
        return;
      }

      // Deliberate quit confirmed OR grace period expired — clock out, at the moment the tracker was last seen (or the quit), not at "now":
      // closing at "now" paid the whole quiet stretch.
      const endedAt = quitIntentRecent ? quitIntent!.timestamp : hb?.lastSeenAt;
      try {
        await hrActions.clockOut(userEmail, endedAt);
      } catch { return; } // not confirmed: nothing changes on screen, and the next poll tries again
      setShiftActive(false);
      openShiftRef.current = null;
      await refetchTimesheets();
      // Clean up quit intent so it doesn't re-trigger on the next poll
      try { await hrActions.clearTrackerQuitIntent(userEmail); } catch { /* best-effort */ }
      setShiftStopReason('tracker_closed');
      setShiftStopModal(true);
      setHeartbeatFirstDeadAt(null);
    };
    check();
    const interval = setInterval(check, 30000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [userEmail, heartbeatFirstDeadAt, refetchTimesheets]);

  // Poll for a "tracker was just closed mid-shift" signal from the desktop
  // agent. Polls faster than the heartbeat check above (10s) since the
  // whole point is to feel immediate — the employee closed the app, so
  // they're looking right at their screen when it happens.
  useEffect(() => {
    if (!userEmail) return;
    let cancelled = false;
    const ackKey = `shift_stop_ack_${userEmail.toLowerCase()}`;
    const check = async () => {
      const signal = await hrActions.getShiftStopSignal(userEmail);
      if (cancelled || !signal?.timestamp) return;
      if (window.localStorage.getItem(ackKey) === signal.timestamp) return; // already shown
      window.localStorage.setItem(ackKey, signal.timestamp);
      // Only pop up if this tab still thought the shift was active — avoids
      // surfacing a stale signal for a shift that was already ended some
      // other way long before this tab loaded.
      if (shiftActiveRef.current) {
        setShiftActive(false);
        await refetchTimesheets();
        setShiftStopReason(signal.reason === 'inactivity_absence' ? 'inactivity_absence' : 'tracker_closed');
        setShiftStopModal(true);
      }
    };
    check();
    const interval = setInterval(check, 10000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [userEmail, refetchTimesheets]);

  // Keeps the manual-shift tab heartbeat warm (see ShiftTabHeartbeat in
  // hrData.ts) for as long as this tab has a manual shift active and open —
  // starts the instant shiftActive flips true (whether from clicking Start
  // Shift just now, or from discovering an already-open shift on load that
  // passed the stale-shift check below) and stops the moment it flips
  // false. USA employees are governed by GPS geofencing instead (useGeofenceShift keeps their
  // heartbeat, from the one phone that owns attendance).
  //
  // Also re-touches immediately on `visibilitychange` -> visible, not just
  // every 20s: while backgrounded, mobile OSes commonly throttle/suspend JS
  // timers, so the plain interval alone could leave the heartbeat looking
  // stale for a bit right after resuming even though the employee is back.
  // Belt-and-suspenders with the loosened SHIFT_TAB_HEARTBEAT_STALE_MS
  // above — see the comment there for the bug this pair of changes fixes.
  useEffect(() => {
    if (!userProfile?.email || userProfile.region === 'USA' || !shiftActive) return;
    const touch = () => { hrActions.touchShiftTabHeartbeat(userProfile.email); };
    touch();
    const interval = setInterval(touch, 20000);
    const handleVisible = () => { if (document.visibilityState === 'visible') touch(); };
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, [userProfile?.email, userProfile?.region, shiftActive]);

  // Screen Wake Lock API — Keeps the tab alive and prevents system/browser
  // sleep mode while a shift is active, YouTube-style. Re-acquires automatically
  // when switching back to the tab.
  useEffect(() => {
    if (!shiftActive || typeof window === 'undefined' || !('wakeLock' in navigator)) return;
    let wakeLockSentinel: WakeLockSentinel | null = null;

    const requestWakeLock = async () => {
      try {
        if (document.visibilityState === 'visible' && !wakeLockSentinel) {
          wakeLockSentinel = await navigator.wakeLock.request('screen');
        }
      } catch (err) {
        // Wake lock can fail if low battery or disallowed by OS policy — fail gracefully
        console.warn('[ScreenWakeLock] Could not acquire wake lock:', err);
      }
    };

    requestWakeLock();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLockSentinel) {
        wakeLockSentinel.release().catch(() => {});
        wakeLockSentinel = null;
      }
    };
  }, [shiftActive]);
  // affected employees turned out to be on the website, not the mobile
  // app, which doesn't even have Start/Stop Shift): Chrome/Edge's
  // background-tab memory-saving feature ("Memory Saver" / tab discarding)
  // silently unloads an inactive-but-not-closed tab to free RAM, and
  // reloading it when the employee switches back fires the exact same
  // `pagehide` event as a genuine close — which is what showed up as
  // employees' shifts randomly ending after an "auto page refresh" they
  // never asked for. There's no reliable way to tell a real close apart
  // from a discarded/reloaded tab using this event, so rather than keep
  // guessing, this fast path is turned off entirely — ending an abandoned
  // manual shift is now handled ONLY by the slower-but-safer
  // closeStaleManualShiftIfAbandoned stale-heartbeat check (runs at next
  // dashboard load, see the effect above and hrData.ts), which doesn't
  // fire on ordinary backgrounding/tab-discarding on any platform. Net
  // effect: a genuinely abandoned tab now takes up to
  // SHIFT_TAB_HEARTBEAT_STALE_MS (currently 15 minutes) to be caught
  // instead of being instant — a deliberate trade against the disruption
  // of false-positive shift-ends. beaconClockOut itself (hrData.ts) is
  // left in place, just unused, in case a safer trigger for it is found
  // later.
  //
  // useEffect(() => {
  //   if (!userProfile?.email || userProfile.region === 'USA') return;
  //   const handlePageHide = () => {
  //     if (!shiftActiveRef.current || !openShiftRef.current) return;
  //     hrActions.beaconClockOut(openShiftRef.current.id, openShiftRef.current.clockIn);
  //   };
  //   window.addEventListener('pagehide', handlePageHide);
  //   return () => window.removeEventListener('pagehide', handlePageHide);
  // }, [userProfile?.email, userProfile?.region]);

  // USA employees: the phone's location starts and ends the shift (rules in core/geofence.ts, wiring in useGeofenceShift).
  const geo = useGeofenceShift({ profile: userProfile, warehouses, shiftActiveRef, setShiftActive, refetchTimesheets });

  const [isUpdatingTaskStatus, setIsUpdatingTaskStatus] = useState(false);
  const handleUpdateTaskStatus = async (taskId: string, nextStatus: Task['status']) => {
    if (isUpdatingTaskStatus) return;
    setIsUpdatingTaskStatus(true);
    try {
      await hrActions.updateTaskStatus(taskId, nextStatus);
      await refetchTasks();
      setSelectedTask(null);
    } finally {
      setIsUpdatingTaskStatus(false);
    }
  };

  // Overdue or due-within-3-days, not-done tasks — surfaced as a single
  // at-a-glance count in the stats row (replaces the old "Shift Status"
  // tile, which just duplicated the new Shift Control card above).
  const tasksNeedingAttention = myTasks.filter(t => {
    if (t.status === 'done') return false;
    if (now === 0) return false; // clock not known yet (server render / hydration)
    const daysUntil = (new Date(t.dueDate).getTime() - now) / (1000 * 3600 * 24);
    return daysUntil <= 3;
  }).length;

  // Filter announcements for current employee — shared with
  // AnnouncementPopup.tsx's blocking popup via isAnnouncementForProfile, so
  // the two can never silently disagree about who an announcement is for.
  const myAnnouncements = announcements.filter(ann => isAnnouncementForProfile(ann, userProfile));

  // Unread-announcement highlighting: keep what had been viewed before this visit (announcementSeenRef guards against
  // replacing it later), so an announcement that was unread when the page loaded stays visibly highlighted for the whole
  // visit — see the state comment above. markAnnouncementsSeen hands that over before it writes, and writes nothing when
  // all are recorded, so it is safe to call every time this list changes and to repeat after a dropped connection.
  useEffect(() => {
    const email = userProfile?.email;
    if (!email || myAnnouncements.length === 0) return;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const onArrival = (before: Record<string, string[]>) => {
      if (announcementSeenRef.current) return;
      announcementSeenRef.current = true;
      setAnnouncementReadMap(before);
    };
    const mark = () => void hrActions.markAnnouncementsSeen(myAnnouncements, email, onArrival).catch(err => {
      ignoreNoReply(err);
      if (!left) retry = setTimeout(mark, 30_000);
    });
    mark();
    return () => { left = true; clearTimeout(retry); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myAnnouncements.length, userProfile?.email]);

  const statCards = useEmployeeStatCards({ profile: userProfile, leaves: allLeaves, tasksNeedingAttention, payroll: payrollSelf });

  return (
    <div className="space-y-4 md:space-y-6">
      <DashboardGreeting profile={userProfile} now={now} />

      {/* Shift control: starting and ending a shift is the most frequent, highest-stakes action here, so it gets one
          unmissable full-width place above everything else. */}
      <ShiftControlCard shiftActive={shiftActive} userProfile={userProfile} geoPermission={geo.permission} liveDistance={geo.liveDistance} gpsNote={geo.gpsNote} isTrackingLiveFor={isTrackingLiveFor} setPingingTracker={setPingingTracker} setTrackerHeartbeat={setTrackerHeartbeat} onStartBlocked={setStartBlock} onShortShift={setShortShift} setShiftActive={setShiftActive} openShiftRef={openShiftRef} refetchTimesheets={refetchTimesheets} pingingTracker={pingingTracker} allTimesheets={allTimesheets} geoErrorMsg={geo.error} onEnableLocation={geo.accept} onUseThisDevice={geo.useThisDevice} trackerHeartbeat={trackerHeartbeat} shiftKnown={allTimesheets !== undefined} shiftLoadFailed={timesheetsFailed && allTimesheets === undefined} onRetryShift={() => { void refetchTimesheets(); }} />


      <DashboardGrid cards={[
        ...statCards,
        { id: 'announcements', title: 'Company Announcements', sizes: ['l', 'xl'], size: 'l', content: <AnnouncementsCard announcements={myAnnouncements} email={userProfile?.email} readMap={announcementReadMap} loading={isInitialLoading} /> },
        { id: 'tasks', title: 'My Tasks', sizes: ['l', 'xl'], size: 'l', content: <TasksCard tasks={myTasks} now={now} onOpen={setSelectedTask} /> },
        { id: 'recent-leaves', title: 'Recent Leave Requests', sizes: ['l', 'xl'], size: 'l', content: <RecentLeavesCard leaves={leaves} query={searchQuery} /> },
        { id: 'team', title: 'My Team', sizes: ['l', 'xl'], size: 'l', content: <TeamCard me={userProfile} everyone={allEmployees} loading={isInitialLoading} /> },
        ...(userProfile?.isTeamLead ? [{ id: 'team-monitor', title: 'Team Tracker Monitor', sizes: ['l', 'xl'] as CardSize[], size: 'l' as const, content: <TeamMonitorCard lead={userProfile} everyone={allEmployees} isTrackingLiveFor={isTrackingLiveFor} onReview={handleOpenReviewModal} /> }] : []),
        { id: 'referral', title: 'Referral', sizes: ['m', 'l'], size: 'l', content: <ReferralCard /> },
      ]} />

      {/* Start Shift prompts. Each blocks the shift for a different reason; see isMobileDevice and TRACKER_MIN_VERSION in
          trackerSetup.ts. */}
      {startBlock === 'mobile' && (
        <NoticeModal title="Desktop Required for This Shift" tone="rose" icon={Smartphone} onClose={() => setStartBlock(null)}>
          Manual Start Shift isn&apos;t available on a phone or tablet. Please start your shift from a desktop or laptop browser instead.
        </NoticeModal>
      )}

      {/* The tracker could not be checked because the connection to the server failed: not the same as a missing tracker. */}
      {startBlock === 'connection' && (
        <NoticeModal title="Can't Reach the Server" tone="amber" icon={WifiOff} onClose={() => setStartBlock(null)}>
          We couldn&apos;t check your tracker because the connection to the server failed. Your tracker may be running fine. Check your internet connection and press Start Shift again.
        </NoticeModal>
      )}

      {/* Screen tracking is on for this employee but the desktop agent is not connected. */}
      {startBlock === 'tracker_missing' && (
        <NoticeModal title="Tracker App Required" tone="amber" icon={WifiOff} action={{ label: 'Go to Tracker Setup', onClick: () => router.push('/employee/tracker') }} onClose={() => setStartBlock(null)}>
          Your account has screen tracking enabled by HR/Admin, so your shift can only be started once the DelCargo Tracker desktop app is installed and running. Open the app (check your system tray / menu bar if it&apos;s already installed) and try starting your shift again.
        </NoticeModal>
      )}

      {/* Connected, but running a build older than TRACKER_MIN_VERSION ("connected but too old to trust"). */}
      {startBlock === 'tracker_outdated' && (
        <NoticeModal title="Tracker Update Required" tone="amber" icon={AlertTriangle} action={{ label: 'Go to Tracker Setup', onClick: () => router.push('/employee/tracker') }} onClose={() => setStartBlock(null)}>
          Your DelCargo Tracker app{trackerHeartbeat?.agentVersion ? ` (v${trackerHeartbeat.agentVersion})` : ''} is running but out of date — v{TRACKER_MIN_VERSION} or newer is required before you can start a tracked shift. Please update the app (it should prompt you automatically), then try starting your shift again.
        </NoticeModal>
      )}

      {/* The agent is running and current but presents an old agentToken that no longer matches hr_tracking_settings
          (the setup code was regenerated since this device was configured), so tracking cannot work until the new code is pasted in. */}
      {startBlock === 'tracker_reconnect' && (
        <NoticeModal title="Reconnect Tracker Required" tone="orange" icon={AlertTriangle} action={{ label: 'Go to Tracker Setup', onClick: () => router.push('/employee/tracker') }} onClose={() => setStartBlock(null)}>
          Your setup code was regenerated by HR/Admin, so your desktop tracker app is still using the old code and can no longer connect. Your shift can&apos;t start until you open your Tracker Setup page, copy the new setup code, and paste it into the DelCargo Tracker app on your computer.
        </NoticeModal>
      )}

      {/* The tracker runs but macOS has not allowed it to record the screen, so it cannot take screenshots: no shift may start. */}
      {startBlock === 'tracker_permission' && (
        <NoticeModal title="Mac Permission Needed" tone="rose" icon={AlertTriangle} action={{ label: 'Go to Tracker Setup', onClick: () => router.push('/employee/tracker') }} onClose={() => setStartBlock(null)}>
          Your DelCargo Tracker is running, but your Mac has not given it {(() => { const names = blockingMissingPermissions(trackerHeartbeat?.missingPermissions).map(p => TRACKER_PERMISSION_LABELS[p] || p); return names.length ? `the ${names.join(' and ')} permission` : 'the Screen Recording permission'; })()}, so it can&apos;t take screenshots and your shift can&apos;t start. On your Mac open System Settings &gt; Privacy &amp; Security, open that permission, and make sure DelCargo Tracker is switched on. If it already looks on, remove it with the minus (-) button and add it again with the plus (+) button. Then quit DelCargo Tracker completely, open it again, and press Start Shift.
        </NoticeModal>
      )}

      {/* The tracker was closed mid-shift, or inactivity ended the shift and marked the employee absent (see the
          shift-stop-signal polling effect above). */}
      {shiftStopModal && (
        <NoticeModal
          title={shiftStopReason === 'inactivity_absence' ? 'Marked Absent — Shift Ended' : 'Tracker Closed — Shift Ended'}
          tone={shiftStopReason === 'inactivity_absence' ? 'rose' : 'amber'}
          icon={AlertTriangle}
          action={{ label: shiftStopReason === 'inactivity_absence' ? 'View Absent Details' : 'Go to Tracker Setup', onClick: () => router.push(shiftStopReason === 'inactivity_absence' ? '/employee/absences' : '/employee/tracker') }}
          onClose={() => setShiftStopModal(false)}
        >
          {shiftStopReason === 'inactivity_absence'
            ? 'Your shift has been ended automatically because you were inactive for more than 35 continuous minutes. You have been marked absent for today and a deduction has been applied to your pay — see Absent Details for the exact amount. If you believe this is a mistake, contact HR.'
            : "The DelCargo Tracker app on your computer was closed while your shift was active, so your shift has been automatically ended. If this wasn't intentional, reopen the tracker app and start a new shift to resume being tracked."}
        </NoticeModal>
      )}

      {selectedTask && <TaskDetailModal task={selectedTask} busy={isUpdatingTaskStatus} onStatus={next => handleUpdateTaskStatus(selectedTask.id, next)} onClose={() => setSelectedTask(null)} />}

      {/* Employee Activity & Timesheet Review Modal */}
      {selectedReviewEmp && (
        <Modal isOpen onClose={() => setSelectedReviewEmp(null)} title="Workstation Timesheet & Activity Review" className="md:max-w-3xl">
          <TimesheetReviewModal selectedReviewEmp={selectedReviewEmp} userProfile={userProfile} reviewEntries={reviewEntries} setSelectedReviewEmp={setSelectedReviewEmp} />
        </Modal>
      )}
      <ConfirmDialog
        isOpen={geo.consentPending} onClose={geo.decline} onConfirm={geo.accept} variant="warning" confirmLabel="Continue" cancelLabel="Not now"
        title="Turn on automatic check-in?"
        message={'Delcargo Internal uses your phone\'s location to start your shift when you arrive at your assigned warehouse and end it when you leave. This works while the app is closed or your phone is locked, so your phone will ask for "Always" location access. Your location is only compared with your warehouse: it is not stored or shared, and never used for advertising. You can change this any time in your phone settings.'}
      />
      {shortShift && (
        <ShortShiftModal workedMinutes={shortShift.workedMinutes} remainingMinutes={shortShift.remainingMinutes} requiredMinutes={shortShift.requiredMinutes} onClose={() => setShortShift(null)} />
      )}
    </div>
  );
}

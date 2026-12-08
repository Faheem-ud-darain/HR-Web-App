"""Backoff, logging, absence records, reliable inactivity upload, capture sizing,
self-restart helpers."""
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest


class Resp:
    def __init__(self, code=200, body=None, text=""):
        self.status_code, self._body, self.ok, self.text = code, body or {}, code < 400, text

    def json(self):
        return self._body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise Exception(f"HTTP {self.status_code}")


# ── backoff ────────────────────────────────────────────────────────────────
def test_backoff_grows_with_jitter_and_caps(agent):
    b = agent._Backoff(60, cap_seconds=300)
    delays = [b.next_delay() for _ in range(6)]
    assert 30 <= delays[0] <= 60 and 60 <= delays[1] <= 120
    assert all(d <= 300 for d in delays) and delays[-1] >= 150
    b.reset()
    assert b.next_delay() <= 60


# ── logging ────────────────────────────────────────────────────────────────
def test_log_tail_redacts_tokens(agent):
    os.makedirs(agent.LOG_DIR, exist_ok=True)
    with open(agent.LOG_FILE, "w") as f:
        f.write("ok line\nfailed https://x/api?token=SECRET123&a=1 for agt_abcdef123456\n")
    tail = agent.read_log_tail()
    assert "ok line" in tail and "SECRET123" not in tail and "agt_abcdef123456" not in tail


def test_log_tail_missing_file_is_empty(agent):
    assert agent.read_log_tail() == ""


# ── reliable inactivity upload ─────────────────────────────────────────────
CFG = {"url": "http://x", "token": "agt_secret", "device_id": "d", "device_label": "L"}
START = datetime(2026, 10, 14, 10, 0, tzinfo=timezone.utc)
END = START + timedelta(minutes=5)


def test_inactivity_upload_retries_then_succeeds(agent, monkeypatch):
    attempts = []
    def flaky(*a, **k):
        attempts.append(1)
        if len(attempts) < 3:
            raise OSError("down")
    monkeypatch.setattr(agent, "upload_inactivity", flaky)
    monkeypatch.setattr(agent.time, "sleep", lambda s: None)
    assert agent.upload_inactivity_reliably(CFG, "a@b.us", START, END) is True
    assert len(attempts) == 3 and agent._load_pending_inactivity() == []


def test_inactivity_upload_parks_on_disk_and_flushes_later(agent, monkeypatch):
    monkeypatch.setattr(agent, "upload_inactivity", MagicMock(side_effect=OSError("down")))
    monkeypatch.setattr(agent.time, "sleep", lambda s: None)
    assert agent.upload_inactivity_reliably(CFG, "a@b.us", START, END) is False
    parked = agent._load_pending_inactivity()
    assert len(parked) == 1 and "token" not in json.dumps(parked)   # token never written to disk

    sent = []
    monkeypatch.setattr(agent, "upload_inactivity", lambda *a, **k: sent.append((a, k)))
    agent.flush_pending_inactivity(CFG, "a@b.us")
    assert len(sent) == 1 and sent[0][1]["agent_token"] == "agt_secret"
    assert agent._load_pending_inactivity() == []


# ── multi-monitor capture ──────────────────────────────────────────────────
def test_multi_monitor_screenshot_keeps_one_screen_width_each(agent, monkeypatch):
    Image = pytest.importorskip("PIL.Image")
    if isinstance(Image, MagicMock):
        pytest.skip("Pillow not installed")
    monkeypatch.setattr(agent, "_grab_with_mss", lambda: Image.new("RGB", (3840, 1080), (120, 120, 120)))
    monkeypatch.setattr(agent, "_is_black_frame", lambda img, grid=8: False)
    monkeypatch.setattr(agent.platform, "system", lambda: "Windows")
    monkeypatch.setattr(agent, "_last_monitor_count", 2)
    _, w, _ = agent.capture_and_encode()
    assert w == 2560                                   # was squashed to 1280 before
    monkeypatch.setattr(agent, "_last_monitor_count", 1)
    monkeypatch.setattr(agent, "_grab_with_mss", lambda: Image.new("RGB", (1920, 1080), (120, 120, 120)))
    _, w, _ = agent.capture_and_encode()
    assert w == 1280                                   # single monitor unchanged


# ── self-restart helpers ───────────────────────────────────────────────────
def test_relaunch_refused_when_not_packaged(agent, monkeypatch):
    monkeypatch.setattr(agent.sys, "frozen", False, raising=False)
    assert agent.relaunch_self() is False


def test_relaunch_windows_passes_wait_for_pid(agent, monkeypatch):
    monkeypatch.setattr(agent.sys, "frozen", True, raising=False)
    monkeypatch.setattr(agent.platform, "system", lambda: "Windows")
    monkeypatch.setattr(agent.sys, "executable", "C:/App/DelCargo Tracker.exe")
    popen = MagicMock()
    monkeypatch.setattr(agent.subprocess, "Popen", popen)
    assert agent.relaunch_self() is True
    cmd, kw = popen.call_args[0][0], popen.call_args[1]
    assert cmd[:2] == ["C:/App/DelCargo Tracker.exe", "--wait-for-pid"] and cmd[2] == str(os.getpid())
    assert kw["env"]["PYINSTALLER_RESET_ENVIRONMENT"] == "1"


@pytest.mark.skipif(sys.platform == "win32", reason="posix wait path")
def test_wait_for_pid_exit_returns_when_process_dies(agent):
    import subprocess, threading, time
    p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(0.7)"])
    threading.Thread(target=p.wait, daemon=True).start()  # reap it, as init does for a real previous instance
    started = time.monotonic()
    agent._wait_for_pid_exit(p.pid, timeout_seconds=10)
    assert 0.3 < time.monotonic() - started < 5


# ── the 37-minute stretch: the tracker logs it and ends the shift; the absence is made from the log by the web app, never here ──
def test_the_tracker_only_ends_the_shift_it_creates_no_absence_and_no_notice(agent, monkeypatch):
    calls = []
    monkeypatch.setattr(agent, "auto_clock_out", lambda *a: calls.append("clock_out") or True)
    monkeypatch.setattr(agent, "notify_shift_auto_stopped", lambda *a, **k: calls.append(("stop_signal", k.get("reason"))))
    agent.end_shift_for_inactivity("http://x", "emily@delcargo.us")
    assert calls == ["clock_out", ("stop_signal", "inactivity_absence")]
    source = open(agent.__file__, encoding="utf-8").read()
    assert "collections/hr_absence_records" not in source and "create_notification" not in source  # one creator of absences: the web check, reading the log
    assert "base_salary" not in source and "baseSalary" not in source  # and the tracker never reads or shows pay


# ── idle time is only reported for the part inside the open shift ──
def test_idle_is_cut_to_the_shift(agent):
    t = lambda m: datetime(2026, 11, 5, 16, 0, tzinfo=timezone.utc) + timedelta(minutes=m)
    # a shift seen open from minute 0 and last seen open at minute 5 (grace of 3 more minutes)
    assert agent.clip_idle_to_shift(t(-30), t(60), t(0), t(5)) == (t(0), t(5) + timedelta(seconds=agent.SHIFT_SEEN_GRACE_SECONDS))
    assert agent.clip_idle_to_shift(t(20), t(60), t(0), t(5)) is None  # began after the shift was last seen
    assert agent.clip_idle_to_shift(t(1), t(4), t(0), t(5)) == (t(1), t(4))  # fully inside: unchanged
    assert agent.clip_idle_to_shift(t(1), t(4), None, None) == (t(1), t(4))  # nothing known yet: unchanged


def test_the_stretch_that_ends_the_shift_is_logged_before_the_shift_ends(agent):
    source = open(agent.__file__, encoding="utf-8").read()
    block = source[source.index("auto_absent_fired = True\n                # The stretch is logged now"):]
    assert block.index("self._submit_idle_in_shift(") < block.index("end_shift_for_inactivity(")  # once the shift ends, tracking is off and nothing would report it
    assert source.count("INACTIVITY_THRESHOLD_SECONDS and not auto_absent_fired:") == 2  # and the resume path does not log the same stretch a second time


# ── Screen Recording warning (Mac) ─────────────────────────────────────────
def _fake_app(agent):
    import threading
    from types import SimpleNamespace
    return SimpleNamespace(state_lock=threading.Lock(), state={"permission_blocked": False}, _perm_warned_launch=True, _perm_warned_shift=True)


def test_blocked_screen_recording_is_flagged_and_survives_a_clean_poll(agent, monkeypatch):
    monkeypatch.setattr(agent.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(agent, "_macos_has_screen_recording_access", lambda: False)
    app = _fake_app(agent)
    assert agent.TrackerApp._refresh_permission_blocked(app) is True
    assert app.state["permission_blocked"] is True
    app.state["last_error"] = None  # what every successful settings poll does: must not hide the warning
    assert agent.TrackerApp._refresh_permission_blocked(app) is True


def test_screen_recording_warning_clears_and_rearms_when_granted(agent, monkeypatch):
    monkeypatch.setattr(agent.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(agent, "_macos_has_screen_recording_access", lambda: True)
    app = _fake_app(agent)
    assert agent.TrackerApp._refresh_permission_blocked(app) is False
    assert app.state["permission_blocked"] is False
    assert app._perm_warned_launch is False and app._perm_warned_shift is False  # so a later revoke warns again


def test_no_screen_recording_warning_when_macos_cannot_answer_or_not_a_mac(agent, monkeypatch):
    app = _fake_app(agent)
    monkeypatch.setattr(agent.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(agent, "_macos_has_screen_recording_access", lambda: None)
    assert agent.TrackerApp._refresh_permission_blocked(app) is False
    monkeypatch.setattr(agent.platform, "system", lambda: "Windows")
    assert agent.TrackerApp._refresh_permission_blocked(app) is False


def test_missing_permissions_reports_every_denied_permission(agent, monkeypatch):
    monkeypatch.setattr(agent.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(agent, "_macos_has_screen_recording_access", lambda: False)
    monkeypatch.setattr(agent, "_macos_has_accessibility_access", lambda: False)
    assert agent.missing_permissions() == ["screen_recording", "accessibility"]
    monkeypatch.setattr(agent, "_macos_has_accessibility_access", lambda: None)
    assert agent.missing_permissions() == ["screen_recording"]
    monkeypatch.setattr(agent, "_macos_has_screen_recording_access", lambda: True)
    assert agent.missing_permissions() == []
    monkeypatch.setattr(agent.platform, "system", lambda: "Windows")
    assert agent.missing_permissions() == []


def test_permission_popup_rearms_for_the_next_shift_while_still_blocked(agent, monkeypatch):
    app = _fake_app(agent)
    app._perm_warned_launch = False
    app._perm_warned_shift = False
    asked = []
    monkeypatch.setattr(agent.messagebox, "askyesno", lambda *a, **k: asked.append(1) or False)
    w = agent.TrackerApp._warn_permission_once
    w(app, True)
    w(app, True)
    assert len(asked) == 1  # once per shift
    w(app, False)  # shift over, still blocked
    w(app, True)  # next shift
    assert len(asked) == 3  # the launch prompt once, plus the next shift's


def test_reconnect_heartbeat_carries_the_capture_health(agent):
    import threading
    from types import SimpleNamespace
    app = SimpleNamespace(state_lock=threading.Lock(), state={"last_error": "x", "enabled": True})
    health = agent.TrackerApp._capture_health_snapshot(app)
    assert {"missingPermissions", "lastCaptureError", "captureEnabled"} <= set(health)


def _error_app(agent):
    import threading
    from types import SimpleNamespace
    return SimpleNamespace(state_lock=threading.Lock(), state={"last_error": None, "enabled": True})


def test_a_capture_error_stays_until_a_capture_succeeds(agent):
    app = _error_app(agent)
    agent.TrackerApp._note_error(app, "Capture/upload failed", "boom", sticky=True)
    app.state["last_error"] = None  # what every clean settings poll does
    assert app.state["capture_error"] == "boom"
    assert agent.TrackerApp._capture_health_snapshot(app)["lastCaptureError"] == "boom"


def test_error_history_is_capped_and_redacts_tokens(agent):
    app = _error_app(agent)
    for i in range(agent.ERROR_HISTORY_MAX + 5):
        agent.TrackerApp._note_error(app, "Capture/upload failed", f"https://x/api?token=agt_secret{i} failed", sticky=True)
    history = app.state["error_history"]
    assert len(history) == agent.ERROR_HISTORY_MAX
    assert "agt_secret" not in json.dumps(history) and "[redacted]" in history[-1]["message"]


def test_diagnostics_report_the_sticky_error_and_history(agent, monkeypatch):
    sent = {}
    monkeypatch.setattr(agent, "set_tracker_signal_field", lambda base, email, field, payload: sent.update(payload=payload))
    snapshot = {"last_error": None, "capture_error": "no permission", "capture_error_at": "2026-12-07T16:00:00+00:00",
                "error_history": [{"at": "t", "kind": "Capture/upload failed", "message": "no permission"}]}
    agent.write_diagnostics("http://pb", "a@b.c", snapshot, {})
    assert sent["payload"]["lastError"] == "no permission"
    assert sent["payload"]["lastErrorAt"] == "2026-12-07T16:00:00+00:00"
    assert sent["payload"]["errorHistory"][0]["message"] == "no permission"


def test_repeated_noise_is_logged_once_per_window(agent, monkeypatch, capsys):
    agent._throttle_last.clear()
    for _ in range(5):
        agent._log_throttled("realtime-down", "[info] down")
    assert capsys.readouterr().out.count("[info] down") == 1
    monkeypatch.setattr(agent.time, "monotonic", lambda: 10**9)
    agent._log_throttled("realtime-down", "[info] down")
    assert capsys.readouterr().out.count("[info] down") == 1


def _parking(agent, tmp_path, monkeypatch):
    monkeypatch.setattr(agent, "PENDING_SCREENSHOT_DIR", str(tmp_path / "pending_screenshots"))


def test_a_screenshot_that_could_not_upload_is_kept_and_sent_later_with_its_original_time(agent, tmp_path, monkeypatch):
    _parking(agent, tmp_path, monkeypatch)
    taken = (datetime.now(timezone.utc) - timedelta(minutes=20)).isoformat()
    assert agent.park_screenshot("a@b.c", b"img", 10, 5, taken, device_id="d", device_label="Mac", server_url="http://pb") is True
    sent = []
    monkeypatch.setattr(agent, "upload_screenshot", lambda base, email, data, w, h, **kw: sent.append((email, data, w, h, kw["captured_at"])))
    assert agent.flush_pending_screenshots({"url": "http://pb", "token": "t"}, "a@b.c") == 1
    assert sent == [("a@b.c", b"img", 10, 5, taken)]
    assert agent._pending_screenshot_names() == []  # gone from disk once delivered


def test_flush_stops_at_the_first_failure_and_keeps_the_rest(agent, tmp_path, monkeypatch):
    _parking(agent, tmp_path, monkeypatch)
    now = datetime.now(timezone.utc).isoformat()
    for _ in range(3):
        agent.park_screenshot("a@b.c", b"x", 1, 1, now, server_url="http://pb")

    def down(*a, **k):
        raise OSError("offline")
    monkeypatch.setattr(agent, "upload_screenshot", down)
    assert agent.flush_pending_screenshots({"url": "http://pb"}, "a@b.c") == 0
    assert len(agent._pending_screenshot_names()) == 3


def test_parked_screenshots_are_capped_and_never_sent_for_another_account_or_when_too_old(agent, tmp_path, monkeypatch):
    _parking(agent, tmp_path, monkeypatch)
    now = datetime.now(timezone.utc).isoformat()
    for _ in range(agent.PENDING_SCREENSHOT_MAX + 4):
        agent.park_screenshot("a@b.c", b"x", 1, 1, now, server_url="http://pb")
    assert len(agent._pending_screenshot_names()) == agent.PENDING_SCREENSHOT_MAX
    sent = []
    monkeypatch.setattr(agent, "upload_screenshot", lambda *a, **k: sent.append(1))
    assert agent.flush_pending_screenshots({"url": "http://pb"}, "someone-else@b.c") == 0 and not sent  # left alone, not sent as them
    old = (datetime.now(timezone.utc) - timedelta(hours=7)).isoformat()
    for n in agent._pending_screenshot_names():
        agent._drop_pending_screenshot(n)
    agent.park_screenshot("a@b.c", b"x", 1, 1, old, server_url="http://pb")
    assert agent.flush_pending_screenshots({"url": "http://pb"}, "a@b.c") == 0 and not sent
    assert agent._pending_screenshot_names() == []  # too old: dropped, not sent


def test_a_screenshot_is_only_sent_to_the_same_server_and_employee_and_expired_ones_go_first(agent, tmp_path, monkeypatch):
    _parking(agent, tmp_path, monkeypatch)
    now = datetime.now(timezone.utc).isoformat()
    old = (datetime.now(timezone.utc) - timedelta(hours=7)).isoformat()
    agent.park_screenshot("a@b.c", b"x", 1, 1, now, server_url="http://old-server")
    agent.park_screenshot("other@b.c", b"x", 1, 1, old, server_url="http://pb")  # expired, and another account's
    sent = []
    monkeypatch.setattr(agent, "upload_screenshot", lambda *a, **k: sent.append(1))
    assert agent.flush_pending_screenshots({"url": "http://pb/", "token": "rotated"}, "a@b.c") == 0 and not sent  # other server: not sent
    assert len(agent._pending_screenshot_names()) == 1  # the expired one of the other account is gone; the other-server one waits
    assert agent.flush_pending_screenshots({"url": "http://old-server", "token": "t"}, "a@b.c") == 1  # same server and employee, new token


def test_a_picture_with_no_details_file_is_cleaned_up(agent, tmp_path, monkeypatch):
    _parking(agent, tmp_path, monkeypatch)
    agent.park_screenshot("a@b.c", b"x", 1, 1, datetime.now(timezone.utc).isoformat(), server_url="http://pb")
    orphan = tmp_path / "pending_screenshots" / "123_abc.webp"
    orphan.write_bytes(b"cut short")
    agent.flush_pending_screenshots({"url": "http://pb"}, "someone@else.c")
    assert not orphan.exists() and len(agent._pending_screenshot_names()) == 1  # the complete pair stays


def test_parking_failure_leaves_no_half_pair(agent, tmp_path, monkeypatch):
    _parking(agent, tmp_path, monkeypatch)
    monkeypatch.setattr(agent.json, "dump", lambda *a, **k: (_ for _ in ()).throw(OSError("disk full")))
    assert agent.park_screenshot("a@b.c", b"x", 1, 1, "2026-12-07T00:00:00+00:00", server_url="http://pb") is False
    assert not list((tmp_path / "pending_screenshots").glob("*"))


def test_a_continuing_error_keeps_its_start_time_and_a_different_one_restarts_it(agent):
    app = _error_app(agent)
    agent.TrackerApp._note_error(app, "Capture failed", "blocked", sticky=True)
    first = app.state["capture_error_at"]
    agent.TrackerApp._note_error(app, "Capture failed", "blocked", sticky=True)
    assert app.state["capture_error_at"] == first
    agent.TrackerApp._note_error(app, "Screenshot upload failed", "offline", sticky=True)
    assert app.state["capture_error"] == "offline"
    assert app.state["capture_error_at"] >= first


def test_a_rejected_setup_code_is_not_hidden_by_an_older_capture_error(agent):
    state = {"capture_error": "Screen capture blocked", "last_error": agent.SETUP_TOKEN_ERROR + " — ask HR"}
    assert agent._current_error(state).startswith(agent.SETUP_TOKEN_ERROR)
    assert agent._current_error({"capture_error": "Screen capture blocked", "last_error": None}) == "Screen capture blocked"
    assert agent._current_error({}) is None


def test_connecting_a_different_account_drops_the_old_errors_but_a_reconnect_keeps_them(agent):
    import threading
    from types import SimpleNamespace
    app = SimpleNamespace(state_lock=threading.Lock(), cfg={"employee_email": "b@x.y"},
                          state={"employee_email": "a@x.y", "capture_error": "boom", "capture_error_at": "t", "error_history": [{"m": 1}],
                                 "consecutive_capture_failures": 4, "last_capture": "yesterday"},
                          _build_dashboard=lambda: None, _start_worker=lambda: None)
    agent.TrackerApp._on_connected(app)
    assert "capture_error" not in app.state and "error_history" not in app.state and app.state["consecutive_capture_failures"] == 0
    app.state.update(capture_error="again", error_history=[{"m": 2}])
    agent.TrackerApp._on_connected(app)  # same account: kept
    assert app.state["capture_error"] == "again" and app.state["error_history"] == [{"m": 2}]


def _update_app(agent, prompted=False):
    import threading
    from types import SimpleNamespace
    shown = []
    root = SimpleNamespace(after=lambda ms, fn: shown.append(fn))
    app = SimpleNamespace(_update_prompted=prompted, _update_lock=threading.Lock(), root=root,
                          _show_forced_update_dialog=lambda v, f: shown.append((v, f)))
    return app, shown


def test_forced_update_downloads_and_shows_the_restart_prompt(agent, monkeypatch):
    app, shown = _update_app(agent)
    monkeypatch.setattr(agent, "check_for_update", lambda: "32")
    monkeypatch.setattr(agent, "stage_update_download", lambda v: "/tmp/installer")
    assert agent.TrackerApp._check_and_stage_update(app) == ("32", True)
    assert app._update_prompted is True and len(shown) == 1
    shown[0]()  # the prompt is scheduled on the main thread, never started from the worker thread
    assert shown[-1] == ("32", "/tmp/installer")


def test_forced_update_does_nothing_when_up_to_date_or_already_prompting_or_download_failed(agent, monkeypatch):
    app, shown = _update_app(agent)
    monkeypatch.setattr(agent, "check_for_update", lambda: None)
    assert agent.TrackerApp._check_and_stage_update(app) == (None, False)
    monkeypatch.setattr(agent, "check_for_update", lambda: "32")
    monkeypatch.setattr(agent, "stage_update_download", lambda v: None)
    assert agent.TrackerApp._check_and_stage_update(app) == ("32", False) and app._update_prompted is False
    busy, _ = _update_app(agent, prompted=True)
    assert agent.TrackerApp._check_and_stage_update(busy) == (None, False)
    locked, _ = _update_app(agent)
    locked._update_lock.acquire()
    assert agent.TrackerApp._check_and_stage_update(locked) == (None, False)  # another pass is mid-download
    assert not shown


def test_the_update_command_is_handled_and_answers_with_diagnostics(agent, monkeypatch):
    import threading
    from types import SimpleNamespace
    cleared, wrote = [], {}
    monkeypatch.setattr(agent, "clear_command", lambda *a: cleared.append(a))
    monkeypatch.setattr(agent, "write_diagnostics", lambda base, email, snap, cfg: wrote.update(snap=snap))
    done = threading.Event()
    app = SimpleNamespace(cfg={"employee_email": "a@b.c", "url": "http://pb"}, state_lock=threading.Lock(), state={"enabled": True},
                          _check_and_stage_update=lambda: ("32", True))
    real = agent.write_diagnostics
    monkeypatch.setattr(agent, "write_diagnostics", lambda *a: (real(*a), done.set()))
    cmd = {"employeeEmail": "a@b.c", "type": "update", "issuedAt": datetime.now(timezone.utc).isoformat()}
    agent.TrackerApp._handle_command(app, cmd)
    assert done.wait(3)
    assert cleared and wrote["snap"]["update_available_version"] == "32"

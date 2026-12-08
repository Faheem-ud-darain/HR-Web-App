#!/usr/bin/env python3
"""
DelCargo Tracker — Desktop Screenshot Tracking Agent (GUI edition)
====================================================================

A small, professional-looking desktop app for Windows and Mac that
periodically captures a screenshot and uploads it to the DelCargo HR
dashboard, for employees who have been enabled for remote screen tracking
by HR/Admin. This is the packaged/GUI version of the plain
`delcargo_tracker_agent.py` script — same capture/upload logic, but with:

  - A one-time setup screen: paste a single setup code from the HR/Admin
    "Setup Agent" dialog (no manually copying URLs/tokens into a text file).
  - A system tray / menu-bar icon so it runs quietly in the background.
  - Optional "start automatically when I log in" (Windows + macOS).
  - A status window showing connection state, tracking on/off, and the
    last capture time — instead of a bare terminal.

WHY THIS EXISTS
---------------
A web browser tab cannot silently screenshot the whole desktop in the
background — that requires either a real background OS service (this app)
or the browser's Screen Capture API (which needs an open tab, an explicit
share prompt, and a visible "you are sharing your screen" indicator).

HOW IT WORKS
------------
1. On first launch, the employee pastes a one-time setup code (from HR/
   Admin's Screen Tracking → Setup Agent screen) into this app.
2. The app decodes the code into a PocketBase URL and agent token,
   confirms it can find a matching tracking-settings row, and saves it
   locally (never re-asks unless "Disconnect" or "Use a Different Setup
   Code" is used from the dashboard).
3. In the background, it polls PocketBase every ~60s to check whether
   tracking is currently enabled for this token and what interval to use.
4. If enabled, it takes a screenshot, compresses it, and uploads it, then
   waits out the configured interval (checking for a "disable" in between).

Images are uploaded as real files into the dedicated `hr_screenshots`
PocketBase collection (see migration_data/create_screenshots_collection.py),
not embedded as base64 JSON rows — smaller uploads, and the dashboard can
serve/thumbnail them natively.

This file is meant to be packaged into a standalone .exe (Windows) / .app
or binary (macOS) with PyInstaller — see build_windows.bat / build_mac.sh
in this same folder — so employees never need to install Python themselves.
"""

import base64
import binascii
import ctypes
import hashlib
import io
import json
import logging
import logging.handlers
import os
import platform
import plistlib
import random
import re
import shlex
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import webbrowser
from datetime import datetime, timedelta, timezone

import tkinter as tk
from tkinter import ttk, messagebox

try:
    import requests
except ImportError:
    print("Missing dependency 'requests'. Run: pip install -r requirements.txt")
    sys.exit(1)

try:
    import pyautogui
except ImportError:
    print("Missing dependency 'pyautogui'. Run: pip install -r requirements.txt")
    sys.exit(1)

try:
    # Preferred screenshot engine — see capture_and_encode() below. Not a
    # hard dependency: an agent built before requirements.txt added this
    # just falls back to pyautogui/PIL ImageGrab everywhere.
    import mss
except ImportError:
    mss = None

from PIL import Image, ImageDraw

try:
    import pystray
except ImportError:
    pystray = None  # Tray icon becomes optional; app still runs as a normal window.

# Disabled on macOS (2026-09-03): pystray.Icon.run() is started on its own
# background thread (see _start_tray below), and on macOS that means
# -[NSApplication run] gets invoked off the main thread — Tk's own mainloop
# is already driving AppKit on the main thread for the app's window. Older
# macOS tolerated this; on macOS 26.6.2 it now hits AppKit's own "called
# off the main thread" guard and hard-crashes the whole app on launch
# (EXC_BREAKPOINT / SIGTRAP in NSUpdateCycleInitialize, confirmed from a
# real crash report — Thread 7's stack is exactly
# pystray-thread -> PyObjCFFI -> -[NSApplication run]). Every use of
# self.tray_icon elsewhere is already guarded behind "if pystray"/
# "if self.tray_icon" (the same graceful-degradation path used when the
# pystray import itself fails above), so forcing pystray to None here on
# Darwin disables the tray icon cleanly everywhere — the window still
# opens and works normally, closing it (X) just quits the app outright
# instead of minimizing to a menu-bar icon. Properly running pystray
# alongside Tk on the main thread on macOS would need a real threading-
# model rework (pystray owning the main run loop instead of Tk); this is
# the safe stopgap so the app launches at all.
if platform.system() == "Darwin":
    pystray = None

APP_NAME = "DelCargo Tracker"
APP_DIR = os.path.join(os.path.expanduser("~"), ".delcargo_tracker")
CONFIG_FILE = os.path.join(APP_DIR, "config.json")
LOG_DIR = os.path.join(APP_DIR, "logs")
LOG_FILE = os.path.join(LOG_DIR, "tracker.log")

# ── Auto-update ───────────────────────────────────────────────────────────
# Bump APP_VERSION and push a matching "tracker-agent-vX.Y" git tag (see
# tracker-agent/README.md and .github/workflows/build-tracker-agent.yml)
# together whenever a new build is released — this string (compared
# component-by-component via _parse_version below, not as plain text) is
# the only thing the update check trusts against the tag GitHub reports as
# latest.
# v29 (2026-11-14): a Mac build for Intel processors (older Macs, up to macOS Monterey/Ventura) alongside the Apple Silicon one. The updater
# now fetches the build that matches the Mac it runs on; an Intel app that fetched the Apple Silicon zip would replace itself with an app
# that cannot open.
# v28 (2026-11-12): fixes updating. The v26 and v27 installers were built with the version still set to 25 (setup.iss), so on a v25 PC they said
# "already up to date" and quit, after the app had already closed itself to make room: the tracker vanished and nothing was installed. The
# installer's version is now checked against this one by a test, and the app no longer closes if the installer quits straight away.
# v27 (2026-11-12): the tracker no longer creates absence records or absence notices. It logs the idle stretch and ends the shift; the web
# app's own check makes the absence from that log, so an absence can never exist without the logged inactivity behind it.
# v26 (2026-11-10): the tracker no longer reads or shows any pay (the 37-minute popup and notices carry no amount); the inactivity absence
# now also tells the employee, HR and Admin; idle time is reported only for the part inside the open shift. Compatible with v25.
APP_VERSION = "31"  # Bumped 30 -> 31 (2026-12-07): a failed capture's reason now stays (dashboard, status card, Run Diagnostics) until a capture succeeds, instead of being wiped on the next 30s poll; failed captures retry after 90s, not a full interval; a screenshot whose upload fails is kept on disk and sent later with its original time; repeated network lines no longer flood the log. The minimum supported version is now 30 (was 24). Earlier: 29 -> 30 (2026-12-01): reports missing macOS permissions (heartbeat + ping reply, so the dashboard can refuse Start Shift) and shows a lasting "Screen Recording is OFF" card + popup instead of a vanishing one. Compatible with v24: MIN_SUPPORTED_VERSION / TRACKER_MIN_VERSION stay at 24. Earlier: 28 -> 29. Earlier: 27 -> 28. Earlier: 26 -> 27, 25 -> 26. Earlier: 24 -> 25 (2026-10-14). Fully compatible with v24, so
# MIN_SUPPORTED_VERSION / TRACKER_MIN_VERSION are NOT bumped (soft rollout).
#   Lighter server load: realtime subscription scoped to this employee's own
#   hr_tracker_signals row; cached row id (heartbeat = 2 requests, not 3); idle
#   settings poll 60s (was 20s); one shared HTTP session (keep-alive); retries
#   back off with jitter instead of every tracker retrying on the same beat.
#   Updates: background download + forced restart prompt, SHA-256 verified.
#   One instance only: native OS lock + port, second launch shows the window.
#   Reliability: idle auto-absence now writes to hr_absence_records (was the
#   retired KV blob); inactivity logs retry and park on disk; rotating log file
#   whose tail is included in Run Diagnostics; remote Reconnect/Restart actions;
#   multi-monitor screenshots keep one screen-width per monitor.
# Bumped 23 -> 24 (2026-09-13): the 8-signal tracker
# reliability system (heartbeat, shift_stop_signal, quit_intent, ping, pong,
# stop_cmd, command, diagnostics) moved off 8 separate hr_delcargo_store KV
# keys per employee onto one row per employee in a new hr_tracker_signals
# collection, in lockstep with hrData.ts's timesheets.ts (plan 027 "migrate
# and retire"). MIN_SUPPORTED_VERSION is bumped to match (see below) — a
# pre-v24 agent still speaks the old hr_delcargo_store keys, which the portal
# no longer reads or writes at all, so it must be forced onto this build
# rather than soft-rolled-out.
# Bumped 22 -> 23 (2026-09-04) to fix screenshots on
# macOS silently capturing only the bare desktop wallpaper (no windows) --
# without Screen Recording permission, macOS doesn't reliably hand back a
# black frame the old heuristic looked for; it can instead return a real,
# non-black capture with every app window excluded from the composite,
# which passed the old black-frame check and got uploaded as if healthy.
# Now checked deterministically via CGPreflightScreenCaptureAccess/
# CGRequestScreenCaptureAccess (see _macos_has_screen_recording_access)
# instead of only inferring it from pixel content.
# Bumped 21 -> 22 (2026-09-03) to fix the setup-code
# tk.Text field rendering as a solid black box on macOS (confirmed from a
# real screenshot) -- it never had explicit bg/fg/insertbackground colors
# set, which Tk's Windows defaults happened to render fine but macOS did
# not.
# Bumped 20 -> 21 (2026-09-03) to fix a hard launch crash on
# newer macOS (confirmed on 26.6.2 from a real crash report): pystray's
# tray-icon run loop was started on a background thread (see the Darwin
# guard added around the pystray import above) which calls AppKit's
# -[NSApplication run] off the main thread while Tk is already driving
# AppKit on the main thread — tolerated on older macOS, a hard
# EXC_BREAKPOINT crash on 26.6.2. Tray icon is now simply disabled on
# macOS (already a fully-supported no-tray code path) rather than
# crashing on launch. v20's black-screenshot fix (still below) is bundled
# into this same build since v20 was never tagged/released.
# Bumped 19 -> 20 (2026-09-03) to fix the Mac black-screenshot
# gap: capture_and_encode() previously uploaded a solid black frame with no
# error whenever macOS Screen Recording permission was missing (mss and
# pyautogui/ImageGrab both fail *silently* that way on macOS, unlike
# Windows's transient DWM black-frame case this file's cross-engine
# fallback was actually written for) — heartbeat/capture-health kept
# reporting "Connected"/healthy the whole time. Now raises instead, so it
# surfaces as lastCaptureError (web dashboard) and this app's own status
# card. request_mac_permissions() also now returns a same-launch warning
# instead of only printing to a console the packaged build never shows.
# Bumped 18 -> 19 (2026-08-24) for the Signal 6/7 remote-command
# channel (the command/diagnostics fields on hr_tracker_signals, _handle_command, write_diagnostics)
# — HR's "Run Diagnostics" / "Reload Settings Now" buttons in TrackingView only
# do anything on a v19+ agent, since older builds never open the new SSE branch.
# Deliberately NOT bumping MIN_SUPPORTED_VERSION below — this is a soft rollout:
# no one is forced onto v19 yet. HR wanted to let adoption happen at its own pace
# first and raise the hard floor later, the same way v16 eventually got forced.
# A v18-and-earlier agent just won't respond to the new buttons; TrackingView's
# UI must make that distinguishable from "the command failed" (see its own
# comment on the diagnostics timeout/no-response state).
# Hard floor — must stay in sync with TRACKER_MIN_VERSION in
# src/lib/trackerSetup.ts (that constant drives the "Update Required" badge
# HR/Admin sees in TrackingView; this one actually enforces it client-side).
# Fixed 2026-08-18 — below this version, _check_and_prompt_update() refuses
# to let the app keep running at all instead of just suggesting an update.
# Root cause this closes: the old update prompt was a dismissible Yes/No
# dialog, so an employee could click "No" forever and stay on an ancient,
# effectively-broken build indefinitely — that's exactly how alex@delcargo.us
# ended up stuck on v10 (predates the capture-health heartbeat fields
# entirely) with a live-looking heartbeat but zero screenshots for 6 days,
# and HR's "Force Disconnect" button had no way to reach or affect it since
# v10 also predates the stop-command signal it relies on.
# Bumped 14 -> 16 (2026-08-19, explicit request) in lockstep with
# TRACKER_MIN_VERSION in trackerSetup.ts.
# Bumped 16 -> 24 (2026-09-13, explicit request) in lockstep with
# TRACKER_MIN_VERSION in trackerSetup.ts: the hr_tracker_signals migration
# above is a hard breaking change for anything older (there is no dual-write
# transition period — the portal cut over directly), so every already-
# installed agent must be forced onto v24 rather than soft-rolled-out.
# Shown when macOS says Screen Recording is not allowed for this app. The second case is the usual one: the switch looks ON in
# System Settings but the app still can't record, because it was granted to an older copy of the app (every reinstall or update
# is a new copy to macOS) or the app was not restarted after the switch was flipped.
SCREEN_PERMISSION_HELP = (
    "No screenshots can be taken: macOS has not allowed DelCargo Tracker to record the screen.\n"
    "1. Open System Settings > Privacy & Security > Screen Recording.\n"
    "2. If DelCargo Tracker is listed, select it and click the minus (-) button, then add it again with the plus (+) button "
    "(a switch that already looks ON can belong to an older copy of the app).\n"
    "3. Quit DelCargo Tracker completely and open it again. This warning goes away once it works."
)
MIN_SUPPORTED_VERSION = "30"  # 24 -> 30 (2026-12-08): keep in step with TRACKER_MIN_VERSION in src/lib/trackerSetup.ts
GITHUB_REPO = "Faheem-ud-darain/HR-Web-App"
GITHUB_LATEST_RELEASE_API = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
GITHUB_RELEASES_PAGE = f"https://github.com/{GITHUB_REPO}/releases/latest"
GITHUB_WINDOWS_INSTALLER_URL = f"https://github.com/{GITHUB_REPO}/releases/latest/download/DelCargo_Tracker_Setup.exe"
GITHUB_MAC_ZIP_URL = f"https://github.com/{GITHUB_REPO}/releases/latest/download/DelCargo-Tracker-Mac.zip"  # Apple Silicon
GITHUB_MAC_INTEL_ZIP_URL = f"https://github.com/{GITHUB_REPO}/releases/latest/download/DelCargo-Tracker-Mac-Intel.zip"


def _mac_zip_url():
    """The Mac download that matches this Mac's processor. platform.machine() is the architecture of the running app itself, so an Intel
    build (also when it runs under Rosetta) always updates to the Intel build and an Apple Silicon build to the Apple Silicon one."""
    return GITHUB_MAC_INTEL_ZIP_URL if platform.machine() == "x86_64" else GITHUB_MAC_ZIP_URL

MAX_WIDTH = 1280
WEBP_QUALITY = 80  # WebP at 80 looks visually equivalent to (often better than) JPEG
                   # at much higher settings, while producing a smaller file
SETTINGS_POLL_SECONDS = 60  # fallback re-check of tracking/shift status. A clock-in/out is
                            # normally noticed within ~1s via the realtime (SSE) wake_event; this poll
                            # only matters if that connection is down (was 20s — most of it ran while
                            # the tracker sat idle between shifts, 6 requests/min per open tracker)

MOUSE_POLL_SECONDS = 5       # how often we sample the cursor position
INACTIVITY_THRESHOLD_SECONDS = 180  # 3 minutes — matches the HR/Admin-facing spec

# 37 minutes of CONTINUOUS idle time (mouse hasn't moved at all, checked
# live while still idle — not the completed-interval log above, which only
# gets written once the mouse moves again) auto-ends the shift; the stretch
# goes to the inactivity log and the web app's check makes the absence from that log, per explicit product decision. This is
# deliberately a separate constant from INACTIVITY_THRESHOLD_SECONDS above
# (3 min) — that one is just the HR/Admin reporting threshold for what
# counts as a loggable idle stretch at all; this one is the much longer
# "you weren't actually working" cutoff that has a real payroll
# consequence. See end_shift_for_inactivity() below.
AUTO_ABSENT_INACTIVITY_SECONDS = 37 * 60

MAX_ERROR_DISPLAY_LEN = 140  # see _short_error() below


# ── macOS Native Permission Helper ──────────────────────────────────────────
def request_mac_permissions():
    """On macOS, triggers a native system permission request for Screen Recording
    and Accessibility if not already granted, preventing headless crash errors.

    Returns a short warning string when the Accessibility check below comes
    back denied (a decent proxy for "this app is probably also missing
    Screen Recording" — both are granted from the same Privacy & Security
    pane), or None when everything looks fine / this isn't macOS. main()
    passes this through to TrackerApp so it shows up as this run's initial
    status message (self.state["last_error"]) instead of only ever being
    printed to a console the packaged --windowed build doesn't even show —
    previously an employee whose Mac blocked this app had no way to know
    without opening a terminal. The actual, authoritative signal a real
    capture is or isn't getting through remains capture_and_encode()'s own
    black-frame check (see its docstring) — this is only a same-launch
    heads-up, not the source of truth."""
    if platform.system() != "Darwin":
        return None

    # 2026-09-04: was `screencapture -x -c` (a subprocess trick that
    # registers *screencapture*'s own TCC entry, not reliably this app's)
    # followed by an Accessibility-only check used as an indirect proxy for
    # Screen Recording. Replaced with the real CoreGraphics APIs — this is
    # the call that actually adds DelCargo Tracker to System Settings >
    # Privacy & Security > Screen Recording and pops the system prompt the
    # first time, and _macos_has_screen_recording_access() right after
    # gives an authoritative answer instead of an inference.
    _macos_request_screen_capture_access()

    screen_access = _macos_has_screen_recording_access()
    if screen_access is False:
        print("[macOS Permission] Screen Recording permission missing. Directing user to Settings.")
        return ("Screen Recording permission needed - open System Settings > Privacy & "
                "Security > Screen Recording, enable DelCargo Tracker, then restart the app.")

    try:
        # Check accessibility API permission status via osascript
        check_script = 'tell application "System Events" to get name of first process'
        res = subprocess.run(["osascript", "-e", check_script], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if res.returncode != 0 and "not allowed" in res.stderr.lower():
            # Trigger System Settings open to Privacy & Security -> Screen Recording
            print("[macOS Permission] Accessibility permission missing. Directing user to Settings.")
            return ("macOS permissions needed - open System Settings > Privacy & "
                    "Security and allow DelCargo Tracker under both Screen Recording "
                    "and Accessibility, then restart the app.")
    except Exception:
        pass
    return None


def _short_error(msg) -> str:
    """Truncates a raw exception/error string before it goes into the
    dashboard's status card. A long message (raw network/SSL exception text
    can easily run to several hundred characters) wraps across enough lines
    at the card's fixed width to grow the whole card taller than the
    window — and since the window used to be fixed-size and non-resizable,
    that pushed the action buttons (Use a Different Setup Code, Disconnect)
    below the visible area entirely, making them unclickable with no way to
    reach them. Employees also don't need the full raw exception text to
    understand "couldn't reach the server" — short is strictly better UX
    here, not just a layout workaround."""
    msg = str(msg)
    return msg if len(msg) <= MAX_ERROR_DISPLAY_LEN else msg[: MAX_ERROR_DISPLAY_LEN - 1].rstrip() + "…"


CAPTURE_RETRY_SECONDS = 90.0  # how soon to retry after a failed capture instead of waiting out the whole interval
SETUP_TOKEN_ERROR = "Setup token not recognized"  # the web dashboard looks for this exact text (hasStaleTrackerToken)
ERROR_HISTORY_MAX = 20  # recent errors kept in memory and sent with Run Diagnostics
ERROR_KEEP_LEN = 400  # long enough for the whole permission message, short enough for the heartbeat
_throttle_last = {}


def _current_error(state):
    """The one error to report to the dashboard. A rejected setup code wins: the dashboard turns it into "Reconnect Required", and a
    lasting capture error must not hide it. Otherwise the lasting capture error, then the latest connection error."""
    last = state.get("last_error") or ""
    if SETUP_TOKEN_ERROR in last:
        return last
    return state.get("capture_error") or last or None


def _log_throttled(key, message, every_seconds=600.0):
    """Prints `message` at most once per `every_seconds` for this key. The realtime stream drops about every 30s on a poor
    connection, and that one line used to fill the whole 512 KB log and push every capture error out of the 40-line tail that
    Run Diagnostics sends to HR."""
    now = time.monotonic()
    if now - _throttle_last.get(key, -1e12) < every_seconds:
        return
    _throttle_last[key] = now
    print(message)

# ── Brand palette — kept in lockstep with the web dashboard's Tailwind
# tokens (src/app/globals.css / the orange-600 accent used throughout
# Sidebar.tsx, TopNav.tsx, Badge.tsx) so the desktop app reads as the same
# product, not a bolted-on utility.
ACCENT = "#ea580c"        # orange-600 — primary buttons, active states
ACCENT_HOVER = "#c2410c"  # orange-700 — hover/active press state
ACCENT_SOFT = "#fff7ed"   # orange-50  — soft badge/callout backgrounds
INK = "#1e293b"           # slate-800  — headings / primary text
MUTED = "#64748b"         # slate-500  — secondary text
BORDER = "#e2e8f0"        # slate-200  — card/input borders
BG = "#f8fafc"            # slate-50   — app background
CARD_BG = "#ffffff"
SUCCESS = "#10b981"       # emerald-500 — "Active"/"Connected" states
SUCCESS_SOFT = "#ecfdf5"  # emerald-50
WARNING = "#f59e0b"       # amber-500 — "Paused" state
WARNING_SOFT = "#fffbeb"  # amber-50
DANGER = "#e11d48"        # rose-600 — errors / disconnect
DANGER_SOFT = "#fff1f2"   # rose-50


def _font_family():
    """Closest system-native equivalent to the web dashboard's default UI
    font on each OS — Segoe UI on Windows, San Francisco (via the Helvetica
    Neue alias Tk resolves to SF on modern macOS) on Mac."""
    return "SF Pro Text" if platform.system() == "Darwin" else "Segoe UI"


FONT = _font_family()


def _round_rect(canvas, x1, y1, x2, y2, radius=12, **kwargs):
    """Draws a filled rounded rectangle on a Tk Canvas (Tkinter has no
    native rounded-rect primitive) — used everywhere the web app uses
    Tailwind's rounded-xl/rounded-2xl cards, pills, and buttons."""
    points = [
        x1 + radius, y1,
        x2 - radius, y1,
        x2, y1,
        x2, y1 + radius,
        x2, y2 - radius,
        x2, y2,
        x2 - radius, y2,
        x1 + radius, y2,
        x1, y2,
        x1, y2 - radius,
        x1, y1 + radius,
        x1, y1,
    ]
    return canvas.create_polygon(points, smooth=True, **kwargs)


class Card(tk.Frame):
    """A white, rounded, bordered container — the desktop equivalent of the
    web app's <Card> component (rounded-2xl, border-slate-200, bg-white)."""

    def __init__(self, parent, padding=16, radius=14, **kwargs):
        super().__init__(parent, bg=BG, highlightthickness=0, **kwargs)
        self._canvas = tk.Canvas(self, bg=BG, highlightthickness=0, bd=0)
        self._canvas.pack(fill="both", expand=True)
        self.inner = tk.Frame(self._canvas, bg=CARD_BG)
        self._radius = radius
        self._padding = padding
        self._win = self._canvas.create_window(0, 0, window=self.inner, anchor="nw")
        self.inner.bind("<Configure>", self._on_inner_configure)
        self._canvas.bind("<Configure>", self._on_canvas_configure)

    def _on_inner_configure(self, _evt=None):
        w = self.inner.winfo_reqwidth() + self._padding * 2
        h = self.inner.winfo_reqheight() + self._padding * 2
        self._canvas.configure(width=w, height=h)
        self._redraw(w, h)

    def _on_canvas_configure(self, evt):
        self._redraw(evt.width, evt.height)
        self._canvas.itemconfig(self._win, width=max(0, evt.width - self._padding * 2))

    def _redraw(self, w, h):
        self._canvas.delete("bg")
        if w > 2 and h > 2:
            _round_rect(self._canvas, 1, 1, w - 1, h - 1, radius=self._radius,
                         fill=CARD_BG, outline=BORDER, width=1, tags="bg")
            self._canvas.tag_lower("bg")
        self._canvas.coords(self._win, self._padding, self._padding)


class PillButton(tk.Canvas):
    """A pill/rounded button matching the web app's button styling — Tk's
    stock ttk.Button can't do rounded corners or a true brand-orange fill
    reliably across platforms, so this draws its own."""

    VARIANTS = {
        "primary": dict(bg=ACCENT, hover=ACCENT_HOVER, fg="white"),
        "secondary": dict(bg="#f1f5f9", hover="#e2e8f0", fg=INK),
        "danger": dict(bg=DANGER_SOFT, hover="#ffe4e6", fg=DANGER),
    }

    def __init__(self, parent, text, command=None, variant="primary", width=None, height=38, font_size=10, **kwargs):
        super().__init__(parent, height=height, highlightthickness=0, bd=0, bg=BG, **kwargs)
        self.command = command
        self.text = text
        self.colors = self.VARIANTS.get(variant, self.VARIANTS["primary"])
        self._hovering = False
        self._min_width = width
        self._height = height
        self.font = (FONT, font_size, "bold")
        self.bind("<Configure>", lambda e: self._draw())
        self.bind("<Button-1>", self._on_click)
        self.bind("<Enter>", lambda e: self._set_hover(True))
        self.bind("<Leave>", lambda e: self._set_hover(False))
        self.configure(cursor="hand2")
        if width:
            self.configure(width=width)
        self.after(10, self._draw)

    def set_text(self, text):
        self.text = text
        self._draw()

    def set_enabled(self, enabled):
        self.command_enabled = enabled
        self._draw()

    def _set_hover(self, state):
        self._hovering = state
        self._draw()

    def _on_click(self, _evt):
        if self.command:
            self.command()

    def _draw(self):
        self.delete("all")
        w = self.winfo_width() or self._min_width or 140
        h = self.winfo_height() or self._height
        fill = self.colors["hover"] if self._hovering else self.colors["bg"]
        _round_rect(self, 1, 1, max(w - 1, 20), h - 1, radius=h / 2, fill=fill, outline="")
        self.create_text(w / 2, h / 2, text=self.text, fill=self.colors["fg"], font=self.font)


def badge(parent, text, variant="default"):
    """Small rounded status pill matching the web app's <Badge> component."""
    colors = {
        "success": (SUCCESS_SOFT, SUCCESS),
        "warning": (WARNING_SOFT, "#b45309"),
        "danger": (DANGER_SOFT, DANGER),
        "default": ("#f1f5f9", MUTED),
    }
    bg_c, fg_c = colors.get(variant, colors["default"])
    c = tk.Canvas(parent, height=22, highlightthickness=0, bd=0, bg=parent["bg"] if "bg" in parent.keys() else BG)
    f = (FONT, 8, "bold")
    tmp = tk.Label(parent, text=text, font=f)
    tmp.update_idletasks()
    tw = tmp.winfo_reqwidth() + 20
    tmp.destroy()
    c.configure(width=tw)
    c.after(10, lambda: (_round_rect(c, 0, 0, tw, 22, radius=11, fill=bg_c, outline=""),
                          c.create_text(tw / 2, 11, text=text.upper(), fill=fg_c, font=f)))
    return c


# ─────────────────────────── setup code helpers ────────────────────────────

def encode_setup_code(url, token):
    """Encodes url + agent token into a base64url setup code (no API key needed)."""
    payload = json.dumps({"u": url, "t": token}).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii")


def decode_setup_code(code):
    code = (code or "").strip()
    # Tolerate accidental whitespace/newlines from copy-paste.
    code = "".join(code.split())
    padded = code + "=" * (-len(code) % 4)
    data = base64.urlsafe_b64decode(padded.encode("ascii"))
    obj = json.loads(data.decode("utf-8"))
    url, token = obj.get("u"), obj.get("t")
    # Back-compat: old codes had a 'k' (anon key) field — ignore it.
    if not (url and token):
        raise ValueError("Setup code is missing required fields.")
    return url.rstrip("/"), token


# ───────────────────────── single-instance lock ─────────────────────────────
# Prevents a second copy of the app from opening (e.g. double-clicking the
# installer shortcut twice, or autostart launching it while it's already
# running from a previous login). Implemented as a bind on a localhost-only
# TCP port rather than a PID/lock file — a lock file can be left behind (and
# wrongly treated as "still running") after a crash or forced kill, whereas
# an OS-level socket bind is automatically released the instant the process
# actually exits, crash or not.

# ── Local log file (added v25) ──────────────────────────────────────────────
# The packaged build is windowed, so print() output used to vanish. Everything
# written to stdout/stderr (the existing print() calls, tracebacks) and any
# uncaught exception now also goes to a small rotating log under
# ~/.delcargo_tracker/logs, and Run Diagnostics sends the tail of it to HR.
_log_handler = None


class _LogStream:
    """File-like stdout/stderr replacement that writes lines to the log (and
    still to the original stream when there is one, e.g. running from source)."""

    def __init__(self, level, original):
        self._level = level
        self._original = original
        self._buffer = ""

    def write(self, text):
        if self._original:
            try:
                self._original.write(text)
            except Exception:
                pass
        self._buffer += text
        while "\n" in self._buffer:
            line, self._buffer = self._buffer.split("\n", 1)
            if line.strip():
                try:
                    logging.getLogger("tracker").log(self._level, line.rstrip())
                except Exception:
                    pass
        return len(text)

    def flush(self):
        if self._original:
            try:
                self._original.flush()
            except Exception:
                pass

    def isatty(self):
        return False


def setup_logging():
    """Starts the rotating log (512 KB x 3) and routes stdout/stderr and uncaught
    exceptions into it. Never raises: logging must not be able to stop the app."""
    global _log_handler
    if _log_handler is not None:
        return
    try:
        os.makedirs(LOG_DIR, exist_ok=True)
        handler = logging.handlers.RotatingFileHandler(LOG_FILE, maxBytes=512 * 1024, backupCount=3, encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        logger = logging.getLogger("tracker")
        logger.setLevel(logging.INFO)
        logger.addHandler(handler)
        logger.propagate = False
        _log_handler = handler
        sys.stdout = _LogStream(logging.INFO, sys.stdout)
        sys.stderr = _LogStream(logging.ERROR, sys.stderr)

        def _log_uncaught(exc_type, exc, tb):
            logger.error("Uncaught exception", exc_info=(exc_type, exc, tb))
        sys.excepthook = _log_uncaught
        threading.excepthook = lambda a: logger.error(
            "Uncaught exception in thread %s", getattr(a.thread, "name", "?"),
            exc_info=(a.exc_type, a.exc_value, a.exc_traceback))
        logger.info("---- DelCargo Tracker v%s starting (%s) ----", APP_VERSION, platform.platform())
    except Exception:
        pass


_SECRET_PATTERNS = (
    re.compile(r"agt_[A-Za-z0-9]+"),                      # agent setup token
    re.compile(r"(token|authorization)=[^&\s]+", re.I),   # query-string tokens in request URLs
)


def _redact_secrets(text):
    for pattern in _SECRET_PATTERNS:
        text = pattern.sub("[redacted]", text)
    return text


def read_log_tail(max_lines=40, max_chars=6000):
    """Last lines of the log for Run Diagnostics, with anything token-like
    redacted (the diagnostics row is readable from the portal)."""
    try:
        with open(LOG_FILE, "r", encoding="utf-8", errors="replace") as f:
            lines = f.readlines()[-max_lines:]
        return _redact_secrets("".join(lines))[-max_chars:]
    except Exception:
        return ""


SINGLE_INSTANCE_PORT = 47231  # local-only port: lock for older builds, plus the "show your window" channel below
SINGLE_INSTANCE_MUTEX = "Global\\DelCargoTrackerSingleInstance"  # Windows: machine-wide, so a second user session is blocked too
_single_instance_socket = None  # kept alive for the process lifetime so the OS never releases the port early
_single_instance_os_lock = None  # Windows mutex handle / open lock-file; same lifetime rule


def _acquire_os_instance_lock():
    """Native single-instance lock: a named mutex on Windows, an exclusive
    flock on a lock file elsewhere. The OS releases either the instant the
    process dies, however it dies. Returns False only when another instance
    definitely holds it; any unexpected error returns True (fail open — the
    port lock below still guards, and a lock bug must never stop the tracker
    from running at all)."""
    global _single_instance_os_lock
    try:
        if platform.system() == "Windows":
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.CreateMutexW.restype = ctypes.c_void_p
            k32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
            k32.CloseHandle.argtypes = [ctypes.c_void_p]
            handle = k32.CreateMutexW(None, False, SINGLE_INSTANCE_MUTEX)
            err = ctypes.get_last_error()
            if not handle:
                return err != 5  # ERROR_ACCESS_DENIED: another user's instance owns it
            if err == 183:  # ERROR_ALREADY_EXISTS
                k32.CloseHandle(handle)
                return False
            _single_instance_os_lock = handle
            return True
        import fcntl
        os.makedirs(APP_DIR, exist_ok=True)
        lock_file = open(os.path.join(APP_DIR, "instance.lock"), "w")
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            lock_file.close()
            return False
        _single_instance_os_lock = lock_file
        return True
    except Exception as e:
        print(f"[warn] Native instance lock unavailable, relying on the port lock: {e}")
        return True


def acquire_single_instance_lock():
    """Returns True if this is the only running instance (and claims the
    lock for the rest of the process's life). Returns False if another
    instance already holds it. Two layers, both must pass: the native OS
    lock above, and the loopback port (which older v24 builds also hold, so
    old and new builds still exclude each other)."""
    global _single_instance_socket
    if not _acquire_os_instance_lock():
        return False
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        # On Mac/Linux SO_REUSEADDR only lets us bind past lingering TIME_WAIT
        # leftovers (it still refuses while a live listener holds the port).
        # On Windows it would allow a SECOND live bind, so it stays off there —
        # Windows doesn't block binds on TIME_WAIT in the first place.
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0 if platform.system() == "Windows" else 1)
        s.bind(("127.0.0.1", SINGLE_INSTANCE_PORT))
        s.listen(5)
    except OSError:
        s.close()
        return False
    _single_instance_socket = s
    return True


def signal_existing_instance():
    """Asks the already-running instance to bring its window to the front.
    Returns True if it answered (v25+ only; an older build never replies, so
    the caller falls back to a popup)."""
    try:
        with socket.create_connection(("127.0.0.1", SINGLE_INSTANCE_PORT), timeout=1.5) as c:
            c.sendall(b"show\n")
            c.settimeout(1.5)
            return c.recv(8).startswith(b"ok")
    except OSError:
        return False


def start_single_instance_listener(on_show):
    """First instance only: answers "show" requests from a second launch.
    on_show is called from a background thread — hand it to the Tk thread."""
    sock = _single_instance_socket
    if sock is None:
        return

    def loop():
        while True:
            try:
                conn, _addr = sock.accept()
            except OSError:
                return
            try:
                conn.settimeout(1.0)
                if conn.recv(16).startswith(b"show"):
                    conn.sendall(b"ok")
                    on_show()
                    # Let the caller hang up first, so the lingering TIME_WAIT
                    # state lands on its side and not on our listening port.
                    conn.recv(1)
            except Exception:
                pass
            finally:
                conn.close()

    threading.Thread(target=loop, daemon=True).start()


# ─────────────────────────── local config storage ───────────────────────────

def load_config():
    if not os.path.exists(CONFIG_FILE):
        return None
    try:
        with open(CONFIG_FILE, "r") as f:
            return json.load(f)
    except Exception:
        return None


def save_config(cfg):
    os.makedirs(APP_DIR, exist_ok=True)
    with open(CONFIG_FILE, "w") as f:
        json.dump(cfg, f)


def clear_config():
    try:
        os.remove(CONFIG_FILE)
    except OSError:
        pass


# ───────────────────────────── autostart helpers ────────────────────────────

def _current_executable():
    """Path to launch on login. When frozen by PyInstaller, sys.executable
    is the standalone app itself; otherwise fall back to the python
    interpreter + this script (dev mode)."""
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}"'
    return f'"{sys.executable}" "{os.path.abspath(__file__)}"'


def set_autostart(enabled):
    system = platform.system()
    try:
        if system == "Windows":
            import winreg
            key_path = r"Software\Microsoft\Windows\CurrentVersion\Run"
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path, 0, winreg.KEY_SET_VALUE) as key:
                if enabled:
                    winreg.SetValueEx(key, "DelCargoTracker", 0, winreg.REG_SZ, _current_executable())
                else:
                    try:
                        winreg.DeleteValue(key, "DelCargoTracker")
                    except FileNotFoundError:
                        pass
        elif system == "Darwin":
            plist_path = os.path.join(
                os.path.expanduser("~"), "Library", "LaunchAgents", "com.delcargo.tracker.plist"
            )
            if enabled:
                exe = sys.executable if getattr(sys, "frozen", False) else sys.executable
                args = [exe] if getattr(sys, "frozen", False) else [exe, os.path.abspath(__file__)]
                arg_xml = "\n        ".join(f"<string>{a}</string>" for a in args)
                plist = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.delcargo.tracker</string>
    <key>ProgramArguments</key>
    <array>
        {arg_xml}
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
"""
                os.makedirs(os.path.dirname(plist_path), exist_ok=True)
                with open(plist_path, "w") as f:
                    f.write(plist)
                os.system(f'launchctl load "{plist_path}" >/dev/null 2>&1')
            else:
                os.system(f'launchctl unload "{plist_path}" >/dev/null 2>&1')
                try:
                    os.remove(plist_path)
                except OSError:
                    pass
        # Other platforms: no-op (Linux desktop-entry autostart intentionally
        # left out — this agent targets Windows/Mac employee machines).
    except Exception as e:
        print(f"[warn] Could not set autostart: {e}")


# ── PocketBase REST helpers ───────────────────────────────────────────────────
# PocketBase public (open-rule) collections need no auth header.
# All reads use filter params; upserts do GET-then-PATCH-or-POST.

PB_COLLECTION = "hr_delcargo_store"
JSON_HEADERS = {"Content-Type": "application/json"}

# One shared HTTP session for every PocketBase call: keeps connections alive,
# so each heartbeat/poll reuses an established TCP+TLS connection instead of
# paying a fresh handshake (CPU on Caddy + 0.2-0.6s of latency) every time.
# The long-lived realtime (SSE) stream and the GitHub update calls deliberately
# stay on plain `requests` — they don't benefit from pooling. Retries cover
# only failures to CONNECT (never a request that may have been received), so a
# POST can't be duplicated.
_http = requests.Session()
_http.mount("https://", requests.adapters.HTTPAdapter(
    pool_connections=2, pool_maxsize=8,
    max_retries=requests.adapters.Retry(total=2, connect=2, read=0, status=0, backoff_factor=0.2),
))
_http.mount("http://", requests.adapters.HTTPAdapter(pool_connections=2, pool_maxsize=8))


class _Backoff:
    """Exponential backoff with jitter for retry loops that talk to the server.
    After an outage every tracker used to retry on the same fixed 20/60s beat,
    hitting the recovering droplet all at once; this spreads them out and backs
    off further the longer the server stays down. reset() on any success."""

    def __init__(self, base_seconds, cap_seconds=300.0):
        self.base = float(base_seconds)
        self.cap = float(cap_seconds)
        self.failures = 0

    def next_delay(self):
        delay = min(self.cap, self.base * (2 ** self.failures))
        self.failures += 1
        return random.uniform(delay * 0.5, delay)

    def reset(self):
        self.failures = 0


def pb_get_kv(base_url, key):
    """Fetch a single key from hr_delcargo_store. Returns (record_id, value) or (None, None)."""
    url = f"{base_url}/api/collections/{PB_COLLECTION}/records"
    params = {"filter": f'(key="{key}")', "perPage": 1}
    resp = _http.get(url, params=params, timeout=15)
    resp.raise_for_status()
    items = resp.json().get("items", [])
    if not items:
        return None, None
    row = items[0]
    return row.get("id"), row.get("value")


def pb_set_kv(base_url, key, value):
    """Upsert a key/value pair in hr_delcargo_store."""
    record_id, _ = pb_get_kv(base_url, key)
    payload = json.dumps({"key": key, "value": value})
    if record_id:
        url = f"{base_url}/api/collections/{PB_COLLECTION}/records/{record_id}"
        resp = _http.patch(url, headers=JSON_HEADERS, data=payload, timeout=20)
    else:
        url = f"{base_url}/api/collections/{PB_COLLECTION}/records"
        resp = _http.post(url, headers=JSON_HEADERS, data=payload, timeout=20)
    resp.raise_for_status()


# ── hr_tracker_signals helpers (plan 027 Phase 4b) ───────────────────────────
# One row per employee (unique index on employee_email), 8 named json
# sub-fields — heartbeat, shift_stop_signal, quit_intent, ping, pong,
# stop_cmd, command, diagnostics — replacing the 8 separate hr_delcargo_store
# KV keys the "5-Signal Tracker Reliability System" used to write below.
# Mirrors pbGetTrackerSignal/pbSetTrackerSignal/pbClearTrackerSignal(Fields)
# in src/lib/hr/shared.ts on the portal side — same collection, same field
# names, so a payload built here round-trips through hrData.ts unchanged.
TRACKER_SIGNALS_COLLECTION = "hr_tracker_signals"


# Row ids never change for an employee's hr_tracker_signals row, so remember
# them: every heartbeat write used to look the row up again just to learn an id
# we already knew. Dropped (and re-fetched) if PocketBase ever 404s on it.
_TRACKER_SIGNAL_ROW_IDS = {}


def _tracker_signals_cache_key(base_url, employee_email):
    return (base_url, (employee_email or "").strip().lower())


def _tracker_signals_get_record(base_url, employee_email):
    """Fetch this employee's whole hr_tracker_signals row. Returns
    (record_id, record_dict) or (None, None) if they don't have one yet.
    Keyed on the collection's real "email" field (this collection
    pre-existed this migration with that name, not "employee_email" —
    confirmed via describeCollection before relying on it, same as the
    hr_notification_reads/hr_typing_indicators schema surprises earlier in
    plan 027)."""
    key = (employee_email or "").strip().lower()
    url = f"{base_url}/api/collections/{TRACKER_SIGNALS_COLLECTION}/records"
    params = {"filter": f'(email="{key}")', "perPage": 1}
    resp = _http.get(url, params=params, timeout=15)
    resp.raise_for_status()
    items = resp.json().get("items", [])
    if not items:
        _TRACKER_SIGNAL_ROW_IDS.pop(_tracker_signals_cache_key(base_url, employee_email), None)
        return None, None
    _TRACKER_SIGNAL_ROW_IDS[_tracker_signals_cache_key(base_url, employee_email)] = items[0].get("id")
    return items[0].get("id"), items[0]


def ensure_tracker_signals_row_id(base_url, employee_email):
    """Returns this employee's hr_tracker_signals row id, creating an empty row
    if they don't have one yet (the realtime subscription is scoped to the row
    id, so it must exist before we can subscribe). Returns None on any failure
    — callers fall back to the old collection-wide subscription."""
    key = (employee_email or "").strip().lower()
    if not key:
        return None
    cached = _TRACKER_SIGNAL_ROW_IDS.get(_tracker_signals_cache_key(base_url, key))
    if cached:
        return cached
    try:
        record_id, _ = _tracker_signals_get_record(base_url, key)
        if record_id:
            return record_id
        resp = _http.post(
            f"{base_url}/api/collections/{TRACKER_SIGNALS_COLLECTION}/records",
            headers=JSON_HEADERS, data=json.dumps({"email": key}), timeout=20,
        )
        if resp.ok:
            record_id = resp.json().get("id")
            if record_id:
                _TRACKER_SIGNAL_ROW_IDS[_tracker_signals_cache_key(base_url, key)] = record_id
                return record_id
        # Lost a race with the heartbeat creating the row (unique email index).
        record_id, _ = _tracker_signals_get_record(base_url, key)
        return record_id
    except Exception:
        return None


def get_tracker_signal_field(base_url, employee_email, field):
    """Reads one named sub-field off this employee's single
    hr_tracker_signals row. Returns None if there's no row yet, or the
    field is unset — same shape pb_get_kv's value half used to have."""
    _, record = _tracker_signals_get_record(base_url, employee_email)
    if not record:
        return None
    value = record.get(field)
    # PocketBase can hand json fields back as strings over plain REST too
    # (definitely over SSE — see _realtime_loop) — decode defensively.
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except Exception:
            return None
    return value


def set_tracker_signal_field(base_url, employee_email, field, value):
    """Upserts one named sub-field on this employee's hr_tracker_signals
    row, leaving every other field untouched — PocketBase's PATCH only
    writes the keys present in the payload, so this never clobbers a
    sibling signal (e.g. writing a fresh heartbeat can't wipe out a still-
    pending ping)."""
    key = (employee_email or "").strip().lower()
    cache_key = _tracker_signals_cache_key(base_url, employee_email)
    payload = json.dumps({"email": key, field: value})
    records_url = f"{base_url}/api/collections/{TRACKER_SIGNALS_COLLECTION}/records"

    record_id = _TRACKER_SIGNAL_ROW_IDS.get(cache_key)
    if record_id:
        resp = _http.patch(f"{records_url}/{record_id}", headers=JSON_HEADERS, data=payload, timeout=20)
        if resp.status_code != 404:
            resp.raise_for_status()
            return
        # Cached id is stale (row was deleted/recreated) — fall through to a fresh lookup.
        _TRACKER_SIGNAL_ROW_IDS.pop(cache_key, None)

    record_id, _ = _tracker_signals_get_record(base_url, employee_email)
    if record_id:
        resp = _http.patch(f"{records_url}/{record_id}", headers=JSON_HEADERS, data=payload, timeout=20)
    else:
        resp = _http.post(records_url, headers=JSON_HEADERS, data=payload, timeout=20)
        if resp.ok:
            created_id = resp.json().get("id")
            if created_id:
                _TRACKER_SIGNAL_ROW_IDS[cache_key] = created_id
    resp.raise_for_status()


def clear_tracker_signal_field(base_url, employee_email, field):
    """Nulls one named sub-field on this employee's row — does NOT delete
    the row itself, since sibling signals may still be live on it (this is
    the semantic change from the old clear_heartbeat, which used to delete
    the whole tracker_heartbeat_<email> KV row on quit)."""
    set_tracker_signal_field(base_url, employee_email, field, None)


def supabase_headers(anon_key):  # kept as alias so old configs don't break
    return JSON_HEADERS


def get_tracking_settings(base_url, _unused_key, agent_token):
    """Fetch this agent's tracking settings from the real hr_tracking_settings
    collection, filtered by this agent's token.

    Fixed 2026-08-18 — this used to read a KV row (hr_tracking_settings_prod_v1)
    from before the web app migrated tracking settings to a real PocketBase
    collection with a unique index on employeeEmail (see hrData.ts's
    getAllTrackingSettings/updateTrackingSettings and the migration notes on
    hr_tracking_settings). The web app stopped writing to that KV key
    entirely once the migration landed, so any agent whose setup code was
    generated (or regenerated) afterward could never find its own token
    there: get_tracking_settings always returned None, captureEnabled stayed
    false forever, and the agent reported "Setup token not recognized — ask
    HR/Admin to check your setup" even though HR/Admin's dashboard correctly
    showed tracking enabled the whole time — real screenshots simply never
    got taken. Same bug class check_active_shift right below already had
    fixed for hr_timesheets (see its own docstring); this one just never got
    the same treatment when tracking settings made the same move.
    """
    if not agent_token:
        return None
    url = f"{base_url}/api/collections/hr_tracking_settings/records"
    params = {"filter": f'(agentToken="{agent_token}")', "perPage": 1}
    resp = _http.get(url, params=params, timeout=15)
    resp.raise_for_status()
    items = resp.json().get("items", [])
    return items[0] if items else None


def check_active_shift(base_url, _unused_key, employee_email):
    """Checks the real hr_timesheets collection for an open shift for this
    employee. IMPORTANT: hr_timesheets has no literal "in_progress" status
    value — its fixed status enum is pending/approved/rejected only. An
    open shift is represented by clock_out still being empty (see
    TimesheetEntry's derived .status in src/lib/hrData.ts and
    Notes/SCHEMA_REFERENCE.md). This used to read a KV row
    (hr_timesheets_prod_v1) from before the PocketBase migration, which the
    web app no longer writes to — that was silently making the agent stay
    "Paused" forever regardless of actual shift status."""
    if not employee_email:
        return False
    url = f"{base_url}/api/collections/hr_timesheets/records"
    params = {"filter": '(clock_out="")', "perPage": 200}
    resp = _http.get(url, params=params, timeout=15)
    resp.raise_for_status()
    items = resp.json().get("items", [])
    # employee_id on hr_timesheets actually stores the employee's email
    # (matches employeeEmail convention used everywhere else in the app).
    return any((it.get("employee_id") or "").lower() == employee_email.lower() for it in items)


def _format_duration_between(start_iso, end_iso):
    """Mirrors formatDurationBetween() in src/lib/hrData.ts ("{h}h {m}m") so
    a shift auto-ended from here looks identical to one ended from the web
    app."""
    try:
        start = datetime.fromisoformat((start_iso or "").replace("Z", "+00:00"))
        end = datetime.fromisoformat((end_iso or "").replace("Z", "+00:00"))
        total_minutes = max(0, round((end - start).total_seconds() / 60))
        return f"{total_minutes // 60}h {total_minutes % 60}m"
    except Exception:
        return ""


def auto_clock_out(base_url, employee_email):
    """Ends (clocks out) this employee's currently open shift, if any —
    used when the tracker app is quit while tracking is required for an
    active shift, so a closed tracker can never leave a shift silently
    un-monitored. Mirrors hrActions.clockOut() in src/lib/hrData.ts."""
    if not employee_email:
        return False
    url = f"{base_url}/api/collections/hr_timesheets/records"
    # `~` (case-insensitive LIKE) instead of `=` — a plain exact-match filter
    # is case-SENSITIVE in PocketBase, so if this employee's hr_profiles
    # email (or an older hr_timesheets row) was ever stored mixed-case, this
    # would silently find nothing and never close their shift. Re-check
    # exactly (still case-insensitively) below to guard against a substring
    # false-match from the `~` filter.
    params = {"filter": f'(employee_id~"{employee_email}" && clock_out="")', "perPage": 10}
    resp = _http.get(url, params=params, timeout=15)
    resp.raise_for_status()
    items = [i for i in resp.json().get("items", []) if (i.get("employee_id") or "").lower() == employee_email.lower()]
    if not items:
        return False
    record = items[0]
    now_iso = datetime.now(timezone.utc).isoformat()
    patch_url = f"{base_url}/api/collections/hr_timesheets/records/{record['id']}"
    payload = {
        "clock_out": now_iso,
        "duration": _format_duration_between(record.get("clock_in"), now_iso),
    }
    resp = _http.patch(patch_url, headers=JSON_HEADERS, data=json.dumps(payload), timeout=20)
    resp.raise_for_status()
    return True


def notify_shift_auto_stopped(base_url, employee_email, reason="tracker_closed"):
    """Writes a one-shot "your shift was just auto-ended" signal the web
    dashboard polls for (see getShiftStopSignal in hrData.ts — the
    shift_stop_signal field on this employee's hr_tracker_signals row).
    Called right after a successful auto_clock_out() so the Employee
    dashboard — if it happens to be open in a browser somewhere — can pop up
    an explanation immediately, instead of the employee only finding out at
    their next login (see the existing shift_auto_stopped_* localStorage
    flag, which still covers the "wasn't looking at the dashboard right
    now" case)."""
    if not employee_email:
        return
    try:
        set_tracker_signal_field(base_url, employee_email, "shift_stop_signal", {
            "employeeEmail": employee_email,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "reason": reason,
        })
    except Exception as e:
        print(f"[warn] Writing shift-stop signal failed: {e}")


# ─────────────────────── connection heartbeat / single-device claim ─────────
#
# Lets the web dashboard show a live "app is connected" indicator, and makes
# connecting from a second computer automatically supersede the first one —
# without needing a real backend. Each employee's heartbeat now lives in the
# `heartbeat` field of their single hr_tracker_signals row (plan 027 Phase
# 4b — previously its own tracker_heartbeat_<slug> hr_delcargo_store KV row).
# Whichever device most recently WROTE its deviceId into this field is the
# "claimed" device; every other device that later notices a mismatch treats
# itself as superseded and stops.

def get_device_label():
    try:
        return platform.node() or "Unknown device"
    except Exception:
        return "Unknown device"


def tray_location_hint():
    """OS-specific instructions for finding the app again after closing the
    window — this is the #1 "I closed it, how do I get it back" question."""
    system = platform.system()
    if system == "Windows":
        return "Look for its icon in the system tray near the clock (bottom-right) — click the ^ arrow there if it's hidden — and click it to reopen."
    if system == "Darwin":
        # pystray (and its menu-bar icon) is disabled on macOS — see the
        # Darwin guard around the pystray import — so there is no menu bar
        # icon to point to. The app instead behaves like a normal Mac app:
        # closing its window leaves it running with a Dock icon.
        return "Look for its icon in the Dock and click it to reopen — closing the window just hides it, it's still running in the background."
    return "Look for its icon in your system tray and click it to reopen."


def get_heartbeat(base_url, _unused_key, employee_email):
    return get_tracker_signal_field(base_url, employee_email, "heartbeat")


def upsert_heartbeat(base_url, _unused_key, employee_email, device_id, device_label, connected_at=None, capture_health=None):
    """Claims (or refreshes) this device's heartbeat row.

    capture_health (optional dict) carries the anti-exploit fields added
    alongside the lock-screen detector: lastCaptureAt, lastCaptureError,
    isLocked, consecutiveCaptureFailures, captureEnabled. Without these,
    "Connected" on the web dashboard only ever meant "the agent process is
    running and can reach the server" — it said nothing about whether
    screenshots were actually being captured, which is exactly what let a
    locked/permission-revoked machine look identical to a genuinely working
    one. See TrackingView.tsx / hrData.ts's getCaptureHealth for how the
    dashboard now surfaces this."""
    now = datetime.now(timezone.utc).isoformat()
    value = {
        "employeeEmail": employee_email,
        "deviceId": device_id,
        "deviceLabel": device_label,
        "connectedAt": connected_at or now,
        "lastSeenAt": now,
        # Included so the web dashboard can show an "update available" prompt
        # when the employee's installed build is older than TRACKER_MIN_VERSION
        # (see trackerSetup.ts / employee/tracker/page.tsx).
        "agentVersion": APP_VERSION,
    }
    if capture_health:
        value.update(capture_health)
    set_tracker_signal_field(base_url, employee_email, "heartbeat", value)


def clear_heartbeat(base_url, employee_email):
    """Nulls this employee's heartbeat field (does NOT delete their whole
    hr_tracker_signals row — sibling signals may still be live on it; this
    is the semantic change from the old KV-row version, which deleted the
    entire tracker_heartbeat_<slug> row) when the app quits. Without this,
    the web dashboard's "is the tracker connected" checks — including the
    Start Shift gate on the Employee dashboard (see isHeartbeatLive/
    hrData.ts) — would keep reporting the agent as connected for up to
    TRACKER_HEARTBEAT_STALE_MS (3 minutes) after it was actually closed,
    since nothing had told the server it went away."""
    clear_tracker_signal_field(base_url, employee_email, "heartbeat")


# ── 5-Signal Tracker Reliability System ──────────────────────────────────────
# Each signal below is now a named sub-field (quit_intent, ping, pong,
# stop_cmd, command, diagnostics) on this employee's single
# hr_tracker_signals row (plan 027 Phase 4b) instead of its own
# hr_delcargo_store KV key — see get_tracker_signal_field/
# set_tracker_signal_field/clear_tracker_signal_field above.

def write_quit_intent(base_url, employee_email):
    """Signal 2: Writes an explicit 'I am deliberately quitting' signal to
    PocketBase. The web portal checks this key to distinguish a deliberate
    quit (clock out immediately) from a server blip (wait grace period).
    Retried up to 3 times with 3s spacing because the server may be slow
    or timing out right at the moment the employee quits the app."""
    payload = {
        "employeeEmail": employee_email,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    for attempt in range(3):
        try:
            set_tracker_signal_field(base_url, employee_email, "quit_intent", payload)
            return True
        except Exception as e:
            if attempt < 2:
                print(f"[info] write_quit_intent attempt {attempt + 1} failed, retrying: {e}")
                time.sleep(3)
            else:
                print(f"[warn] write_quit_intent failed after 3 attempts: {e}")
    return False


def write_pong(base_url, employee_email, request_id, missing=None):
    """Signal 4: Writes the pong response to a portal ping.
    Called when the realtime SSE loop detects a ping on this employee's
    hr_tracker_signals row. The requestId from the ping is echoed back so
    the portal can validate it."""
    payload = {
        "employeeEmail": employee_email,
        "requestId": request_id,
        "respondedAt": datetime.now(timezone.utc).isoformat(),
        # Live, so Start Shift can refuse right now rather than trust an older heartbeat.
        "missingPermissions": list(missing or []),
    }
    try:
        set_tracker_signal_field(base_url, employee_email, "pong", payload)
    except Exception as e:
        print(f"[warn] write_pong failed: {e}")


def clear_stop_cmd(base_url, employee_email):
    """Signal 5 cleanup: Nulls the stop_cmd field after the tracker has
    acted on it, so it does not re-trigger on the next poll cycle."""
    try:
        clear_tracker_signal_field(base_url, employee_email, "stop_cmd")
    except Exception as e:
        print(f"[warn] clear_stop_cmd failed: {e}")


def clear_command(base_url, employee_email):
    """Signal 6 cleanup: Nulls the command field after the tracker has acted
    on it, so a stale command doesn't re-fire on reconnect/next SSE replay."""
    try:
        clear_tracker_signal_field(base_url, employee_email, "command")
    except Exception as e:
        print(f"[warn] clear_command failed: {e}")


def write_diagnostics(base_url, employee_email, state_snapshot, cfg):
    """Signal 7: Writes a point-in-time health snapshot in response to a
    'diagnostics' command (Signal 6). state_snapshot is this agent's own
    self.state dict (read under state_lock by the caller before this is
    invoked from a background thread) — reusing exactly what the dashboard
    UI already shows rather than a second, possibly-diverging code path."""
    payload = {
        "employeeEmail": employee_email,
        "respondedAt": datetime.now(timezone.utc).isoformat(),
        "appVersion": APP_VERSION,
        "platform": platform.system(),
        "deviceLabel": get_device_label(),
        "connected": bool(state_snapshot.get("connected")),
        "connectionStatus": state_snapshot.get("connection_status"),
        "enabled": bool(state_snapshot.get("enabled")),
        "enabledByHr": bool(state_snapshot.get("enabled_by_hr")),
        "shiftActive": bool(state_snapshot.get("shift_active")),
        "isLocked": bool(state_snapshot.get("is_locked")),
        "lastError": _current_error(state_snapshot),
        "lastErrorAt": state_snapshot.get("capture_error_at"),
        "errorHistory": list(state_snapshot.get("error_history") or []),
        "lastCaptureAt": state_snapshot.get("last_capture"),
        "missingPermissions": missing_permissions(),
        "consecutiveCaptureFailures": state_snapshot.get("consecutive_capture_failures"),
        "intervalMinutes": state_snapshot.get("interval"),
        "autostart": bool((cfg or {}).get("autostart")),
        "updateAvailableVersion": state_snapshot.get("update_available_version"),
        "logTail": read_log_tail(),
    }
    try:
        set_tracker_signal_field(base_url, employee_email, "diagnostics", payload)
    except Exception as e:
        print(f"[warn] write_diagnostics failed: {e}")

# ─────────────────────────────────────────────────────────────────────────────

def _is_windows_locked() -> bool:
    """Detects a locked Windows workstation (or any secure-desktop state —
    UAC prompt, Ctrl+Alt+Del screen) with no new dependency: when the
    session is locked, Winlogon switches the *input* desktop to a secure
    desktop that a normal user-mode process cannot open. OpenInputDesktop
    returns NULL in that case and only then — this is the standard,
    documented Win32 technique for this check (no admin rights needed)."""
    try:
        user32 = ctypes.windll.user32
        DESKTOP_SWITCHDESKTOP = 0x0100
        h = user32.OpenInputDesktop(0, False, DESKTOP_SWITCHDESKTOP)
        if not h:
            return True
        user32.CloseDesktop(h)
        return False
    except Exception:
        return False  # can't tell — don't false-flag a fine session as locked


def _is_macos_locked() -> bool:
    """Detects a locked macOS session via `ioreg` + plistlib — both are
    standard-library/OS-builtin, no pyobjc/Quartz dependency needed. The
    CGSSessionScreenIsLocked key in the Root ioreg node is the same signal
    the OS itself uses; it's 1/True while the lock screen is up."""
    try:
        raw = subprocess.check_output(
            ["ioreg", "-n", "Root", "-d1", "-a"], timeout=5,
        )
        plist = plistlib.loads(raw)
        return bool(plist.get("CGSSessionScreenIsLocked", 0))
    except Exception:
        return False  # can't tell — don't false-flag a fine session as locked


def _is_session_locked() -> bool:
    """True when the current desktop session is locked (Windows) or the
    screen is locked (macOS) — used to skip screenshot capture instead of
    silently uploading a lock-screen image and letting HR believe the
    employee is actively working. Always False on platforms we don't have
    a specific check for (rather than guessing)."""
    system = platform.system()
    if system == "Windows":
        return _is_windows_locked()
    if system == "Darwin":
        return _is_macos_locked()
    return False


class _LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.c_uint), ("dwTime", ctypes.c_uint)]


def _get_windows_idle_seconds():
    """Seconds since the last input of ANY kind (mouse move/click OR
    keypress) system-wide, via the same Win32 API Windows itself uses to
    decide when to trigger the screensaver/lock. This is what lets someone
    typing for minutes at a stretch (no mouse movement at all) correctly
    count as active — the previous mouse-position-only check would have
    flagged that as idle. Returns None if the call fails (caller falls back
    to mouse-position diffing)."""
    try:
        lii = _LASTINPUTINFO()
        lii.cbSize = ctypes.sizeof(_LASTINPUTINFO)
        if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(lii)):
            return None
        millis_since_boot = ctypes.windll.kernel32.GetTickCount()
        idle_millis = millis_since_boot - lii.dwTime
        if idle_millis < 0:
            idle_millis += 2 ** 32  # GetTickCount wraps every ~49.7 days
        return idle_millis / 1000.0
    except Exception:
        return None


# Loaded lazily/once — ctypes.CDLL against the system CoreGraphics
# framework directly (same "no pyobjc dependency" style as
# _get_macos_idle_seconds's ioreg approach below) so this PyInstaller build
# never needs to bundle pyobjc just for two permission calls.
_cg_framework = None


def _cg():
    global _cg_framework
    if _cg_framework is None:
        try:
            _cg_framework = ctypes.CDLL(
                "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"
            )
            _cg_framework.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
            _cg_framework.CGRequestScreenCaptureAccess.restype = ctypes.c_bool
        except Exception:
            _cg_framework = False  # sentinel: "tried and failed", don't retry
    return _cg_framework or None


def _macos_has_screen_recording_access():
    """Deterministic yes/no via CGPreflightScreenCaptureAccess (public
    CoreGraphics API since macOS 10.15) — does NOT prompt, just reports the
    current TCC state for this exact process/binary. Returns None if the
    check itself is unavailable (very old macOS, or the framework call
    failed to load) so callers know to fall back to the old pixel-based
    heuristic instead of trusting a wrong answer.

    Why this exists (2026-09-04): without Screen Recording permission,
    macOS does not reliably hand back a solid black frame the way the
    older black-frame heuristic assumed — depending on macOS version it can
    instead silently return a real, non-black capture of ONLY the desktop
    picture/wallpaper layer, with every actual app window excluded from
    the composite. That frame passes _is_black_frame() clean (it has real
    pixel variation) and gets uploaded as if it were a normal, healthy
    screenshot — exactly the "just the bare desktop, no windows" symptom
    reported in production. The old heuristic can't distinguish "genuinely
    all windows are minimized" from "permission is missing and windows are
    being redacted", so it isn't a substitute for actually asking the OS."""
    cg = _cg()
    if cg is None:
        return None
    try:
        return bool(cg.CGPreflightScreenCaptureAccess())
    except Exception:
        return None


def _macos_request_screen_capture_access():
    """Calls CGRequestScreenCaptureAccess — the real API for surfacing this
    app under System Settings > Privacy & Security > Screen Recording and
    triggering the system prompt the first time. Replaces the old
    `screencapture -x -c` subprocess trick (request_mac_permissions()
    below), which registered *screencapture*'s own permission, not
    reliably this app's. No-ops harmlessly if already granted or already
    denied (denied requires the user to flip it in System Settings — no
    API can re-prompt after an explicit deny)."""
    cg = _cg()
    if cg is None:
        return
    try:
        cg.CGRequestScreenCaptureAccess()
    except Exception:
        pass


_ax_framework = None


def _macos_has_accessibility_access():
    """AXIsProcessTrusted: whether macOS lets this app use the Accessibility APIs. Does not prompt. None when the check is unavailable."""
    global _ax_framework
    if _ax_framework is None:
        try:
            _ax_framework = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
            _ax_framework.AXIsProcessTrusted.restype = ctypes.c_bool
        except Exception:
            _ax_framework = False
    if not _ax_framework:
        return None
    try:
        return bool(_ax_framework.AXIsProcessTrusted())
    except Exception:
        return None


def missing_permissions():
    """Ids of every OS permission this app can detect as not granted right now ([] when all is well, or when this OS has no such
    permission or cannot say). Reported in the heartbeat and the ping reply. This list only REPORTS: which ids actually stop a shift
    from starting is decided by the web dashboard (NON_BLOCKING_TRACKER_PERMISSIONS in core/timesheets.ts), so that choice can change
    with a web deploy and no new tracker build. Today the tracker truly needs only Screen Recording; Accessibility is reported too."""
    missing = []
    if platform.system() == "Darwin":
        if _macos_has_screen_recording_access() is False:
            missing.append("screen_recording")
        if _macos_has_accessibility_access() is False:
            missing.append("accessibility")
    return missing


def _get_macos_idle_seconds():
    """Seconds since the last HID (mouse OR keyboard) event, via `ioreg`'s
    IOHIDSystem "HIDIdleTime" (nanoseconds) — the same system-wide idle
    signal macOS itself uses for display sleep/screensaver timing. No
    pyobjc/Quartz dependency needed, same approach as _is_macos_locked
    above. Returns None if unavailable (caller falls back to mouse-position
    diffing, same as before this existed)."""
    try:
        raw = subprocess.check_output(
            ["ioreg", "-c", "IOHIDSystem"], timeout=5,
        ).decode("utf-8", "ignore")
        for line in raw.splitlines():
            if "HIDIdleTime" in line:
                ns_str = line.split("=")[-1].strip()
                return int(ns_str) / 1e9
        return None
    except Exception:
        return None


def _get_system_idle_seconds():
    """Dispatches to the platform-specific system-wide idle check above.
    Returns None on platforms without one (or on failure) so callers know
    to fall back to mouse-position diffing rather than silently treating
    keyboard-only activity as idle."""
    system = platform.system()
    if system == "Windows":
        return _get_windows_idle_seconds()
    if system == "Darwin":
        return _get_macos_idle_seconds()
    return None


_last_monitor_count = 1  # monitors in the most recent mss capture — widens the size cap below


def _grab_with_mss():
    """Captures the full virtual desktop (every monitor, correctly offset)
    via mss's native per-OS APIs (Windows Desktop Duplication / GDI,
    depending on mss version) rather than pyautogui.screenshot()'s PIL
    ImageGrab path. Returns a Pillow Image, or None if mss isn't installed
    or the capture fails for any reason — callers fall back to pyautogui.
    """
    global _last_monitor_count
    if mss is None:
        return None
    try:
        with mss.mss() as sct:
            _last_monitor_count = max(1, len(sct.monitors) - 1)
            # monitors[0] is the union of every monitor (the whole virtual
            # desktop) — monitors[1:] would be individual screens.
            raw = sct.grab(sct.monitors[0])
            return Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
    except Exception as e:
        print(f"[warn] mss capture failed, falling back to pyautogui: {e}")
        return None


def _is_black_frame(img, grid=8) -> bool:
    """Cheap black-frame detector: samples an 8x8 grid of pixels rather than
    scanning every pixel of a possibly-4K image on every single capture
    tick. Windows can hand back a solid #000000 frame from either capture
    path when DWM/hardware-accelerated content (Chrome, Slack, video calls)
    is on screen and the OS momentarily refuses to composite it for
    capture — this catches that so the tick re-tries with the other engine
    instead of silently uploading a useless black screenshot."""
    try:
        w, h = img.size
        if w == 0 or h == 0:
            return True
        step_x, step_y = max(1, w // grid), max(1, h // grid)
        px = img.convert("RGB").load()
        for y in range(0, h, step_y):
            for x in range(0, w, step_x):
                if any(c > 8 for c in px[x, y]):
                    return False
        return True
    except Exception:
        return False  # can't tell — don't discard a possibly-fine frame


def capture_and_encode():
    """Captures a screenshot, resizes/compresses it, and returns raw WebP
    bytes plus its final width/height (no base64 — uploaded as a real file,
    see upload_screenshot). WebP at this quality/method settings is
    noticeably smaller than JPEG at a visually equivalent quality — cuts
    storage/bandwidth per screenshot without a visible quality loss.

    Tries mss first (see _grab_with_mss), then falls back to
    pyautogui.screenshot() (PIL's legacy GDI BitBlt path) if mss isn't
    available or came back solid black — and vice versa: if mss's frame
    itself comes back black, the pyautogui fallback is tried before giving
    up, since the two engines fail on different content for different
    reasons and rarely fail on the same frame at the same time."""
    img = _grab_with_mss()
    if img is None or _is_black_frame(img):
        fallback = pyautogui.screenshot()
        if img is None or not _is_black_frame(fallback):
            img = fallback

    # Both engines can independently return a solid black frame instead of
    # raising when macOS Screen Recording permission has not been granted
    # to this app (mss and pyautogui/ImageGrab both fail *silently* that
    # way on macOS — there is no exception to catch). The cross-engine
    # fallback above only rescues the transient Windows DWM black-frame
    # case (see mss/agent_gui.py note in requirements.txt); if the frame is
    # STILL black after trying both engines, that is not transient, and
    # previously this function returned it anyway — capture_and_encode()
    # had no final check, so a genuinely blocked Mac would upload an
    # endless stream of black screenshots while its heartbeat kept
    # reporting healthy capture-health, identical to a real, working
    # tracker. Raise instead, so the caller's existing except-block (see
    # _worker_loop's capture tick) records this as a real capture failure:
    # it lands in lastCaptureError, which the web dashboard already
    # surfaces (getCaptureHealth in hrData.ts treats any non-null
    # lastCaptureError as 'failing'), and in this app's own status card via
    # self.state["last_error"] (see _tick, which renders it into detail_var).
    # Deterministic check FIRST on macOS — see _macos_has_screen_recording_access's
    # docstring for why the black-frame heuristic below can't be trusted
    # alone here: a missing-permission capture on macOS is often a real,
    # non-black image of just the desktop picture with every window
    # excluded, not a black frame, so this must run regardless of what the
    # captured pixels look like.
    if platform.system() == "Darwin" and _macos_has_screen_recording_access() is False:
        raise RuntimeError(
            "Screen capture blocked - macOS Screen Recording permission "
            "not granted. Open System Settings > Privacy & Security > "
            "Screen Recording, enable DelCargo Tracker, then restart it."
        )

    if _is_black_frame(img):
        if platform.system() == "Darwin":
            raise RuntimeError(
                "Screen capture blocked - macOS Screen Recording permission "
                "not granted. Open System Settings > Privacy & Security > "
                "Screen Recording, enable DelCargo Tracker, then restart it."
            )
        raise RuntimeError("Screen capture returned a black frame from both capture engines")

    w, h = img.size
    # The capture is every monitor side by side. Capping that union at one
    # screen's width (1280px) shrank each monitor of a 2-3 screen setup to an
    # unreadable 430-640px, so allow one screen-width per monitor (up to 3) and
    # trade a little quality to keep multi-monitor files from ballooning.
    monitors = min(max(_last_monitor_count, 1), 3)
    max_width = MAX_WIDTH * monitors
    quality = WEBP_QUALITY if monitors == 1 else max(65, WEBP_QUALITY - 10)
    if w > max_width:
        new_h = int(h * (max_width / w))
        img = img.resize((max_width, new_h), Image.LANCZOS)
        w, h = max_width, new_h
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="WEBP", quality=quality, method=6)
    return buf.getvalue(), w, h


def upload_screenshot(base_url, employee_email, webp_bytes, width, height, device_id=None, device_label=None, agent_token=None, captured_at=None):
    """Uploads a screenshot as a real file into the hr_screenshots collection
    (multipart/form-data) — replaces the old approach of embedding a base64
    data URL inside a JSON row in hr_delcargo_store. See
    migration_data/create_screenshots_collection.py for the collection
    schema (mimeTypes there must include image/webp)."""
    timestamp = captured_at or datetime.now(timezone.utc).isoformat()
    filename = f"scr_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}.webp"
    url = f"{base_url}/api/collections/hr_screenshots/records"
    data = {
        "employee_email": employee_email or "",
        "captured_at": timestamp,
        "width": str(width),
        "height": str(height),
    }
    if device_id:
        data["device_id"] = device_id
    if device_label:
        data["device_label"] = device_label
    if agent_token:
        data["agent_token"] = agent_token
    files = {"image": (filename, webp_bytes, "image/webp")}
    resp = _http.post(url, data=data, files=files, timeout=30)
    resp.raise_for_status()
    return timestamp


def upload_screenshot_with_retry(base_url, employee_email, webp_bytes, width, height,
                                  device_id=None, device_label=None, agent_token=None,
                                  max_attempts=3, stop_event=None, captured_at=None):
    """Wraps upload_screenshot() with a small bounded retry for transient
    network failures (timeouts, momentary connection resets) — a single
    dropped upload previously meant losing that entire capture until the
    next full interval, sometimes minutes away. Deliberately capped at
    max_attempts (not unbounded) and jittered per staggered_screenshot_plan
    (2s + 0.5–2.0s per retry) so a batch of employees all hitting a slow
    moment on the server retry at slightly different times instead of
    re-synchronizing into a second thundering herd. Bails out early (no
    further retries) if stop_event is set, so a quit/reconnect isn't held
    up waiting out a retry that no longer matters."""
    last_error = None
    for attempt in range(max_attempts):
        try:
            return upload_screenshot(
                base_url, employee_email, webp_bytes, width, height,
                device_id=device_id, device_label=device_label, agent_token=agent_token, captured_at=captured_at,
            )
        except Exception as e:
            last_error = e
            if attempt < max_attempts - 1 and not (stop_event and stop_event.is_set()):
                delay = 2.0 + random.uniform(0.5, 2.0)
                if stop_event:
                    stop_event.wait(delay)
                else:
                    time.sleep(delay)
    raise last_error


def upload_inactivity(base_url, employee_email, start_dt, end_dt, device_id=None, device_label=None, agent_token=None):
    """Uploads one completed mouse-inactivity interval (>= 3 minutes with no
    cursor movement) into the hr_inactivity_logs collection — see
    migration_data/create_inactivity_logs_collection.py for the schema."""
    duration_seconds = int((end_dt - start_dt).total_seconds())
    url = f"{base_url}/api/collections/hr_inactivity_logs/records"
    data = {
        "employee_email": employee_email or "",
        "start_at": start_dt.isoformat(),
        "end_at": end_dt.isoformat(),
        "duration_seconds": str(duration_seconds),
    }
    if device_id:
        data["device_id"] = device_id
    if device_label:
        data["device_label"] = device_label
    if agent_token:
        data["agent_token"] = agent_token
    resp = _http.post(url, headers=JSON_HEADERS, data=json.dumps(data), timeout=20)
    resp.raise_for_status()


# ── Parked screenshots (added v31) ──────────────────────────────────────────
# A screenshot whose upload failed on every retry used to be thrown away, so a short outage cost a screenshot for good.
# It is now kept on disk (a .webp plus a small .json with its capture time) and sent, with its ORIGINAL capture time, as
# soon as an upload works again. Capped, so a long outage can't fill the disk: the oldest are dropped first. Deleted
# from disk the moment they are delivered. The agent token is never written to disk.
PENDING_SCREENSHOT_DIR = os.path.join(APP_DIR, "pending_screenshots")
PENDING_SCREENSHOT_MAX = 20
PENDING_SCREENSHOT_MAX_AGE_SECONDS = 6 * 3600  # a screenshot older than a long shift is no longer worth sending
_pending_screenshots_lock = threading.Lock()


def _pending_screenshot_names():
    try:
        return sorted(n[:-5] for n in os.listdir(PENDING_SCREENSHOT_DIR) if n.endswith(".json"))
    except Exception:
        return []


def _drop_pending_screenshot(name):
    for ext in (".json", ".webp"):
        try:
            os.remove(os.path.join(PENDING_SCREENSHOT_DIR, name + ext))
        except Exception:
            pass


def _reconcile_pending_screenshots():
    """Removes picture files that have no details file next to them (a write cut short by a quit or update), so they cannot pile up past
    the cap. Call with the lock held."""
    try:
        names = set(_pending_screenshot_names())
        for n in os.listdir(PENDING_SCREENSHOT_DIR):
            if n.endswith(".webp") and n[:-5] not in names:
                _drop_pending_screenshot(n[:-5])
    except Exception:
        pass


def park_screenshot(employee_email, webp_bytes, width, height, captured_at, device_id=None, device_label=None, server_url=None):
    """Keeps a screenshot that could not be uploaded. Returns True if it was saved. `server_url` is stored with it so it can only ever
    be sent back to the same server and employee."""
    name = None
    try:
        with _pending_screenshots_lock:
            os.makedirs(PENDING_SCREENSHOT_DIR, exist_ok=True)
            _reconcile_pending_screenshots()
            name = f"{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
            with open(os.path.join(PENDING_SCREENSHOT_DIR, name + ".webp"), "wb") as f:
                f.write(webp_bytes)
            with open(os.path.join(PENDING_SCREENSHOT_DIR, name + ".json"), "w", encoding="utf-8") as f:
                json.dump({"email": employee_email, "server": (server_url or "").rstrip("/"), "width": width, "height": height,
                           "captured_at": captured_at, "device_id": device_id, "device_label": device_label}, f)
            for old in _pending_screenshot_names()[:-PENDING_SCREENSHOT_MAX]:
                _drop_pending_screenshot(old)
        return True
    except Exception as e:
        if name:
            _drop_pending_screenshot(name)  # never leave half a pair behind
        print(f"[warn] Couldn't save a screenshot for later: {e}")
        return False


def flush_pending_screenshots(cfg, employee_email, limit=5):
    """Sends parked screenshots (oldest first, at most `limit` per call so a backlog never holds the worker up). Stops at the
    first failure, since the server is probably unreachable again. Returns how many were delivered. Skips quietly if another call is
    already flushing."""
    if not _pending_screenshots_lock.acquire(blocking=False):
        return 0
    sent = 0
    try:
        _reconcile_pending_screenshots()
        server = (cfg.get("url") or "").rstrip("/")
        for name in _pending_screenshot_names():
            if sent >= limit:
                break
            try:
                with open(os.path.join(PENDING_SCREENSHOT_DIR, name + ".json"), "r", encoding="utf-8") as f:
                    meta = json.load(f)
                captured = datetime.fromisoformat(meta["captured_at"])
            except Exception:
                _drop_pending_screenshot(name)  # unreadable: nothing to send
                continue
            # Expired ones go first, whoever they belong to, so another account's leftovers cannot sit on disk forever.
            if (datetime.now(timezone.utc) - captured).total_seconds() > PENDING_SCREENSHOT_MAX_AGE_SECONDS:
                _drop_pending_screenshot(name)
                continue
            # Only ever sent back to the same employee on the same server (a changed token for the same pair is fine).
            if (meta.get("email") or "").strip().lower() != (employee_email or "").strip().lower() or (meta.get("server") or "") != server:
                continue
            try:
                with open(os.path.join(PENDING_SCREENSHOT_DIR, name + ".webp"), "rb") as f:
                    data = f.read()
                upload_screenshot(cfg["url"], employee_email, data, meta.get("width"), meta.get("height"),
                                  device_id=meta.get("device_id"), device_label=meta.get("device_label"),
                                  agent_token=cfg.get("token"), captured_at=meta["captured_at"])
            except FileNotFoundError:
                _drop_pending_screenshot(name)
                continue
            except Exception:
                break
            _drop_pending_screenshot(name)
            sent += 1
    finally:
        _pending_screenshots_lock.release()
    return sent


# ── Reliable inactivity-log delivery (added v25) ────────────────────────────
# Inactivity logs feed the web app's absence decisions, and a single failed POST
# used to lose one for good. Uploads now retry in the background (never blocking
# the mouse-polling loop) and, if the server stays unreachable, are parked in a
# small file on disk and sent later. The agent token is never written to that
# file — it's re-read from the live config at send time.
PENDING_INACTIVITY_FILE = os.path.join(APP_DIR, "pending_inactivity.json")
PENDING_INACTIVITY_MAX = 100
_pending_inactivity_lock = threading.Lock()


def _load_pending_inactivity():
    try:
        with open(PENDING_INACTIVITY_FILE, "r", encoding="utf-8") as f:
            items = json.load(f)
        return items if isinstance(items, list) else []
    except Exception:
        return []


def _save_pending_inactivity(items):
    try:
        os.makedirs(APP_DIR, exist_ok=True)
        tmp = PENDING_INACTIVITY_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(items[-PENDING_INACTIVITY_MAX:], f)
        os.replace(tmp, PENDING_INACTIVITY_FILE)
    except Exception as e:
        print(f"[warn] Couldn't save pending inactivity logs: {e}")


def flush_pending_inactivity(cfg, employee_email):
    """Sends any parked inactivity logs; keeps the ones that still fail."""
    with _pending_inactivity_lock:
        items = _load_pending_inactivity()
        if not items:
            return
        remaining = []
        for item in items:
            try:
                upload_inactivity(
                    cfg["url"], employee_email,
                    datetime.fromisoformat(item["start"]), datetime.fromisoformat(item["end"]),
                    device_id=item.get("device_id"), device_label=item.get("device_label"),
                    agent_token=cfg.get("token"),
                )
            except Exception:
                remaining.append(item)
        _save_pending_inactivity(remaining)


def upload_inactivity_reliably(cfg, employee_email, start_dt, end_dt, max_attempts=3):
    """Uploads one inactivity interval with bounded, jittered retries; parks it
    on disk if every attempt fails. Meant to run on a background thread.
    Returns True if it was delivered."""
    for attempt in range(max_attempts):
        try:
            upload_inactivity(
                cfg["url"], employee_email, start_dt, end_dt,
                device_id=cfg.get("device_id"), device_label=cfg.get("device_label"),
                agent_token=cfg.get("token"),
            )
            flush_pending_inactivity(cfg, employee_email)  # server is reachable — drain anything parked earlier
            return True
        except Exception as e:
            if attempt < max_attempts - 1:
                time.sleep(2.0 + random.uniform(0.5, 2.0) * (attempt + 1))
            else:
                print(f"[warn] Inactivity log upload failed after {max_attempts} attempts, parked for later: {e}")
    with _pending_inactivity_lock:
        items = _load_pending_inactivity()
        items.append({
            "start": start_dt.isoformat(), "end": end_dt.isoformat(),
            "device_id": cfg.get("device_id"), "device_label": cfg.get("device_label"),
        })
        _save_pending_inactivity(items)
    return False


def submit_inactivity(cfg, employee_email, start_dt, end_dt):
    """Fire-and-forget wrapper used by the inactivity loop."""
    threading.Thread(
        target=upload_inactivity_reliably, args=(cfg, employee_email, start_dt, end_dt), daemon=True,
    ).start()


SHIFT_SEEN_GRACE_SECONDS = 180  # a shift the agent last saw open longer ago than this is not trusted (the server could not be reached)


def clip_idle_to_shift(start, end, shift_since, shift_seen_at):
    """The part of an idle stretch that sits inside the shift, as far as this agent knows it: from when it saw the shift open to
    the last time it saw it still open (plus a short grace). Returns (start, end), or None when none of the stretch was in the
    shift. Idle time before a shift began, or after it ended while the server could not be reached, is never reported."""
    if shift_since is None or shift_seen_at is None:
        return (start, end)
    lo = max(start, shift_since)
    hi = min(end, shift_seen_at + timedelta(seconds=SHIFT_SEEN_GRACE_SECONDS))
    return (lo, hi) if hi > lo else None


def end_shift_for_inactivity(base_url, employee_email):
    """Ends the open shift (and tells the web dashboard through the shift-stop signal) once an idle stretch reaches
    AUTO_ABSENT_INACTIVITY_SECONDS. That is all the tracker does about it: the stretch itself is reported to the inactivity log
    first (see _inactivity_loop), and the absence is made from that log by the web app's own check, the one place that decides
    absences. The tracker never creates an absence or an absence notice, so the two can never disagree."""
    try:
        auto_clock_out(base_url, employee_email)
    except Exception as e:
        print(f"[warn] auto_clock_out (inactivity) failed: {e}")
    try:
        notify_shift_auto_stopped(base_url, employee_email, reason="inactivity_absence")
    except Exception as e:
        print(f"[warn] notify_shift_auto_stopped (inactivity) failed: {e}")


# ─────────────────────────────── tray icon image ─────────────────────────────

def _app_icon_path():
    """Locates the brand icon next to this script in dev mode, or bundled
    alongside the frozen executable in a packaged build (see the
    --add-data flag in build_windows.bat / build_mac.sh)."""
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    path = os.path.join(base, "icon.png")
    return path if os.path.exists(path) else None


_ICON_SOURCE = None  # lazily loaded, cached Pillow Image of icon.png


def build_tray_image(status_mode):
    """Uses the real DelCargo brand mark (icon.png) for the tray icon with a
    status-colored status dot indicator:
      - 'active' (Green): Tracking is active during an ongoing shift
      - 'paused' (Amber): HR enabled tracking, waiting for employee to clock in
      - 'off' / False (Gray): Tracking disabled
    Falls back to a drawn monitor glyph if icon asset isn't present."""
    global _ICON_SOURCE
    size = 64
    icon_path = _app_icon_path()

    # Resolve status mode string
    if isinstance(status_mode, bool):
        mode = "active" if status_mode else "off"
    else:
        mode = str(status_mode or "off").lower()

    # Determine status dot RGBA color
    if mode == "active":
        dot_color = (16, 185, 129, 255)   # emerald green
    elif mode == "paused":
        dot_color = (245, 158, 11, 255)   # amber yellow
    else:
        dot_color = (148, 163, 184, 255)  # slate gray

    if icon_path:
        if _ICON_SOURCE is None:
            _ICON_SOURCE = Image.open(icon_path).convert("RGBA")
        img = _ICON_SOURCE.resize((size, size), Image.LANCZOS).copy()
        if mode == "off":
            gray = Image.new("RGBA", img.size, (100, 116, 139, 255))
            img = Image.blend(img.convert("RGBA"), gray, 0.35)
        d = ImageDraw.Draw(img)
        d.ellipse([42, 2, 62, 22], fill=dot_color, outline=(255, 255, 255, 255), width=2)
        return img

    # Fallback: simple monitor glyph drawn in-memory
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    monitor_color = (234, 88, 12, 255) if mode != "off" else (100, 116, 139, 255)
    d.rounded_rectangle([8, 12, 56, 42], radius=5, outline=monitor_color, width=5)
    d.rectangle([26, 46, 38, 52], fill=monitor_color)
    d.rectangle([18, 52, 46, 56], fill=monitor_color)
    d.ellipse([40, 4, 60, 24], fill=dot_color, outline=(255, 255, 255, 255), width=1)
    return img


# ─────────────────────────────── auto-update ─────────────────────────────────

def _parse_version(v: str):
    """"1.4" -> (1, 4); "2" -> (2,); used for both APP_VERSION and whatever
    tag GitHub reports, so "1.10" correctly compares as newer than "1.9"
    (a plain string/float compare would get that backwards)."""
    return tuple(int(part) for part in v.strip().split("."))


def check_for_update():
    """Pings GitHub's "latest release" API and returns the new version
    string (e.g. "1.5") if one is available, or None if already up to
    date, or if the check failed/couldn't be interpreted for any reason
    (offline, GitHub rate-limited or down, tag doesn't match the expected
    "tracker-agent-vX.Y" format, etc.). Must never raise — a broken update
    check should never be able to stop the app from starting normally."""
    try:
        resp = requests.get(
            GITHUB_LATEST_RELEASE_API,
            timeout=6,
            headers={"Accept": "application/vnd.github+json"},
        )
        resp.raise_for_status()
        tag = resp.json().get("tag_name", "") or ""
        m = re.match(r"tracker-agent-v([\d.]+)$", tag.strip())
        if not m:
            return None
        latest_str = m.group(1)
        return latest_str if _parse_version(latest_str) > _parse_version(APP_VERSION) else None
    except Exception as e:
        print(f"[info] Update check skipped: {e}")
        return None


def _download_with_progress(url, dest_path, on_progress=None):
    """Streams url to dest_path, calling on_progress(downloaded_bytes,
    total_bytes_or_None) after each chunk so the caller can drive a
    progress bar. total is None when the server doesn't send a
    Content-Length header — callers should fall back to an indeterminate
    display in that case."""
    resp = requests.get(url, stream=True, timeout=30)
    resp.raise_for_status()
    total = resp.headers.get("Content-Length")
    total = int(total) if total else None
    downloaded = 0
    with open(dest_path, "wb") as f:
        for chunk in resp.iter_content(chunk_size=256 * 1024):
            if not chunk:
                continue
            f.write(chunk)
            downloaded += len(chunk)
            if on_progress:
                on_progress(downloaded, total)
    return downloaded, total


def _perform_update(root, latest_version):
    """Downloads and (on Windows) launches the new installer, quitting this
    process afterward so the installer can freely overwrite the running
    app's files. macOS gets a safer, more manual hand-off: auto-replacing a
    running unsigned .app bundle from within itself is fragile (Gatekeeper
    quarantine flags, the OS refusing to overwrite an open executable, a
    half-replaced bundle if anything goes wrong), so instead this downloads
    the zip, reveals it in Finder, and tells the person exactly what to do."""
    system = platform.system()
    if system not in ("Windows", "Darwin"):
        # No packaged build for this platform (e.g. Linux) — just point them
        # at the releases page instead of trying to guess a download.
        webbrowser.open(GITHUB_RELEASES_PAGE)
        return

    url = GITHUB_WINDOWS_INSTALLER_URL if system == "Windows" else _mac_zip_url()
    filename = "DelCargo_Tracker_Setup.exe" if system == "Windows" else "DelCargo-Tracker-Mac.zip"
    # macOS installers/downloads conventionally land in ~/Downloads, where
    # someone would expect to find one; Windows just needs any scratch
    # space since the installer is launched programmatically, not found by
    # hand — the system temp dir is the right place for that.
    dest_dir = os.path.join(os.path.expanduser("~"), "Downloads") if system == "Darwin" else tempfile.gettempdir()
    if not os.path.isdir(dest_dir):
        dest_dir = tempfile.gettempdir()
    dest_path = os.path.join(dest_dir, filename)

    progress_win = tk.Toplevel(root)
    progress_win.title(APP_NAME)
    progress_win.geometry("340x130")
    progress_win.resizable(False, False)
    progress_win.configure(bg=BG)
    progress_win.transient(root)
    progress_win.grab_set()
    tk.Label(progress_win, text=f"Downloading update (v{latest_version})…",
             bg=BG, fg=INK, font=(FONT, 10, "bold")).pack(pady=(22, 10))
    pbar = ttk.Progressbar(progress_win, length=280, mode="determinate")
    pbar.pack()
    status_var = tk.StringVar(value="Starting download…")
    tk.Label(progress_win, textvariable=status_var, bg=BG, fg=MUTED, font=(FONT, 9)).pack(pady=(8, 0))
    progress_win.update()

    def on_progress(downloaded, total):
        if total:
            pbar["value"] = (downloaded / total) * 100
            status_var.set(f"{downloaded // 1024} KB / {total // 1024} KB")
        else:
            # No Content-Length from the server — show something moving
            # rather than a bar stuck at 0 the whole time.
            pbar["mode"] = "indeterminate"
            pbar.step(5)
            status_var.set(f"{downloaded // 1024} KB downloaded…")
        progress_win.update_idletasks()

    try:
        _download_with_progress(url, dest_path, on_progress)
    except Exception as e:
        progress_win.destroy()
        messagebox.showerror(
            APP_NAME,
            f"Update download failed: {_short_error(e)}\n\n"
            "You can download it manually from the GitHub Releases page instead.",
            parent=root,
        )
        webbrowser.open(GITHUB_RELEASES_PAGE)
        return

    progress_win.destroy()

    if system == "Windows":
        try:
            subprocess.Popen([dest_path, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], close_fds=True)
        except Exception as e:
            messagebox.showerror(
                APP_NAME,
                f"Couldn't launch the installer automatically: {_short_error(e)}\n\n"
                f"Open it yourself from:\n{dest_path}",
                parent=root,
            )
            return
        # Let the installer take over — it needs this process to fully exit
        # before it can overwrite the currently-running executable.
        sys.exit(0)
    else:  # Darwin
        try:
            subprocess.run(["open", "-R", dest_path], check=False)
        except Exception:
            pass  # Non-critical — the instructions below still name the exact path.
        messagebox.showinfo(
            APP_NAME,
            f"Update downloaded to:\n{dest_path}\n\n"
            "Quit this app, unzip it, then drag the new \"DelCargo Tracker\" app "
            "into your Applications folder, replacing the old one.",
            parent=root,
        )


# ── Self-restart (added v25) ────────────────────────────────────────────────
# Used by HR's remote "Restart Tracker" action. The new process is told to wait
# for this one to exit before it claims the single-instance lock, so the two
# never overlap. Like an update, a restart never clocks anyone out.
WAIT_FOR_PID_ARG = "--wait-for-pid"


def _wait_for_pid_exit(pid, timeout_seconds=30):
    """Blocks until process `pid` has exited (or the timeout passes)."""
    try:
        if platform.system() == "Windows":
            SYNCHRONIZE = 0x00100000
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(SYNCHRONIZE, False, int(pid))
            if handle:
                kernel32.WaitForSingleObject(handle, int(timeout_seconds * 1000))
                kernel32.CloseHandle(handle)
            return
        deadline = time.monotonic() + timeout_seconds
        while time.monotonic() < deadline:
            try:
                os.kill(int(pid), 0)
            except (ProcessLookupError, PermissionError):
                return
            time.sleep(0.25)
    except Exception as e:
        print(f"[warn] Waiting for the previous instance failed: {e}")


def relaunch_self():
    """Starts a fresh copy of this packaged app that waits for us to exit.
    Returns True if it was started (the caller must then exit right away);
    False when not running as a packaged build or the platform isn't supported."""
    if not getattr(sys, "frozen", False):
        return False
    try:
        if platform.system() == "Windows":
            flags = getattr(subprocess, "DETACHED_PROCESS", 0x8) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200)
            # PYINSTALLER_RESET_ENVIRONMENT stops the child from reusing this
            # process's temp extraction dir, which is deleted when we exit.
            env = dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT="1")
            subprocess.Popen([sys.executable, WAIT_FOR_PID_ARG, str(os.getpid())],
                             env=env, close_fds=True, creationflags=flags)
            return True
        if platform.system() == "Darwin":
            bundle = os.path.abspath(sys.executable)
            while bundle and not bundle.endswith(".app"):
                parent = os.path.dirname(bundle)
                if parent == bundle:
                    return False
                bundle = parent
            if not bundle.endswith(".app"):
                return False
            subprocess.Popen(["open", "-n", "-a", bundle, "--args", WAIT_FOR_PID_ARG, str(os.getpid())],
                             start_new_session=True, close_fds=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
    except Exception as e:
        print(f"[warn] Couldn't relaunch: {e}")
    return False


# ── Background auto-update (added v25) ──────────────────────────────────────
# While the app is running it quietly checks for a newer release, downloads it
# in the background, and once the download is complete shows a restart prompt
# that can't be dismissed (it also restarts on its own when the countdown ends).
# Restarting applies the update — on Windows the silent installer replaces the
# app and relaunches it. Never clocks the employee out: an active shift stays
# open on the server and the relaunched tracker simply resumes it.
UPDATE_CHECK_INTERVAL_SECONDS = 60 * 60          # unauthenticated GitHub API: stay far under 60 req/h per IP
UPDATE_FIRST_CHECK_DELAY_SECONDS = (120, 300)    # let startup settle, and stagger machines
INSTALLER_ABORT_WINDOW_SECONDS = 8                # an installer that exits within this did not update anything
UPDATE_RESTART_DEADLINE_SECONDS = 5 * 60         # forced restart countdown once the update is staged


def _verify_sha256(file_path, checksum_url):
    """Checks a downloaded update against the SHA-256 the release workflow
    publishes next to it. Fails CLOSED: if the checksum can't be fetched or
    doesn't match, the update is rejected (and retried on the next pass)."""
    resp = requests.get(checksum_url, timeout=20)
    resp.raise_for_status()
    expected = (resp.text.strip().split() or [""])[0].lower()
    if len(expected) != 64:
        raise IOError("release has no usable SHA-256 checksum")
    digest = hashlib.sha256()
    with open(file_path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise IOError("downloaded update does not match its published SHA-256")


def stage_update_download(latest_version):
    """Downloads the installer for this platform into the temp dir with no UI.
    Returns the staged file's path, or None if nothing was staged (unsupported
    platform, download failed or incomplete, or a previous Mac install attempt
    for this version failed). Never raises. The file only gets its final name
    after the whole download is verified, so a half-written file is never
    mistaken for a ready update."""
    try:
        system = platform.system()
        if system == "Windows":
            url, stem, ext = GITHUB_WINDOWS_INSTALLER_URL, "DelCargo_Tracker_Setup", ".exe"
        elif system == "Darwin":
            # The staged file is named after the download itself, so an Intel update and an Apple Silicon one can never be mistaken for each other.
            url = _mac_zip_url()
            stem, ext = os.path.splitext(url.rsplit("/", 1)[-1])
        else:
            return None
        tmp = tempfile.gettempdir()
        if os.path.exists(os.path.join(tmp, f"delcargo_update_failed_v{latest_version}")):
            return None  # the Mac helper couldn't swap the app for this version — don't loop on it
        final_path = os.path.join(tmp, f"{stem}_v{latest_version}{ext}")
        if os.path.exists(final_path):
            return final_path  # already downloaded and verified on an earlier pass
        part_path = final_path + ".part"
        try:
            downloaded, total = _download_with_progress(url, part_path)
            if downloaded < 1024 * 1024 or (total is not None and downloaded != total):
                raise IOError(f"incomplete download ({downloaded} of {total} bytes)")
            _verify_sha256(part_path, url + ".sha256")
            os.replace(part_path, final_path)
            return final_path
        except Exception:
            try:
                os.remove(part_path)
            except OSError:
                pass
            raise
    except Exception as e:
        print(f"[info] Background update download failed, will retry later: {e}")
        return None


def launch_staged_update(staged_path, version):
    """Starts the platform's installer/updater for an already-downloaded
    update. Returns True if it was launched — the caller must then exit right
    away so the installer can replace this process's files. Returns False if
    this platform/install can't be updated automatically."""
    system = platform.system()
    try:
        if system == "Windows":
            # Detached so the installer's own taskkill of the old process tree
            # can't take the installer down with it.
            flags = getattr(subprocess, "DETACHED_PROCESS", 0x8) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200)
            installer = subprocess.Popen(
                [staged_path, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"],
                close_fds=True, creationflags=flags,
            )
            # An installer that is really replacing us closes this app itself within moments. One that quits straight away did nothing
            # (for example it judged this version current), so this app must NOT close: the caller then tells the person.
            try:
                installer.wait(timeout=INSTALLER_ABORT_WINDOW_SECONDS)
            except subprocess.TimeoutExpired:
                return True
            return False
        if system == "Darwin" and getattr(sys, "frozen", False):
            app_bundle = os.path.abspath(sys.executable)
            while app_bundle and not app_bundle.endswith(".app"):
                parent = os.path.dirname(app_bundle)
                if parent == app_bundle:
                    return False
                app_bundle = parent
            if not app_bundle.endswith(".app"):
                return False
            version_marker = os.path.join(tempfile.gettempdir(), f"delcargo_update_failed_v{version}")
            q = shlex.quote
            # Runs after this process exits: swap the app bundle for the new
            # one (keeping the old copy until the swap succeeds), then reopen.
            script = "\n".join([
                "#!/bin/sh",
                f"while kill -0 {os.getpid()} 2>/dev/null; do sleep 0.5; done",
                'TMP=$(mktemp -d) || exit 1',
                f'fail() {{ touch {q(version_marker)}; [ -d {q(app_bundle + ".old")} ] && [ ! -d {q(app_bundle)} ] && mv {q(app_bundle + ".old")} {q(app_bundle)}; open {q(app_bundle)}; exit 1; }}',
                f'/usr/bin/ditto -x -k {q(staged_path)} "$TMP" || fail',
                'NEW=$(find "$TMP" -maxdepth 2 -name "*.app" | head -1)',
                '[ -d "$NEW" ] || fail',
                f'rm -rf {q(app_bundle + ".old")}',
                f'mv {q(app_bundle)} {q(app_bundle + ".old")} || fail',
                f'mv "$NEW" {q(app_bundle)} || fail',
                f'xattr -dr com.apple.quarantine {q(app_bundle)} 2>/dev/null',
                f'rm -rf {q(app_bundle + ".old")} "$TMP"',
                f'open {q(app_bundle)}',
            ]) + "\n"
            script_path = os.path.join(tempfile.gettempdir(), "delcargo_apply_update.sh")
            with open(script_path, "w") as f:
                f.write(script)
            os.chmod(script_path, 0o700)
            subprocess.Popen(["/bin/sh", script_path], start_new_session=True, close_fds=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
    except Exception as e:
        print(f"[warn] Couldn't launch the staged update: {e}")
    return False


def _check_and_prompt_update():
    """Runs before anything else in main() — see the module-level flow at
    the bottom of this file. Uses its own short-lived, hidden root so it
    doesn't depend on (or delay) the real TrackerApp/dashboard window.

    Two tiers:
      1. Hard floor (MIN_SUPPORTED_VERSION) — this build is old enough to be
         considered broken/unsupported. No Yes/No choice: download (or send
         the person to the releases page) and exit. Does not depend on
         check_for_update() succeeding, since "can't reach GitHub right now"
         is not a reason to keep running a known-broken build.
      2. Soft/optional — a newer build exists but this one is still
         supported. Dismissible, same as before.
    """
    latest = check_for_update()

    if _parse_version(APP_VERSION) < _parse_version(MIN_SUPPORTED_VERSION):
        root = tk.Tk()
        root.withdraw()
        target = latest or MIN_SUPPORTED_VERSION
        messagebox.showwarning(
            APP_NAME,
            f"This DelCargo Tracker build (v{APP_VERSION}) is too old to keep "
            f"running — v{target} or newer is required.\n\n"
            "The update will download now; the app will close until it's "
            "reinstalled.",
            parent=root,
        )
        if latest:
            _perform_update(root, latest)
        else:
            # Couldn't confirm the actual latest version (offline/GitHub
            # unreachable) — still refuse to continue on a known-broken
            # build, just without an auto-download to point at.
            webbrowser.open(GITHUB_RELEASES_PAGE)
            messagebox.showerror(
                APP_NAME,
                "Couldn't reach the update server just now. Please install the "
                "latest DelCargo Tracker from the page that just opened — "
                "this build can no longer be used.",
                parent=root,
            )
        root.destroy()
        sys.exit(1)  # Hard stop — never fall through into running the old build.

    if latest is None:
        return
    root = tk.Tk()
    root.withdraw()
    proceed = messagebox.askyesno(
        APP_NAME,
        f"A new version of {APP_NAME} is available — you have v{APP_VERSION}, "
        f"v{latest} is out.\n\nUpdate now?",
        parent=root,
    )
    if proceed:
        _perform_update(root, latest)
    root.destroy()


# ───────────────────────────────── main app ──────────────────────────────────

class TrackerApp:
    def __init__(self, root, initial_warning=None):
        self.root = root
        self.root.title(APP_NAME)
        self.root.geometry("440x740")
        # Height is resizable (width isn't, to preserve the designed layout)
        # as a safety net alongside _short_error() above: if the status
        # card's content ever ends up taller than the window for any reason
        # not covered by that truncation, the window itself can grow instead
        # of silently clipping the action buttons below the visible,
        # unpressable area — which is exactly what happened with a fixed,
        # non-resizable window before this.
        self.root.resizable(True, True)
        self.root.minsize(380, 520)
        self.root.configure(bg=BG)
        self.root.protocol("WM_DELETE_WINDOW", self.on_close)
        self._set_window_icon()

        # Standard Mac app hooks — needed now that pystray (and its own
        # menu-bar reopen/quit handling) is disabled on Darwin. Without
        # these, clicking the Dock icon after the window is hidden
        # (see hide_window/on_close) would do nothing, and Cmd+Q / the
        # app menu's "Quit DelCargo Tracker" item would bypass quit_app()'s
        # clean-shutdown logic (auto-ending an active tracked shift,
        # clearing the heartbeat) entirely. Harmless no-op on Windows —
        # createcommand with these Tk/Mac-only virtual event names simply
        # isn't invoked there.
        if platform.system() == "Darwin":
            try:
                self.root.createcommand('tk::mac::ReopenApplication', self.show_window)
                self.root.createcommand('tk::mac::Quit', self.quit_app)
            except Exception:
                pass

        # Canvas-based vertical scrolling container for dynamic responsiveness across screen resolutions
        self.main_canvas = tk.Canvas(self.root, bg=BG, highlightthickness=0, bd=0)
        self.scrollbar = ttk.Scrollbar(self.root, orient="vertical", command=self.main_canvas.yview)
        self.scroll_content = tk.Frame(self.main_canvas, bg=BG)

        self.scroll_win = self.main_canvas.create_window((0, 0), window=self.scroll_content, anchor="nw")
        self.main_canvas.configure(yscrollcommand=self.scrollbar.set)

        self.scroll_content.bind("<Configure>", self._on_scroll_configure)
        self.main_canvas.bind("<Configure>", self._on_canvas_resize)
        
        # Mousewheel scroll binding for macOS & Windows
        self.root.bind_all("<MouseWheel>", self._on_mousewheel)
        self.root.bind_all("<Button-4>", self._on_mousewheel)
        self.root.bind_all("<Button-5>", self._on_mousewheel)

        self.main_canvas.pack(side="left", fill="both", expand=True)
        self.scrollbar.pack(side="right", fill="y")

        self.cfg = load_config()
        self.state_lock = threading.Lock()
        self.state = {
            "connected": self.cfg is not None,
            "enabled": False,
            "employee_email": (self.cfg or {}).get("employee_email", ""),
            "interval": None,
            "last_capture": None,
            # Seeded from request_mac_permissions()'s same-launch check (see
            # main()) so a Mac employee whose Screen Recording/Accessibility
            # permission is missing sees a status message immediately, not
            # only after the first capture tick fails (which is also caught
            # separately, and authoritatively, by capture_and_encode()'s
            # black-frame check).
            "last_error": initial_warning,
            # True while macOS says this app may not record the screen. Kept apart from last_error on purpose: every
            # successful settings poll clears last_error, which used to wipe this warning and leave the card showing a
            # green "Tracking Active" while no screenshot could be taken. Re-read from the OS on every UI tick, so it clears
            # by itself the moment the permission really takes effect.
            "permission_blocked": False,
            "connection_status": "unknown",  # "connected" | "disconnected" | "superseded"
            "superseded_device": None,
            "heartbeat_error": None,
            "is_locked": False,
            "consecutive_capture_failures": 0,
        }
        self.stop_event = threading.Event()
        self.worker = None
        self.inactivity_worker = None
        self.realtime_worker = None
        self.heartbeat_worker = None
        # Set by the realtime subscription (see _realtime_loop) the instant
        # this employee's hr_timesheets row changes on the web dashboard —
        # lets _worker_loop's between-capture sleep wake up and re-check
        # shift/tracking status immediately instead of waiting out the rest
        # of SETTINGS_POLL_SECONDS. Purely a latency optimization: if the
        # realtime channel never connects (e.g. blocked by a firewall), the
        # regular poll in _worker_loop still catches every change on its own
        # within SETTINGS_POLL_SECONDS, same as before this existed.
        self.wake_event = threading.Event()
        self.tray_icon = None
        # Set when we should (re)claim the device slot on the worker loop's
        # next pass: a brand new connect, an upgrade from an older install
        # that never had a device_id, or a manual "Reconnect" click.
        self.force_claim_next = False

        if self.cfg and not self.cfg.get("device_id"):
            self.cfg["device_id"] = uuid.uuid4().hex
            self.cfg["device_label"] = get_device_label()
            save_config(self.cfg)
            self.force_claim_next = True

        self._build_style()
        if self.cfg:
            self._build_dashboard()
            self._start_worker()
        else:
            self._build_setup_screen()

        if pystray:
            self._start_tray()

        # Background auto-update: independent of the tracking worker's own
        # stop_event (which is swapped on every reconnect).
        self._update_prompted = False
        self._update_lock = threading.Lock()  # the hourly pass and a forced one never download at the same time
        threading.Thread(target=self._update_loop, daemon=True).start()

        self.root.after(500, self._tick)

    # ── Background auto-update (see stage_update_download above) ───────────
    def _update_loop(self):
        """Quietly checks for a newer release, downloads it, then hands off to
        the main thread for the forced-restart prompt. Runs for the life of the
        process; every step swallows its own errors."""
        time.sleep(random.uniform(*UPDATE_FIRST_CHECK_DELAY_SECONDS))
        while True:
            try:
                self._check_and_stage_update()
            except Exception as e:
                print(f"[info] Background update check failed: {e}")
            time.sleep(UPDATE_CHECK_INTERVAL_SECONDS + random.uniform(0, 300))

    def _check_and_stage_update(self):
        """One update pass, used by the hourly loop and by HR's "Force Update": look for a newer release, download and verify it, then
        show the restart prompt. Returns (latest_version_or_None, prompt_started). Does nothing while a prompt is already showing."""
        if not self._update_lock.acquire(blocking=False):
            return None, False  # another pass is already downloading
        try:
            if self._update_prompted:
                return None, False
            latest = check_for_update()
            if not latest:
                return None, False
            staged = stage_update_download(latest)
            if not staged:
                return latest, False
            self._update_prompted = True
            self.root.after(0, lambda v=latest, f=staged: self._show_forced_update_dialog(v, f))
            return latest, True
        finally:
            self._update_lock.release()

    def _show_forced_update_dialog(self, version, staged_path):
        """Mandatory restart prompt: no close button, always on top, and it
        restarts into the new version by itself when the countdown ends.
        Sized by its own content, never a fixed pixel size: on a Windows screen
        scaled to 125-150% the text grows but a fixed window does not, which
        cut the text and the button off."""
        win = tk.Toplevel(self.root)
        win.title(APP_NAME)
        win.resizable(False, False)
        win.configure(bg=BG)
        win.attributes("-topmost", True)
        win.protocol("WM_DELETE_WINDOW", lambda: None)  # can't be dismissed
        body = tk.Frame(win, bg=BG, padx=32, pady=24)
        body.pack(fill="both", expand=True)
        tk.Label(body, text="Update ready", bg=BG, fg=INK, font=(FONT, 13, "bold")).pack(pady=(0, 8))
        tk.Label(
            body,
            text=f"DelCargo Tracker v{version} has been downloaded.\n"
                 "Restart now to apply it — your shift keeps running.",
            bg=BG, fg=MUTED, font=(FONT, 10), justify="center", wraplength=380,
        ).pack()
        remaining = [UPDATE_RESTART_DEADLINE_SECONDS]
        countdown = tk.StringVar()
        tk.Label(body, textvariable=countdown, bg=BG, fg=INK, font=(FONT, 9)).pack(pady=(12, 12))
        applied = [False]

        def restart():
            if applied[0]:
                return  # a double click, or the countdown ending at the same moment, must not start the installer twice
            applied[0] = True
            win.destroy()
            self._apply_staged_update(version, staged_path)

        tk.Button(
            body, text="Restart & Update", command=restart, bg=ACCENT, fg="white",
            activebackground=ACCENT_HOVER, activeforeground="white", relief="flat",
            font=(FONT, 10, "bold"), padx=18, pady=6, cursor="hand2",
        ).pack()

        def tick():
            if not win.winfo_exists():
                return
            if remaining[0] <= 0:
                restart()
                return
            m, sec = divmod(remaining[0], 60)
            countdown.set(f"Restarting automatically in {m}:{sec:02d}")
            remaining[0] -= 1
            win.after(1000, tick)

        tick()
        win.update_idletasks()  # the window now knows how big its content needs to be: centre that size on the screen
        x = max(0, (win.winfo_screenwidth() - win.winfo_reqwidth()) // 2)
        y = max(0, (win.winfo_screenheight() - win.winfo_reqheight()) // 3)
        win.geometry(f"+{x}+{y}")
        win.lift()
        win.focus_force()
        try:
            win.grab_set()
        except Exception:
            pass

    def _apply_staged_update(self, version, staged_path):
        """Hands the staged installer the baton and exits. Deliberately does NOT
        clock the employee out or clear their heartbeat: the shift stays open on
        the server and the relaunched tracker picks it straight back up."""
        if not launch_staged_update(staged_path, version):
            # Couldn't apply automatically (e.g. a Mac copy not running from an
            # .app) — fall back to the manual instructions and try again later.
            self._update_prompted = False
            try:
                if platform.system() == "Darwin":
                    subprocess.run(["open", "-R", staged_path], check=False)
                messagebox.showinfo(
                    APP_NAME,
                    f"DelCargo Tracker v{version} was downloaded to:\n{staged_path}\n\n"
                    "Quit this app and install it to finish updating.",
                )
            except Exception:
                pass
            return
        self.stop_event.set()
        os._exit(0)

    def _on_scroll_configure(self, _evt=None):
        self.main_canvas.configure(scrollregion=self.main_canvas.bbox("all"))

    def _on_canvas_resize(self, evt):
        self.main_canvas.itemconfig(self.scroll_win, width=evt.width)

    def _on_mousewheel(self, evt):
        if platform.system() == "Darwin":
            self.main_canvas.yview_scroll(int(-1 * (evt.delta)), "units")
        else:
            self.main_canvas.yview_scroll(int(-1 * (evt.delta / 120)), "units")

    # ---------- window icon ----------

    def _set_window_icon(self):
        """Sets the title-bar/taskbar icon from icon.png (see
        generate_icons.py). Uses iconphoto (cross-platform, works from a
        PNG) rather than iconbitmap, which on Windows only accepts .ico.
        No-ops quietly if the icon hasn't been generated yet."""
        icon_path = _app_icon_path()
        if not icon_path:
            return
        try:
            self._icon_image = tk.PhotoImage(file=icon_path)  # kept on self: must outlive this call
            self.root.iconphoto(True, self._icon_image)
        except Exception:
            pass  # Non-critical — app still runs fine without a window icon.

    # ---------- styling ----------

    def _build_style(self):
        style = ttk.Style()
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure("Accent.TButton", background=ACCENT, foreground="white", font=(FONT, 10, "bold"), padding=8)
        style.map("Accent.TButton", background=[("active", ACCENT_HOVER)])
        style.configure("Muted.TButton", padding=8, font=(FONT, 10))
        style.configure("TFrame", background=BG)
        style.configure("TLabel", background=BG, foreground=INK, font=(FONT, 10))
        style.configure("Title.TLabel", background=BG, foreground=INK, font=(FONT, 16, "bold"))
        style.configure("Muted.TLabel", background=BG, foreground=MUTED, font=(FONT, 9))
        style.configure("TCheckbutton", background=BG, foreground=INK, font=(FONT, 9, "bold"))
        style.configure("Card.TCheckbutton", background=CARD_BG, foreground=INK, font=(FONT, 9, "bold"))
        style.map("Card.TCheckbutton", background=[("active", CARD_BG)])
        # ttk.Checkbutton doesn't accept -wraplength as a constructor kwarg
        # (unlike tk.Label) — it has to be set on the style instead, or Tcl
        # raises "unknown option -wraplength". Used for the consent
        # checkbox's longer text on the setup screen.
        style.configure("Wrap.Card.TCheckbutton", background=CARD_BG, foreground=INK, font=(FONT, 9, "bold"), wraplength=340)
        style.map("Wrap.Card.TCheckbutton", background=[("active", CARD_BG)])

    def _brand_header(self, parent, subtitle=None):
        """Wordmark header matching the web dashboard's "DelCargo HR" mark
        (Sidebar.tsx: bold, orange-600, no icon) — kept text-only here too
        so the desktop app and web app read as the same brand, not a
        different logo bolted on."""
        row = tk.Frame(parent, bg=BG)
        row.pack(fill="x", anchor="w")
        tk.Label(row, text="DelCargo", font=(FONT, 17, "bold"), bg=BG, fg=INK).pack(side="left")
        tk.Label(row, text=" Tracker", font=(FONT, 17, "bold"), bg=BG, fg=ACCENT).pack(side="left")
        # Always-visible build version, so an employee (or whoever's helping
        # them troubleshoot over a call/screenshot) never has to go digging
        # for it — there's no Help/About menu. HR/Admin and the employee can
        # also see this same number on the web dashboard (it's the same
        # APP_VERSION reported via the agentVersion heartbeat field).
        tk.Label(row, text=f"v{APP_VERSION}", font=(FONT, 8, "bold"), bg=BG, fg=MUTED).pack(side="right")
        if subtitle:
            tk.Label(parent, text=subtitle, font=(FONT, 9), bg=BG, fg=MUTED,
                     wraplength=340, justify="left").pack(anchor="w", pady=(2, 0))

    # ---------- setup screen ----------

    def _build_setup_screen(self):
        for w in self.scroll_content.winfo_children():
            w.destroy()
        frame = tk.Frame(self.scroll_content, bg=BG, padx=20, pady=20)
        frame.pack(fill="both", expand=True)

        self._brand_header(frame, "Paste the one-time setup code your HR/Admin gave you (Screen Tracking → Setup Agent).")

        setup_card = Card(frame, padding=16)
        setup_card.pack(fill="x", pady=(18, 6))
        card_body = setup_card.inner

        tk.Label(card_body, text="SETUP CODE", font=(FONT, 8, "bold"), bg=CARD_BG, fg=MUTED).pack(anchor="w", pady=(0, 6))
        self.code_var = tk.StringVar()
        # bg/fg/insertbackground must be set explicitly — a plain tk.Text
        # left to its defaults renders with a black background on macOS
        # (confirmed from a real screenshot: a solid black box where every
        # other input-like element in the app is white/light, since this is
        # the only tk.Text/Entry widget anywhere in this file — everything
        # else is a Label/Button that already gets its color from CARD_BG/
        # INK). Windows' Tk defaults happened to look fine unstyled, which
        # is how this went unnoticed until testing on Mac.
        entry = tk.Text(card_body, height=5, width=40, wrap="word", font=("Consolas", 9),
                         relief="solid", borderwidth=1, highlightthickness=1,
                         highlightbackground=BORDER, highlightcolor=ACCENT,
                         bg=CARD_BG, fg=INK, insertbackground=INK)
        entry.pack(fill="x")
        self.code_entry = entry

        # Auto-detect a plausible setup code already sitting on the clipboard.
        try:
            clip = self.root.clipboard_get()
            decode_setup_code(clip)
            entry.insert("1.0", clip.strip())
        except Exception:
            pass

        # Monitoring consent — must be explicitly checked before Connect will
        # do anything (enforced in _handle_connect, not just visually).
        # Re-shown (and re-required) every time this screen is reached,
        # including "Use a Different Setup Code", so switching accounts on a
        # shared machine can't silently carry over someone else's consent.
        consent_card = Card(frame, padding=14)
        consent_card.pack(fill="x", pady=(0, 6))
        self.consent_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(
            consent_card.inner,
            text="While tracking is active please Avoid Personal Browsing, Messages or accounts on this device while on shift",
            variable=self.consent_var,
            style="Wrap.Card.TCheckbutton",
        ).pack(anchor="w")

        self.setup_error_var = tk.StringVar()
        tk.Label(frame, textvariable=self.setup_error_var, fg=DANGER, bg=BG,
                 font=(FONT, 9, "bold"), wraplength=380, justify="left").pack(anchor="w", pady=(10, 10))

        PillButton(frame, "Connect", command=self._handle_connect, variant="primary").pack(fill="x", ipady=0, pady=(0, 8))

        # Only shown when getting here via "Use a Different Setup Code" from
        # an already-connected dashboard (not on first-ever launch) — lets
        # someone back out without losing their existing working connection.
        if self.cfg:
            PillButton(frame, "Cancel", command=self._build_dashboard, variant="secondary").pack(fill="x", pady=(0, 8))

        tk.Label(
            frame,
            text="This app only tracks activity while your employer has actively turned tracking on for your account, and only while shown as “Connected — Active” below.",
            font=(FONT, 9), bg=BG, fg=MUTED, wraplength=380, justify="left"
        ).pack(anchor="w", pady=(16, 0))

    def _handle_connect(self):
        if not self.consent_var.get():
            self.setup_error_var.set("Please check the monitoring consent box above before connecting.")
            return

        raw = self.code_entry.get("1.0", "end").strip()
        try:
            url, token = decode_setup_code(raw)
        except Exception:
            self.setup_error_var.set("That doesn't look like a valid setup code. Ask HR/Admin to re-copy it from the Setup Agent screen.")
            return

        self.setup_error_var.set("Checking…")
        self.root.update_idletasks()

        def worker():
            try:
                settings = get_tracking_settings(url, None, token)
            except Exception as e:
                self.root.after(0, lambda: self.setup_error_var.set(f"Couldn't reach the server: {e}"))
                return
            if settings is None:
                self.root.after(0, lambda: self.setup_error_var.set(
                    "This code isn't recognized. Ask HR/Admin to generate a fresh setup code for you."
                ))
                return

            # RBAC safeguard: the email this computer will report screenshots
            # under always comes from the server-side settings row matched
            # by the token — never from anything the user typed.
            resolved_email = settings.get("employeeEmail", "(unknown)")

            def confirm_and_save():
                ok = messagebox.askyesno(
                    APP_NAME,
                    f"This setup code belongs to:\n\n{resolved_email}\n\n"
                    "Is this you? Only continue if this is your own email address — "
                    "do not connect this computer using a coworker's code.",
                )
                if not ok:
                    self.setup_error_var.set("Setup cancelled. Paste your own setup code to continue.")
                    return
                self.cfg = {
                    "url": url, "token": token,
                    "employee_email": resolved_email,
                    "autostart": False,
                    "device_id": uuid.uuid4().hex,
                    "device_label": get_device_label(),
                    "consent_accepted": True,
                    "consent_at": datetime.now(timezone.utc).isoformat(),
                }
                save_config(self.cfg)
                # This is a brand new connection — claim the device slot
                # outright. If some other computer was previously connected
                # for this account, it will notice on its next check-in that
                # it's no longer the claimed device and stop itself.
                self.force_claim_next = True
                self._on_connected()

            self.root.after(0, confirm_and_save)

        threading.Thread(target=worker, daemon=True).start()

    def _on_connected(self):
        new_email = self.cfg.get("employee_email", "")
        with self.state_lock:
            if (self.state.get("employee_email") or "").strip().lower() != new_email.strip().lower():
                # A different account: never carry the previous one's errors, history or capture results into it. A reconnect of the
                # same account keeps them.
                for key in ("capture_error", "capture_error_at", "error_history", "last_capture"):
                    self.state.pop(key, None)
                self.state["last_capture"] = None
                self.state["consecutive_capture_failures"] = 0
        self.state["connected"] = True
        self.state["employee_email"] = new_email
        self._build_dashboard()
        self._start_worker()

    # ---------- dashboard screen ----------

    def _build_dashboard(self):
        for w in self.scroll_content.winfo_children():
            w.destroy()
        frame = tk.Frame(self.scroll_content, bg=BG, padx=20, pady=20)
        frame.pack(fill="both", expand=True)

        self._brand_header(frame)
        tk.Label(frame, text=f"Connected as {self.state['employee_email']}", font=(FONT, 9), bg=BG, fg=MUTED).pack(anchor="w", pady=(2, 6))

        conn_row = tk.Frame(frame, bg=BG)
        conn_row.pack(fill="x", pady=(0, 14))
        self.conn_status_var = tk.StringVar(value="Checking connection…")
        tk.Label(conn_row, textvariable=self.conn_status_var, bg=BG, fg=MUTED, font=(FONT, 9, "bold"),
                 anchor="w", justify="left", wraplength=300).pack(side="left", fill="x", expand=True)
        self.reconnect_btn = PillButton(conn_row, "Reconnect", command=self._handle_reconnect,
                                         variant="secondary", width=100, height=28, font_size=8)
        self.reconnect_btn.pack(side="right")

        # Status card — the desktop equivalent of the dashboard's status
        # cards (rounded-2xl white card, bold status line + muted detail).
        status_card = Card(frame, padding=18)
        status_card.pack(fill="x", pady=(0, 16))
        self.status_var = tk.StringVar(value="Checking status…")
        self.status_label = tk.Label(status_card.inner, textvariable=self.status_var, bg=CARD_BG, fg=INK,
                                      font=(FONT, 13, "bold"), anchor="w", justify="left")
        self.status_label.pack(fill="x", anchor="w")
        self.detail_var = tk.StringVar(value="")
        tk.Label(status_card.inner, textvariable=self.detail_var, bg=CARD_BG, fg=MUTED,
                 font=(FONT, 9), justify="left", anchor="w", wraplength=320).pack(fill="x", anchor="w", pady=(6, 0))

        is_mac = platform.system() == "Darwin"
        minimize_btn_label = "Minimize to the Dock" if is_mac else "Minimize to Tray"
        PillButton(frame, minimize_btn_label, command=self.hide_window, variant="secondary").pack(fill="x", pady=(0, 10))

        settings_card = Card(frame, padding=14)
        settings_card.pack(fill="x", pady=(0, 14))
        self.autostart_var = tk.BooleanVar(value=bool(self.cfg.get("autostart", False)))
        ttk.Checkbutton(settings_card.inner, text="Start automatically when I log in",
                         variable=self.autostart_var, command=self._toggle_autostart,
                         style="Card.TCheckbutton").pack(anchor="w", pady=(0, 8))
        # Enabled whenever there's a background indicator to fall back on —
        # pystray's tray icon on Windows, or the Dock on macOS (pystray
        # itself is disabled there; see the Darwin guard around the
        # pystray import and _has_background_indicator()). Without either,
        # there'd be no way to tell the app is still running once its
        # window is hidden, so the checkbox stays disabled/off in that
        # fallback case and closing always quits.
        can_minimize = bool(pystray) or is_mac
        close_checkbox_text = ("Closing the window (✕) minimizes to the Dock instead of quitting" if is_mac
                                else "Closing the window (✕) minimizes to tray instead of quitting")
        self.close_to_tray_var = tk.BooleanVar(value=bool(self.cfg.get("close_to_tray", True)))
        ttk.Checkbutton(settings_card.inner, text=close_checkbox_text,
                         variable=self.close_to_tray_var, command=self._toggle_close_to_tray,
                         style="Card.TCheckbutton", state=("normal" if can_minimize else "disabled")).pack(anchor="w")

        tk.Label(
            frame,
            text=(tray_location_hint() if can_minimize and self.close_to_tray_var.get()
                  else "Closing this window (✕) fully quits the app." if not (can_minimize and self.close_to_tray_var.get())
                  else ""),
            font=(FONT, 9), bg=BG, fg=MUTED, wraplength=380, justify="left"
        ).pack(anchor="w", pady=(0, 16))

        PillButton(frame, "Use a Different Setup Code", command=self._build_setup_screen, variant="secondary").pack(fill="x", pady=(0, 8))
        PillButton(frame, "Disconnect this computer", command=self._handle_disconnect, variant="danger").pack(fill="x")

        tk.Label(
            frame,
            text="\"Use a Different Setup Code\" keeps the app open and just swaps which account it reports to — handy for reconnecting or switching accounts. \"Disconnect\" fully removes setup and stops the app until reconnected.",
            font=(FONT, 9), bg=BG, fg=MUTED, wraplength=380, justify="left"
        ).pack(anchor="w", pady=(16, 0))

    def _toggle_autostart(self):
        enabled = self.autostart_var.get()
        self.cfg["autostart"] = enabled
        save_config(self.cfg)
        threading.Thread(target=set_autostart, args=(enabled,), daemon=True).start()

    def _toggle_close_to_tray(self):
        # Explicit user preference — previously the app always hid to tray
        # on close whenever a tray icon was available, with no way to opt
        # out short of "Quit" from the tray menu. Some users would rather
        # ✕ just quit the app outright.
        self.cfg["close_to_tray"] = self.close_to_tray_var.get()
        save_config(self.cfg)

    def _auto_disconnect_superseded(self):
        superseded_device = self.state.get("superseded_device", "another device")
        self.stop_event.set()
        clear_config()
        if self.cfg and self.cfg.get("autostart"):
            set_autostart(False)
        self.cfg = None
        self.state = {
            "connected": False, "enabled": False, "employee_email": "", "interval": None,
            "last_capture": None, "last_error": None, "connection_status": "unknown",
            "superseded_device": None, "heartbeat_error": None,
            "is_locked": False, "consecutive_capture_failures": 0,
        }
        self.force_claim_next = False
        self.stop_event = threading.Event()
        self._build_setup_screen()
        messagebox.showinfo(
            APP_NAME, 
            f"Your profile was logged into {superseded_device}. This tracker has been automatically disconnected."
        )

    def _handle_disconnect(self):
        if not messagebox.askyesno(APP_NAME, "Disconnect this computer from screen tracking? You'll need a new setup code from HR/Admin to reconnect."):
            return
        self.stop_event.set()
        # Same reasoning as quit_app(): tell the server this device is gone
        # right now rather than leaving the web dashboard's "connected"
        # indicator (and the Start Shift gate) stale for up to
        # TRACKER_HEARTBEAT_STALE_MS after disconnecting.
        if self.cfg:
            try:
                clear_heartbeat(self.cfg["url"], self.cfg.get("employee_email"))
            except Exception as e:
                print(f"[warn] Clearing heartbeat on disconnect failed: {e}")
        clear_config()
        if self.cfg.get("autostart"):
            set_autostart(False)
        self.cfg = None
        self.state = {
            "connected": False, "enabled": False, "employee_email": "", "interval": None,
            "last_capture": None, "last_error": None, "connection_status": "unknown",
            "superseded_device": None, "heartbeat_error": None,
            "is_locked": False, "consecutive_capture_failures": 0,
        }
        self.force_claim_next = False
        self.stop_event = threading.Event()
        self._build_setup_screen()

    # ---------- background worker ----------

    def _start_worker(self):
        # If a previous worker thread is still running (e.g. this is a
        # "change setup code" reconnect, not the first-ever connect), stop
        # it first. Each thread is handed its own cfg/stop_event snapshot
        # (see _worker_loop) rather than reading self.cfg live, specifically
        # so an old thread can never silently keep running against stale
        # credentials after the user connects with a different code.
        if self.worker and self.worker.is_alive():
            self.stop_event.set()
            self.worker.join(timeout=2)
        if self.inactivity_worker and self.inactivity_worker.is_alive():
            self.inactivity_worker.join(timeout=2)
        if self.realtime_worker and self.realtime_worker.is_alive():
            self.realtime_worker.join(timeout=2)
        if self.heartbeat_worker and self.heartbeat_worker.is_alive():
            self.heartbeat_worker.join(timeout=2)
        self.stop_event = threading.Event()
        self.wake_event.clear()
        self.worker = threading.Thread(target=self._worker_loop, args=(self.cfg, self.stop_event), daemon=True)
        self.worker.start()
        self.inactivity_worker = threading.Thread(target=self._inactivity_loop, args=(self.cfg, self.stop_event), daemon=True)
        self.inactivity_worker.start()
        self.realtime_worker = threading.Thread(target=self._realtime_loop, args=(self.cfg, self.stop_event), daemon=True)
        self.realtime_worker.start()
        self.heartbeat_worker = threading.Thread(target=self._heartbeat_loop, args=(self.cfg, self.stop_event), daemon=True)
        self.heartbeat_worker.start()

    def _checkin(self, cfg):
        """Claims (first run / reconnect) or refreshes this device's
        heartbeat row. Returns False if another device has since claimed
        this account (this device should stand down)."""
        force = self.force_claim_next
        self.force_claim_next = False
        try:
            if not force:
                # These PocketBase collections are open/public (no anon key
                # needed) — the middle arg is intentionally None; see
                # _unused_key params on get_heartbeat/upsert_heartbeat/etc.
                hb = get_heartbeat(cfg["url"], None, cfg["employee_email"])
                if hb and hb.get("deviceId") and hb.get("deviceId") != cfg.get("device_id"):
                    # The heartbeat belongs to another device. Check if that device is actually alive.
                    last_seen_iso = hb.get("lastSeenAt")
                    is_stale = False
                    if last_seen_iso:
                        try:
                            last_seen_dt = datetime.fromisoformat(last_seen_iso.replace("Z", "+00:00"))
                            # Lowered from 180s to 60s (just above the 60s
                            # heartbeat write cadence in _heartbeat_loop) —
                            # 180s meant a restart/reconnect on the SAME
                            # computer (which briefly still sees its own
                            # last-written-but-now-3-minutes-old heartbeat
                            # before the loop below claims it fresh) could sit
                            # in a false "superseded" state for up to 2 extra
                            # minutes it never needed to.
                            if (datetime.now(timezone.utc) - last_seen_dt).total_seconds() > 60:
                                is_stale = True
                        except Exception:
                            pass
                    
                    if not is_stale:
                        with self.state_lock:
                            self.state["connection_status"] = "superseded"
                            self.state["superseded_device"] = hb.get("deviceLabel") or "another computer"
                            self.state["heartbeat_error"] = None
                        return False
                preserved_connected_at = (hb or {}).get("connectedAt")
            else:
                preserved_connected_at = None

            capture_health = self._capture_health_snapshot()

            upsert_heartbeat(
                cfg["url"], None, cfg["employee_email"],
                cfg.get("device_id"), cfg.get("device_label", ""),
                connected_at=preserved_connected_at,
                capture_health=capture_health,
            )
            with self.state_lock:
                self.state["connection_status"] = "connected"
                self.state["superseded_device"] = None
                self.state["heartbeat_error"] = None
            return True
        except Exception as e:
            with self.state_lock:
                self.state["connection_status"] = "disconnected"
                self.state["heartbeat_error"] = _short_error(f"Couldn't reach the server: {e}")
            self._note_error("Heartbeat failed", e)
            # A network blip shouldn't permanently stand this device down —
            # keep trying tracking settings/capture as before; only an
            # explicit supersede (a different deviceId) stops the agent.
            return True

    def _capture_health_snapshot(self):
        """The capture-health fields of the heartbeat. One place, used by the regular check-in AND Reconnect: the heartbeat REPLACES the
        previous one, so a Reconnect that left these out would erase a reported missing permission and let Start Shift through."""
        with self.state_lock:
            return {
                "lastCaptureAt": self.state.get("last_capture"),
                "lastCaptureError": _current_error(self.state),
                "isLocked": bool(self.state.get("is_locked", False)),
                "consecutiveCaptureFailures": self.state.get("consecutive_capture_failures", 0),
                "captureEnabled": bool(self.state.get("enabled", False)),
                "missingPermissions": missing_permissions(),
            }

    def _handle_reconnect(self):
        if not self.cfg:
            return
        self.force_claim_next = True
        with self.state_lock:
            self.state["heartbeat_error"] = None
        if not (self.worker and self.worker.is_alive()):
            self._start_worker()

        def worker():
            try:
                upsert_heartbeat(
                    self.cfg["url"], None, self.cfg["employee_email"],
                    self.cfg.get("device_id"), self.cfg.get("device_label", ""),
                    capture_health=self._capture_health_snapshot(),
                )
                with self.state_lock:
                    self.state["connection_status"] = "connected"
                    self.state["superseded_device"] = None
                    self.state["heartbeat_error"] = None
                self.force_claim_next = False
            except Exception as e:
                with self.state_lock:
                    self.state["heartbeat_error"] = _short_error(f"Reconnect failed: {e}")
                    self.state["connection_status"] = "disconnected"

        threading.Thread(target=worker, daemon=True).start()

    def _handle_ping(self, ping_data):
        """Signal 3/4 handler: called from _realtime_loop when a
        tracker_ping_<email> key is created/updated in hr_delcargo_store.
        Validates the ping is recent and intended for this employee, then
        writes a pong (Signal 4) so the portal can confirm the tracker is live
        before starting a shift."""
        if not self.cfg:
            return
        employee_email = self.cfg.get("employee_email", "").strip().lower()
        ping_email = (ping_data.get("employeeEmail") or "").strip().lower()
        if ping_email != employee_email:
            return  # not for this employee

        request_id = ping_data.get("requestId")
        requested_at_iso = ping_data.get("requestedAt", "")
        if not request_id:
            return

        # Ignore stale pings (> 30 seconds old) to avoid responding to
        # a leftover ping from a previous failed start-shift attempt.
        try:
            requested_at = datetime.fromisoformat(requested_at_iso.replace("Z", "+00:00"))
            age_seconds = (datetime.now(timezone.utc) - requested_at).total_seconds()
            if age_seconds > 30:
                _log_throttled("stale-ping", f"[info] Ignoring stale ping (age={age_seconds:.0f}s)")
                return
        except Exception:
            return

        # Write pong in a background thread so the SSE loop isn't blocked
        threading.Thread(
            target=write_pong,
            args=(self.cfg["url"], employee_email, request_id, missing_permissions()),
            daemon=True,
        ).start()

    def _handle_stop_cmd(self, stop_cmd_data):
        """Signal 5 handler: called from _realtime_loop when a
        tracker_stop_cmd_<email> key is created/updated in hr_delcargo_store.
        Validates the command is recent and intended for this employee, then
        immediately wakes the worker loop so it re-checks shift status and
        stops screenshot capturing without waiting for the next poll interval."""
        if not self.cfg:
            return
        employee_email = self.cfg.get("employee_email", "").strip().lower()
        cmd_email = (stop_cmd_data.get("employeeEmail") or "").strip().lower()
        if cmd_email != employee_email:
            return  # not for this employee

        issued_at_iso = stop_cmd_data.get("issuedAt", "")
        # Ignore stale stop commands (> 60 seconds old)
        try:
            issued_at = datetime.fromisoformat(issued_at_iso.replace("Z", "+00:00"))
            age_seconds = (datetime.now(timezone.utc) - issued_at).total_seconds()
            if age_seconds > 60:
                _log_throttled("stale-stop", f"[info] Ignoring stale stop command (age={age_seconds:.0f}s)")
                return
        except Exception:
            return

        print("[info] Stop command received from portal — waking worker loop to stop capturing")
        # Wake the worker loop immediately so it calls check_active_shift()
        # and notices the shift has ended, stopping captures right away.
        self.wake_event.set()
        # Clean up the stop command key in background (best-effort)
        threading.Thread(
            target=clear_stop_cmd,
            args=(self.cfg["url"], employee_email),
            daemon=True,
        ).start()

    def _handle_command(self, command_data):
        """Signal 6 handler: called from _realtime_loop when a
        tracker_command_<email> key is created/updated in hr_delcargo_store.
        Added 2026-08-24 alongside write_diagnostics/the diagnostics field —
        gives HR a direct way to ask a specific employee's tracker "what's
        actually going on right now" (Run Diagnostics) or nudge it to
        re-check its settings immediately (Reload Settings Now), instead of
        inferring from stale/ambiguous heartbeat fields alone.

        The 'update' command (v31+) does NOT tear anything down from a background thread: it runs the same check-download-prompt step as
        the hourly background update (_check_and_stage_update), just now instead of at the next hourly pass. That step downloads and
        verifies the installer, then shows the mandatory restart prompt on the main thread; the shift is never ended."""
        if not self.cfg:
            return
        employee_email = self.cfg.get("employee_email", "").strip().lower()
        cmd_email = (command_data.get("employeeEmail") or "").strip().lower()
        if cmd_email != employee_email:
            return  # not for this employee

        command_type = command_data.get("type")
        issued_at_iso = command_data.get("issuedAt", "")
        # Ignore stale commands (> 60 seconds old) — same staleness window as
        # Signal 5's stop command, for the same reason: don't let a command
        # that already got its answer (or was abandoned) re-fire on SSE
        # reconnect/replay.
        try:
            issued_at = datetime.fromisoformat(issued_at_iso.replace("Z", "+00:00"))
            age_seconds = (datetime.now(timezone.utc) - issued_at).total_seconds()
            if age_seconds > 60:
                _log_throttled(("stale-cmd", command_type), f"[info] Ignoring stale command (type={command_type}, age={age_seconds:.0f}s)")
                return
        except Exception:
            return

        print(f"[info] Command received from portal: {command_type}")

        if command_type == "diagnostics":
            def worker():
                with self.state_lock:
                    snapshot = dict(self.state)
                latest = None
                try:
                    latest = check_for_update()
                except Exception:
                    latest = None
                snapshot["update_available_version"] = latest
                write_diagnostics(self.cfg["url"], employee_email, snapshot, self.cfg)
                clear_command(self.cfg["url"], employee_email)
            threading.Thread(target=worker, daemon=True).start()
        elif command_type == "reload_settings":
            # Wake the worker loop immediately so it re-fetches
            # hr_tracking_settings and re-checks shift status on its next
            # pass, instead of waiting up to SETTINGS_POLL_SECONDS.
            self.wake_event.set()
            threading.Thread(
                target=clear_command,
                args=(self.cfg["url"], employee_email),
                daemon=True,
            ).start()
        elif command_type == "reconnect":
            # HR-triggered equivalent of the tracker's own Reconnect button:
            # re-claim this device's slot and refresh the heartbeat now.
            self.root.after(0, self._handle_reconnect)
            threading.Thread(target=clear_command, args=(self.cfg["url"], employee_email), daemon=True).start()
        elif command_type == "update":
            def update_worker():
                clear_command(self.cfg["url"], employee_email)
                try:
                    latest, staged = self._check_and_stage_update()
                except Exception as e:
                    latest, staged = None, False
                    print(f"[info] Forced update check failed: {e}")
                print(f"[info] Forced update: latest={latest!r}, staged={staged}")
                with self.state_lock:
                    snapshot = dict(self.state)
                snapshot["update_available_version"] = latest  # lets HR see the result in the next diagnostics
                write_diagnostics(self.cfg["url"], employee_email, snapshot, self.cfg)
            threading.Thread(target=update_worker, daemon=True).start()
        elif command_type == "restart":
            def restart_worker():
                # Clear the command FIRST so the fresh process can't act on it too.
                clear_command(self.cfg["url"], employee_email)
                if relaunch_self():
                    self.stop_event.set()
                    os._exit(0)
                print("[info] Restart requested but this isn't a packaged build — ignored.")
            threading.Thread(target=restart_worker, daemon=True).start()
        else:
            print(f"[info] Unknown command type ignored: {command_type}")
            threading.Thread(
                target=clear_command,
                args=(self.cfg["url"], employee_email),
                daemon=True,
            ).start()

    def _heartbeat_loop(self, cfg, stop_event):
        # _checkin() handles its own errors (it records them in state rather
        # than raising), so "did this beat fail" is read from that state. A
        # failed beat backs off with jitter instead of retrying on the fixed
        # minute every other tracker is also on; a healthy beat is jittered a
        # little so trackers don't all write at the same second.
        backoff = _Backoff(60.0, cap_seconds=120.0)
        while not stop_event.is_set():
            try:
                self._checkin(cfg)
            except Exception as e:
                print(f"[warn] Heartbeat raised: {e}")
                with self.state_lock:
                    self.state["connection_status"] = "disconnected"
            with self.state_lock:
                failed = self.state.get("connection_status") == "disconnected"
            if failed:
                stop_event.wait(backoff.next_delay())
            else:
                backoff.reset()
                stop_event.wait(random.uniform(54.0, 66.0))

    def _worker_loop(self, cfg, stop_event):
        # cfg and stop_event are captured as explicit arguments (a snapshot
        # at the moment this thread was started) rather than read live off
        # self — if the user later connects with a different setup code,
        # _start_worker() stops this exact stop_event and spawns a brand
        # new thread with the new cfg, so there's never any ambiguity about
        # which credentials an old, lingering thread might still be using.
        #
        # ── Staggered screenshot uploads (see staggered_screenshot_plan.md)
        # Without this, every employee whose tracking/shift turns on at
        # (near) the same moment — e.g. GPS geofence auto clock-in for a
        # whole warehouse shift, or everyone starting a manual shift right
        # at 9:00 — captures and uploads their very first screenshot within
        # the same second, and then repeats that same synchronized instant
        # every interval_minutes afterward, since nothing here previously
        # varied the timing at all. was_capture_enabled tracks the
        # False→True transition so a random 0–45s initial_jitter delay only
        # applies once, to that first capture after tracking turns on — not
        # to every loop iteration.
        was_capture_enabled = False
        server_backoff = _Backoff(SETTINGS_POLL_SECONDS)
        while not stop_event.is_set():
            with self.state_lock:
                superseded = (self.state.get("connection_status") == "superseded")
            
            if superseded:
                # Superseded by another device — automatically disconnect
                self.root.after(0, self._auto_disconnect_superseded)
                break

            try:
                settings = get_tracking_settings(cfg["url"], None, cfg["token"])
            except Exception as e:
                with self.state_lock:
                    self.state["last_error"] = _short_error(e)
                self._note_error("Settings poll failed", e)
                stop_event.wait(server_backoff.next_delay())
                continue
            server_backoff.reset()

            if settings is None:
                with self.state_lock:
                    self.state["enabled"] = False
                    self.state["last_error"] = SETUP_TOKEN_ERROR + " — ask HR/Admin to check your setup."
                stop_event.wait(SETTINGS_POLL_SECONDS)
                continue

            enabled_by_hr = bool(settings.get("enabled"))
            employee_email = settings.get("employeeEmail")
            
            try:
                shift_active = check_active_shift(cfg["url"], None, employee_email)
            except Exception as e:
                with self.state_lock:
                    self.state["last_error"] = _short_error(f"Shift check failed: {e}")
                self._note_error("Shift check failed", e)
                stop_event.wait(server_backoff.next_delay())
                continue

            enabled = enabled_by_hr and shift_active
            # 1 minute is the enforced floor (matches the minimum HR/Admin can
            # set on the dashboard — see TrackingView.tsx's interval input);
            # this max() is just a safety net for any older saved settings.
            interval_minutes = max(1.0, float(settings.get("intervalMinutes", 15)))
            with self.state_lock:
                seen_now = datetime.now(timezone.utc)
                if shift_active and not self.state.get("shift_active"):
                    self.state["shift_since"] = seen_now  # a new shift: idle time before this moment is not part of it
                if shift_active:
                    self.state["shift_seen_at"] = seen_now
                self.state["enabled"] = enabled
                self.state["enabled_by_hr"] = enabled_by_hr
                self.state["shift_active"] = shift_active
                self.state["interval"] = interval_minutes
                self.state["last_error"] = None

            skip_capture_this_pass = False
            if enabled and not was_capture_enabled:
                # Just turned on — stagger the FIRST capture by a random
                # 0–45s offset instead of firing it the instant tracking
                # starts, which is exactly the moment many employees'
                # trackers are most likely to all turn on together. Still
                # interruptible in ~1s increments so a stop/disable arriving
                # mid-jitter (or the app quitting) doesn't block on it.
                initial_jitter = random.uniform(0, 45)
                jitter_waited = 0.0
                while jitter_waited < initial_jitter and not stop_event.is_set():
                    if self.wake_event.is_set():
                        # Something changed (e.g. shift already ended again)
                        # — clear it and re-evaluate from the top rather than
                        # capturing into a stale "enabled" state.
                        self.wake_event.clear()
                        skip_capture_this_pass = True
                        break
                    chunk = min(1.0, initial_jitter - jitter_waited)
                    stop_event.wait(chunk)
                    jitter_waited += chunk
                if stop_event.is_set():
                    break
            was_capture_enabled = enabled

            capture_failed_this_pass = False
            if enabled and not skip_capture_this_pass:
                # Check for a locked session BEFORE capturing — this is the
                # exploit this block closes: previously a locked machine (or
                # one just sitting at the lock screen for hours) captured
                # and uploaded lock-screen images indistinguishably from
                # real activity, and "Connected" on the dashboard gave HR
                # no way to tell. Skipping the capture entirely (rather than
                # uploading a flagged lock-screen image) also saves
                # bandwidth/storage for a frame nobody needs to review.
                locked = _is_session_locked()
                with self.state_lock:
                    self.state["is_locked"] = locked
                if locked:
                    with self.state_lock:
                        self.state["consecutive_capture_failures"] = self.state.get("consecutive_capture_failures", 0) + 1
                    self._note_error("Capture skipped", "Screen is locked — screenshot capture skipped", sticky=True)
                    capture_failed_this_pass = True
                else:
                    webp_bytes = None
                    try:
                        webp_bytes, w, h = capture_and_encode()
                    except Exception as e:
                        with self.state_lock:
                            self.state["consecutive_capture_failures"] = self.state.get("consecutive_capture_failures", 0) + 1
                        self._note_error("Capture failed", e, sticky=True)
                        capture_failed_this_pass = True
                    if webp_bytes is not None:
                        captured_at = datetime.now(timezone.utc).isoformat()
                        try:
                            ts = upload_screenshot_with_retry(
                                cfg["url"], settings.get("employeeEmail"), webp_bytes, w, h,
                                device_id=cfg.get("device_id"), device_label=cfg.get("device_label"),
                                agent_token=cfg.get("token"), stop_event=stop_event, captured_at=captured_at,
                            )
                            with self.state_lock:
                                self.state["last_capture"] = ts
                                self.state["last_error"] = None
                                self.state["capture_error"] = None  # the only thing that clears a capture error: a capture that worked
                                self.state["capture_error_at"] = None
                                self.state["consecutive_capture_failures"] = 0
                            if _pending_screenshot_names():
                                threading.Thread(target=flush_pending_screenshots, args=(cfg, settings.get("employeeEmail")), daemon=True).start()
                        except Exception as e:
                            kept = park_screenshot(settings.get("employeeEmail"), webp_bytes, w, h, captured_at,
                                                   device_id=cfg.get("device_id"), device_label=cfg.get("device_label"), server_url=cfg.get("url"))
                            with self.state_lock:
                                self.state["consecutive_capture_failures"] = self.state.get("consecutive_capture_failures", 0) + 1
                            self._note_error("Screenshot upload failed", f"{e}" + (" (kept; will be sent when the connection is back)" if kept else ""), sticky=True)
                            capture_failed_this_pass = True
            elif not enabled:
                # Not currently supposed to be capturing (no active shift,
                # or HR disabled tracking) — reset the lock flag so a stale
                # "Locked" badge doesn't linger on the dashboard from a
                # previous shift after the employee unlocks and clocks out.
                with self.state_lock:
                    self.state["is_locked"] = False
                # Off shift nothing is captured, but a screenshot parked at the end of the last shift still has to go out once the
                # connection is back, long before the next shift (it expires after 6 hours). Bounded and non-overlapping.
                if _pending_screenshot_names():
                    threading.Thread(target=flush_pending_screenshots, args=(cfg, settings.get("employeeEmail")), daemon=True).start()

            # +/-5s jitter on the steady-state interval too, so repeated
            # captures don't resettle into lockstep with any other device
            # even when everyone's configured intervalMinutes is identical.
            remaining = (interval_minutes * 60 + random.uniform(-5, 5)) if enabled else SETTINGS_POLL_SECONDS
            if capture_failed_this_pass:
                # A failed capture used to leave nothing until the next full interval (15 minutes by default), so one dropped
                # upload cost a whole interval of screenshots. Try again soon; a permanent failure (blocked permission) just
                # repeats cheaply, since it fails before any upload.
                remaining = min(remaining, CAPTURE_RETRY_SECONDS)
            remaining = max(1.0, remaining)
            waited = 0
            while waited < remaining and not stop_event.is_set():
                # Ticks in short (1s) increments — rather than one big
                # SETTINGS_POLL_SECONDS sleep — so a realtime wake_event
                # signal (a shift just started/ended on the web dashboard,
                # see _realtime_loop) is noticed within about a second
                # instead of waiting out the rest of this interval.
                if self.wake_event.is_set():
                    self.wake_event.clear()
                    break
                chunk = min(1.0, remaining - waited)
                stop_event.wait(chunk)
                waited += chunk

    def _realtime_loop(self, cfg, stop_event):
        """Keeps a live PocketBase realtime (SSE) subscription open on the
        hr_timesheets collection so a shift started/ended from the web
        dashboard reaches this agent almost immediately — instead of only
        being noticed on the next SETTINGS_POLL_SECONDS poll in
        _worker_loop — closing the gap between the real clock-in/out time
        and when the agent actually starts/stops capturing.

        This is a pure latency optimization layered on top of the existing
        poll, not a replacement for it: if this never manages to connect
        (corporate firewall blocking SSE, PocketBase temporarily down,
        etc.), _worker_loop's regular poll still catches every shift change
        on its own, exactly as it did before this existed — so failures
        here are logged and retried with backoff, never fatal or
        user-facing.

        Protocol (PocketBase realtime): GET /api/realtime opens an SSE
        stream; the first event ("PB_CONNECT") carries a clientId. POSTing
        {"clientId": ..., "subscriptions": ["hr_timesheets"]} back to the
        same endpoint then subscribes it to every create/update/delete on
        that collection network-wide — filtered down to just this
        employee's own row here, client-side, by comparing employee_id.
        """
        base_url = cfg["url"]
        employee_email = (cfg.get("employee_email") or "").strip().lower()
        backoff = 3

        while not stop_event.is_set():
            resp = None
            try:
                resp = requests.get(
                    f"{base_url}/api/realtime",
                    headers={"Accept": "text/event-stream"},
                    stream=True,
                    # Shortened from (10, 90): a hung/half-open socket (common
                    # after sleep/wake or a flaky network) used to take up to
                    # 90s to notice and reconnect, during which Start Shift's
                    # ping/pong handshake had no working channel to respond
                    # on. (5, 30) reconnects far faster while still tolerating
                    # PocketBase's own keep-alive comment cadence.
                    timeout=(5, 30),
                )
                resp.raise_for_status()

                client_id = None
                event_name = None
                for raw_line in resp.iter_lines(decode_unicode=True):
                    if stop_event.is_set():
                        break
                    if raw_line is None:
                        continue
                    line = raw_line.strip()
                    if not line:
                        event_name = None  # blank line ends one SSE event block
                        continue
                    if line.startswith(":"):
                        continue  # keep-alive comment — nothing to do
                    if line.startswith("event:"):
                        event_name = line[len("event:"):].strip()
                        continue
                    if not line.startswith("data:"):
                        continue

                    payload = line[len("data:"):].strip()
                    try:
                        data = json.loads(payload)
                    except Exception:
                        continue

                    if event_name == "PB_CONNECT" and client_id is None:
                        client_id = data.get("clientId")
                        if client_id:
                            signals_row_id = ensure_tracker_signals_row_id(base_url, employee_email)
                            signals_topic = (
                                f"{TRACKER_SIGNALS_COLLECTION}/{signals_row_id}"
                                if signals_row_id else TRACKER_SIGNALS_COLLECTION
                            )
                            try:
                                sub_resp = _http.post(
                                    f"{base_url}/api/realtime",
                                    headers=JSON_HEADERS,
                                    data=json.dumps({
                                        "clientId": client_id,
                                        # Subscribe to hr_timesheets (shift start/stop; a new
                                        # row per shift, so it can't be scoped to one id on
                                        # PocketBase 0.22 — and it only fires on clock-in/out)
                                        # and to THIS employee's own hr_tracker_signals row
                                        # (ping/stop_cmd/command — plan 027 Phase 4b). Scoping
                                        # that one to the row id stops every other employee's
                                        # heartbeat writes from being broadcast to this agent
                                        # (N writers x N listeners). Falls back to the
                                        # collection-wide topic if the id can't be resolved.
                                        "subscriptions": ["hr_timesheets", signals_topic],
                                    }),
                                    timeout=15,
                                )
                                sub_resp.raise_for_status()
                                backoff = 3  # clean connect + subscribe — reset backoff for next time
                            except Exception as e:
                                print(f"[info] Realtime subscribe request failed, will retry: {e}")
                    elif event_name == "hr_timesheets":
                        record = data.get("record") or {}
                        # employee_id on hr_timesheets stores the employee's
                        # email (see check_active_shift) — matches this
                        # agent's own connected email regardless of which
                        # employee's shift change triggered the event.
                        record_email = (record.get("employee_id") or "").strip().lower()
                        if record_email and record_email == employee_email:
                            self.wake_event.set()

                    elif event_name and event_name.split("/", 1)[0] == TRACKER_SIGNALS_COLLECTION:
                        # Topic is either "hr_tracker_signals" (fallback,
                        # every row) or "hr_tracker_signals/<our row id>".
                        # This collection holds ALL employees' rows, so every
                        # field update on ANYONE's row (including our own
                        # heartbeat writes) fires an event here — filter to
                        # this agent's own employee first. Each sub-field's
                        # own handler already validates employeeEmail + a
                        # staleness window and no-ops on a null/empty value,
                        # so re-inspecting an unrelated field change (e.g. a
                        # heartbeat tick) is harmless: only a field that is
                        # both non-null AND still recent actually does
                        # anything.
                        try:
                            record = data.get("record") or {}
                            record_email = (record.get("email") or "").strip().lower()
                            if record_email != employee_email:
                                continue

                            def _decode(v):
                                # PocketBase sometimes sends json fields as strings over SSE
                                if isinstance(v, str):
                                    try:
                                        return json.loads(v)
                                    except Exception:
                                        return None
                                return v

                            ping_value = _decode(record.get("ping"))
                            if ping_value:
                                # Portal wants to confirm we're alive — respond with a pong (Signal 4)
                                self._handle_ping(ping_value)

                            stop_cmd_value = _decode(record.get("stop_cmd"))
                            if stop_cmd_value:
                                # Portal ended the shift — stop capturing immediately (Signal 5)
                                self._handle_stop_cmd(stop_cmd_value)

                            command_value = _decode(record.get("command"))
                            if command_value:
                                # HR/Admin asked for diagnostics or a settings
                                # reload from TrackingView (Signal 6)
                                self._handle_command(command_value)
                        except Exception as inner_e:
                            print(f"[warn] Failed to process hr_tracker_signals event: {inner_e}")
            except Exception as e:
                _log_throttled("realtime-down", f"[info] Realtime connection unavailable ({e}); relying on regular polling. (repeats are not logged for 10 minutes)")
            finally:
                if resp is not None:
                    try:
                        resp.close()
                    except Exception:
                        pass

            if stop_event.is_set():
                break
            stop_event.wait(backoff)
            backoff = min(backoff * 2, 30)

    def _inactivity_loop(self, cfg, stop_event):
        """Samples system-wide idle time every MOUSE_POLL_SECONDS. Whenever
        there's been no mouse OR keyboard input for at least
        INACTIVITY_THRESHOLD_SECONDS and then activity resumes, uploads that
        whole idle stretch as one completed interval — matching how
        HR/Admin want to see "how long and when" inactivity happened within
        a shift, not a running live counter.

        Uses the OS's own system-wide idle-time API (Windows:
        GetLastInputInfo; macOS: ioreg's IOHIDSystem HIDIdleTime) when
        available — see _get_system_idle_seconds — so someone typing for
        minutes at a stretch with the mouse untouched correctly counts as
        active, instead of being flagged idle the way the old mouse-
        position-only check would have. Falls back to the previous mouse-
        position diffing (mouse movement only, no keyboard signal) on any
        platform where that API isn't available.

        Only counts idle time while tracking is actually enabled AND the
        employee's shift is active (self.state['enabled'], kept up to date by
        _worker_loop) — same gating screenshots use, so time spent off-shift
        or with tracking off is never reported as "inactivity". Runs as its
        own tight loop separate from _worker_loop, which only wakes up every
        SETTINGS_POLL_SECONDS/capture-interval and would miss short idle
        windows entirely.
        """
        use_system_idle = _get_system_idle_seconds() is not None
        last_idle_seconds = 0.0   # system-idle path
        last_pos = None           # mouse-diff fallback path
        last_move_time = time.monotonic()
        last_tick = last_move_time
        was_enabled = False
        # Guards end_shift_for_inactivity() from firing more than once
        # for the same continuous idle stretch — reset to False whenever
        # activity resumes (a new stretch begins) or tracking/shift toggles
        # off. Deliberately separate from the >=INACTIVITY_THRESHOLD_SECONDS
        # upload below, which is a completed-interval LOG (fires once
        # activity resumes); this one fires live, while still idle, the
        # moment AUTO_ABSENT_INACTIVITY_SECONDS is crossed.
        auto_absent_fired = False

        # Send any inactivity logs parked on disk by an earlier failed upload
        # (e.g. the app was closed before the server came back).
        threading.Thread(
            target=flush_pending_inactivity, args=(cfg, cfg.get("employee_email")), daemon=True,
        ).start()

        while not stop_event.is_set():
            stop_event.wait(MOUSE_POLL_SECONDS)
            if stop_event.is_set():
                break

            with self.state_lock:
                enabled = bool(self.state.get("enabled"))
                employee_email = self.state.get("employee_email") or cfg.get("employee_email")

            now = time.monotonic()

            # ── Sleep/wake guard ──────────────────────────────────────────
            # On Windows, time.monotonic() keeps advancing across sleep/
            # hibernate (unlike on macOS/Linux, where it typically pauses),
            # so a laptop that sleeps for 8 hours wakes up to find "now" has
            # jumped 8 hours ahead of the last poll. Read naively, that one
            # tick alone reports 8 hours of continuous inactivity — instantly
            # crossing AUTO_ABSENT_INACTIVITY_SECONDS (37 min) and firing an
            # auto-absence with a "1000+ minutes inactive" reading, even
            # though the session was never actually idle during a shift —
            # the machine was simply asleep. If the gap since the last tick
            # is much larger than one MOUSE_POLL_SECONDS interval should
            # ever be, treat it as a suspend/resume (or a debugger pause, or
            # the process being frozen by the OS) and restart the idle clock
            # fresh from now, rather than counting the gap as idle time.
            SLEEP_GAP_THRESHOLD_SECONDS = MOUSE_POLL_SECONDS * 4
            gap = now - last_tick
            last_tick = now

            if not enabled:
                # Tracking just turned off (or shift ended) — don't let a gap
                # from before that moment get reported once it turns back on.
                last_idle_seconds = 0.0
                last_pos = None
                last_move_time = now
                was_enabled = False
                auto_absent_fired = False
                continue

            if not was_enabled or gap > SLEEP_GAP_THRESHOLD_SECONDS:
                # Tracking/shift just started, or we just resumed from a
                # sleep/suspend gap — begin the idle clock fresh rather than
                # counting time from before we were watching (or time the
                # machine was asleep).
                last_idle_seconds = 0.0
                last_pos = None
                last_move_time = now
                was_enabled = True
                auto_absent_fired = False
                continue

            if use_system_idle:
                idle_seconds = _get_system_idle_seconds()
                if idle_seconds is None:
                    # Transient failure reading the API — hold steady rather
                    # than treat it as either a reset or a jump.
                    idle_seconds = last_idle_seconds

                if idle_seconds < last_idle_seconds:
                    # Idle time dropped — mouse OR keyboard activity happened
                    # since the last poll, ending whatever stretch had been
                    # building.
                    if last_idle_seconds >= INACTIVITY_THRESHOLD_SECONDS and not auto_absent_fired:  # a stretch that ended the shift was already logged when the absence fired
                        end_wall = datetime.now(timezone.utc)
                        start_wall = end_wall - timedelta(seconds=last_idle_seconds)
                        self._submit_idle_in_shift(cfg, employee_email, start_wall, end_wall)
                    auto_absent_fired = False  # activity resumed — a fresh idle stretch starts from here

                last_idle_seconds = idle_seconds
                current_idle_seconds = idle_seconds
            else:
                # Fallback: mouse-position diffing only (matches pre-v14
                # behavior) — used on platforms without a system-wide idle
                # API, so keyboard-only activity isn't detected here.
                try:
                    pos = pyautogui.position()
                except Exception:
                    # Position lookup can occasionally fail (e.g. display/
                    # session transitions) — skip this sample rather than
                    # crash the loop.
                    continue

                if last_pos is None:
                    last_pos = pos
                    last_move_time = now
                    continue

                if pos != last_pos:
                    idle_seconds = now - last_move_time
                    if idle_seconds >= INACTIVITY_THRESHOLD_SECONDS and not auto_absent_fired:  # same: already logged when the absence fired
                        end_wall = datetime.now(timezone.utc)
                        start_wall = end_wall - timedelta(seconds=idle_seconds)
                        self._submit_idle_in_shift(cfg, employee_email, start_wall, end_wall)
                    last_pos = pos
                    last_move_time = now
                    auto_absent_fired = False  # mouse moved — a fresh idle stretch starts from here
                    current_idle_seconds = 0.0
                else:
                    current_idle_seconds = now - last_move_time

            # Checked on every poll (not just when activity eventually
            # resumes) so this can trigger DURING the idle stretch instead of
            # waiting for it to end.
            idle_in_shift = self._idle_seconds_in_shift(current_idle_seconds)
            if idle_in_shift >= AUTO_ABSENT_INACTIVITY_SECONDS and not auto_absent_fired:
                auto_absent_fired = True
                # The stretch is logged now, while the shift is still open: once it ends, tracking is off and nothing would report it.
                # That log is the only record of it; the absence is made from it by the web app, never here.
                end_wall = datetime.now(timezone.utc)
                self._submit_idle_in_shift(cfg, employee_email, end_wall - timedelta(seconds=current_idle_seconds), end_wall)
                try:
                    end_shift_for_inactivity(cfg["url"], employee_email)
                    # Tkinter dialogs must run on the main thread; this loop has its own thread, so the popup is marshaled via root.after.
                    self.root.after(0, lambda m=round(idle_in_shift / 60): self._show_inactivity_absence_popup(m))
                except Exception as e:
                    with self.state_lock:
                        self.state["last_error"] = _short_error(f"Ending the shift for inactivity failed: {e}")

    # ---------- periodic UI refresh ----------

    def _tick(self):
        if self.cfg and hasattr(self, "status_var"):
            with self.state_lock:
                s = dict(self.state)

            if hasattr(self, "conn_status_var"):
                conn = s.get("connection_status")
                if conn == "superseded":
                    self.conn_status_var.set(f"\U0001f7e0 Connected elsewhere ({s.get('superseded_device') or 'another computer'}) — click Reconnect to take over here")
                elif conn == "connected":
                    label = (self.cfg or {}).get("device_label", "")
                    self.conn_status_var.set(f"\U0001f7e2 App Connected" + (f" ({label})" if label else ""))
                elif conn == "disconnected":
                    self.conn_status_var.set("\U0001f534 Not connected — " + (s.get("heartbeat_error") or "check your internet connection"))
                else:
                    self.conn_status_var.set("Checking connection…")

            tray_mode = "off"
            blocked = self._refresh_permission_blocked()
            if blocked:
                self.status_var.set("⚠ Screen Recording is OFF")
                self.detail_var.set(SCREEN_PERMISSION_HELP)
                tray_mode = "off"
                self._warn_permission_once(s.get("shift_active"))
            elif s.get("capture_error"):
                self.status_var.set("⚠ Screenshots are failing")
                self.detail_var.set(_short_error(s["capture_error"]))
                tray_mode = "off"
            elif s.get("last_error"):
                self.status_var.set("⚠ Connection issue")
                self.detail_var.set(s["last_error"])
                tray_mode = "off"
            elif s.get("enabled"):
                self.status_var.set("🟢 Tracking Active")
                self.detail_var.set("Your screen activity is being monitored for this shift, per your employer's tracking policy.")
                tray_mode = "active"
            elif s.get("enabled_by_hr") and not s.get("shift_active"):
                self.status_var.set("⏸ Tracking Paused")
                self.detail_var.set("Waiting for your shift to start.\nTracking will automatically resume when you clock in.")
                tray_mode = "paused"
            elif s.get("shift_active") and not s.get("enabled_by_hr"):
                # On shift, but tracking is switched off for this account — nothing is being
                # captured. Say so plainly (this is how a mid-shift setting change used to go
                # unnoticed for hours); the employee can tell HR right away.
                self.status_var.set("⚠ Tracking is OFF during your shift")
                self.detail_var.set("Tracking is turned off for your account, so no screenshots are being captured.\nPlease tell HR/Admin now so it can be switched back on.")
                tray_mode = "off"
            else:
                self.status_var.set("⚪ Tracking Off")
                self.detail_var.set("Waiting for HR/Admin to enable tracking for your account.\nNothing is being captured right now.")
                tray_mode = "off"

            if self.tray_icon:
                try:
                    self.tray_icon.icon = build_tray_image(tray_mode)
                except Exception:
                    pass
        self.root.after(2000, self._tick)

    def _note_error(self, kind, message, sticky=False):
        """Writes an error to the log and to the in-memory history that Run Diagnostics reports. A `sticky` error (a failed
        capture) also stays in state["capture_error"], and nothing but a later successful capture removes it, so the
        dashboard keeps saying why screenshots are missing instead of showing "none" a poll later."""
        text = _redact_secrets(str(message))[:ERROR_KEEP_LEN]  # request errors can carry a URL with a token in it
        now = datetime.now(timezone.utc).isoformat()
        with self.state_lock:
            history = self.state.setdefault("error_history", [])
            history.append({"at": now, "kind": kind, "message": text})
            del history[:-ERROR_HISTORY_MAX]
            if sticky:
                if self.state.get("capture_error") != text or not self.state.get("capture_error_at"):
                    self.state["capture_error_at"] = now  # when THIS error first appeared; a repeat of it keeps the old time
                self.state["capture_error"] = text
        if sticky:
            print(f"[warn] {kind}: {text}")
        else:
            _log_throttled(("err", kind), f"[warn] {kind}: {text}")

    def _refresh_permission_blocked(self) -> bool:
        """Asks macOS (no prompt) whether this app may record the screen, and keeps state["permission_blocked"] in step.
        False off macOS, or when the OS can't answer (the capture itself still fails loudly in that case)."""
        blocked = platform.system() == "Darwin" and _macos_has_screen_recording_access() is False
        with self.state_lock:
            self.state["permission_blocked"] = blocked
        if not blocked:
            self._perm_warned_launch = False
            self._perm_warned_shift = False
        return blocked

    def _warn_permission_once(self, shift_active):
        """A dialog the employee cannot miss: once when the app opens blocked, and once more each time a shift starts while it is
        still blocked. The status card alone was easy to overlook, and a shift started fine without any screenshots."""
        if shift_active:
            if getattr(self, "_perm_warned_shift", False):
                return
            self._perm_warned_shift = True
        else:
            self._perm_warned_shift = False  # between shifts: the next shift started while still blocked warns again
            if getattr(self, "_perm_warned_launch", False):
                return
            self._perm_warned_launch = True
        try:
            if messagebox.askyesno(APP_NAME, SCREEN_PERMISSION_HELP + "\n\nOpen the Screen Recording settings now?"):
                subprocess.Popen(["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"])
        except Exception:
            pass

    def _shift_marks(self):
        with self.state_lock:
            return self.state.get("shift_since"), self.state.get("shift_seen_at")

    def _idle_seconds_in_shift(self, idle_seconds):
        """How much of the current idle stretch is inside the open shift: 0 when the shift was not seen open recently."""
        since, seen = self._shift_marks()
        if since is None or seen is None:
            return idle_seconds
        now = datetime.now(timezone.utc)
        if (now - seen).total_seconds() > SHIFT_SEEN_GRACE_SECONDS:
            return 0
        return min(idle_seconds, (now - since).total_seconds())

    def _submit_idle_in_shift(self, cfg, employee_email, start_wall, end_wall):
        """Reports an idle stretch, cut down to the part inside the shift; one that ends up shorter than the logging limit is dropped."""
        since, seen = self._shift_marks()
        clipped = clip_idle_to_shift(start_wall, end_wall, since, seen)
        if clipped and (clipped[1] - clipped[0]).total_seconds() >= INACTIVITY_THRESHOLD_SECONDS:
            submit_inactivity(cfg, employee_email, clipped[0], clipped[1])

    def _show_inactivity_absence_popup(self, inactivity_minutes):
        """Native desktop popup shown the moment the agent auto-ends a shift
        for inactivity (see end_shift_for_inactivity /
        _inactivity_loop) — runs on the main/Tk thread via self.root.after,
        since this is called from a background thread. Shown regardless of
        whether the employee has the web dashboard open at all (unlike the
        web-side shift-stop-signal poll in employee/page.tsx, which only
        helps if a browser tab happens to be open) — this is the one
        guaranteed-to-be-seen notice, since it's the same machine the
        employee was just idle on."""
        messagebox.showwarning(
            APP_NAME,
            f"Your shift has been ended automatically.\n\n"
            f"You were inactive for over {inactivity_minutes} minutes. A stretch this long counts as an absence for today "
            f"— a day's deduction applies.\n\n"
            f"If you believe this is a mistake, contact HR.",
        )

    @staticmethod
    def _format_time(iso_str):
        try:
            dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00")).astimezone()
            return dt.strftime("%I:%M %p").lstrip("0")
        except Exception:
            return iso_str

    # ---------- window/tray lifecycle ----------

    def hide_window(self):
        self.root.withdraw()
        # One-time reminder of where to find the app again — this is the
        # most common point of confusion ("I closed it, how do I reopen
        # it?"). Only shown once per run so it isn't annoying on every
        # minimize.
        if not getattr(self, "_shown_tray_hint", False):
            self._shown_tray_hint = True
            if self.tray_icon:
                try:
                    self.tray_icon.notify(tray_location_hint(), title=APP_NAME + " is still running")
                except Exception:
                    pass  # Notifications aren't supported on every OS/config — non-critical.

    def show_window(self):
        self.root.deiconify()
        self.root.lift()
        self.root.focus_force()

    def _has_background_indicator(self) -> bool:
        """True when there's some visible way for the employee to tell this
        app is still running after its window is hidden, and to get the
        window back — a tray icon on Windows (pystray), or the Dock on
        macOS (a normal, always-present Mac app convention; pystray/the
        menu-bar icon is disabled on Darwin — see the Darwin guard around
        the pystray import — but the Dock icon plus the tk::mac::Reopen
        Application hook wired up in __init__ serves the same purpose).
        Used by on_close() to decide whether "closing the window" can mean
        "hide, keep running in the background" or must mean "quit"."""
        return bool(pystray and self.tray_icon) or platform.system() == "Darwin"

    def on_close(self):
        with self.state_lock:
            shift_active = bool(self.state.get("shift_active"))
            enabled_by_hr = bool(self.state.get("enabled_by_hr"))

        # When a shift is actually active and tracked, clicking the ✕ is
        # ambiguous enough to cause real harm either way it's guessed wrong:
        # silently minimizing left people thinking they'd ended their shift
        # when they hadn't, and silently quitting could end a shift someone
        # only meant to minimize. Ask explicitly instead of guessing. When
        # nothing is at stake (no active tracked shift), keep the simple,
        # non-interruptive behavior from the "Closing the window minimizes to
        # tray/Dock" setting (see _toggle_close_to_tray) — prompting on every
        # close with nothing to decide would just be annoying.
        if self.cfg and shift_active and enabled_by_hr and self._has_background_indicator():
            self._show_close_choice_dialog()
            return

        close_to_tray = bool((self.cfg or {}).get("close_to_tray", True))
        if self._has_background_indicator() and close_to_tray:
            self.hide_window()
        else:
            self.quit_app()

    def _show_close_choice_dialog(self):
        """The explicit 3-way prompt shown from on_close() while a shift is
        active and tracked: Minimize to Tray / End Shift and Quit / Cancel —
        see on_close() for why this only appears in that specific case."""
        dlg = tk.Toplevel(self.root)
        dlg.title(APP_NAME)
        dlg.configure(bg=BG)
        dlg.resizable(False, False)
        dlg.transient(self.root)
        dlg.grab_set()

        tk.Label(
            dlg, text="Your shift is currently active and being tracked.",
            bg=BG, fg=INK, font=(FONT, 11, "bold"), wraplength=340, justify="left",
        ).pack(padx=20, pady=(20, 4), anchor="w")
        tk.Label(
            dlg, text="What would you like to do?",
            bg=BG, fg=MUTED, font=(FONT, 9), wraplength=340, justify="left",
        ).pack(padx=20, pady=(0, 16), anchor="w")

        def choose_minimize():
            dlg.destroy()
            self.hide_window()

        def choose_end_shift():
            dlg.destroy()
            self.quit_app()

        def choose_cancel():
            dlg.destroy()

        btns = tk.Frame(dlg, bg=BG)
        btns.pack(fill="x", padx=20, pady=(0, 20))
        minimize_label = "Minimize to the Dock" if platform.system() == "Darwin" else "Minimize to System Tray"
        PillButton(btns, minimize_label, command=choose_minimize, variant="primary").pack(fill="x", pady=(0, 8))
        PillButton(btns, "End Shift and Quit", command=choose_end_shift, variant="danger").pack(fill="x", pady=(0, 8))
        PillButton(btns, "Cancel", command=choose_cancel, variant="secondary").pack(fill="x")

        dlg.protocol("WM_DELETE_WINDOW", choose_cancel)
        dlg.update_idletasks()
        # Center on the main window rather than the screen — a small dialog
        # popping up in a screen corner while the app window is elsewhere
        # reads as a glitch, not a deliberate prompt.
        x = self.root.winfo_x() + (self.root.winfo_width() - dlg.winfo_width()) // 2
        y = self.root.winfo_y() + (self.root.winfo_height() - dlg.winfo_height()) // 2
        dlg.geometry(f"+{max(0, x)}+{max(0, y)}")

    def quit_app(self):
        # If a shift is currently active and being tracked, quitting the app
        # outright (not just minimizing to tray) would otherwise leave that
        # shift running with no agent reporting screenshots/inactivity at
        # all. Rather than let that happen silently, warn the employee and
        # auto-end (clock out) the shift as part of quitting — matches
        # ending it manually from the web dashboard.
        with self.state_lock:
            shift_active = bool(self.state.get("shift_active"))
            enabled_by_hr = bool(self.state.get("enabled_by_hr"))
            employee_email = self.state.get("employee_email") or (self.cfg or {}).get("employee_email")

        if self.cfg and shift_active and enabled_by_hr:
            proceed = messagebox.askyesno(
                APP_NAME,
                "Your shift is currently active and being tracked.\n\n"
                "Quitting this app now will automatically end (clock out) your shift, "
                "so it's never left running un-monitored.\n\n"
                "Quit and end your shift now?",
            )
            if not proceed:
                return
            # Signal 2: Write quit intent FIRST (with retry) so the portal
            # immediately knows this was a deliberate quit, even if the
            # auto_clock_out call below fails due to server timeouts.
            write_quit_intent(self.cfg["url"], employee_email)
            try:
                if auto_clock_out(self.cfg["url"], employee_email):
                    notify_shift_auto_stopped(self.cfg["url"], employee_email, reason="tracker_closed")
            except Exception as e:
                print(f"[warn] Auto clock-out on quit failed: {e}")

        # Tell the server this device is gone right now, rather than letting
        # the web dashboard keep showing "connected" until the last
        # heartbeat ages past its staleness window (see clear_heartbeat).
        if self.cfg:
            try:
                clear_heartbeat(self.cfg["url"], employee_email)
            except Exception as e:
                print(f"[warn] Clearing heartbeat on quit failed: {e}")

        self.stop_event.set()
        if self.tray_icon:
            try:
                self.tray_icon.stop()
            except Exception:
                pass
        # os._exit(0) rather than root.destroy(): the four daemon worker
        # threads (_worker_loop, _inactivity_loop, _realtime_loop,
        # _heartbeat_loop) are daemon=True so the process *should* exit once
        # the Tk mainloop stops, but a thread blocked inside a slow
        # requests call (e.g. mid-upload, or an SSE socket that hasn't
        # noticed stop_event yet) can keep the interpreter — and the
        # installed .exe's process/file handle — alive in the background for
        # its own timeout's duration. That's what showed up as "DelCargo
        # Tracker.exe still in Task Manager after closing the window" and
        # blocked the installer from overwriting it on reinstall/update
        # ("file in use"). Every network write that matters (heartbeat
        # clear, auto-clock-out, quit-intent) has already been sent above,
        # so it's safe to terminate immediately rather than wait out
        # whatever those background threads are doing.
        self.root.after(100, lambda: os._exit(0))

    def _start_tray(self):
        def on_show(icon, item):
            self.root.after(0, self.show_window)

        def on_quit(icon, item):
            # Don't stop the tray icon here — quit_app() may prompt to
            # confirm ending an active tracked shift and return early on
            # "No", in which case the app (and its tray icon) should keep
            # running normally. quit_app() itself stops the tray icon once
            # it actually decides to exit.
            self.root.after(0, self.quit_app)

        menu = pystray.Menu(
            pystray.MenuItem("Open " + APP_NAME, on_show, default=True),
            pystray.MenuItem("Quit", on_quit),
        )
        self.tray_icon = pystray.Icon(APP_NAME, build_tray_image(False), APP_NAME, menu)
        threading.Thread(target=self.tray_icon.run, daemon=True).start()


def _enable_windows_dpi_awareness():
    """Marks this process as DPI-aware on Windows, before any Tk window is
    created (including the hidden root _check_and_prompt_update() makes,
    and the "already running" warning's root, both of which are created
    before main()'s own root — DPI awareness can only be set once per
    process and only before the first window appears, so this has to run
    first, before anything else in main()).

    Without this, an unaware Win32 app running on a HiDPI display — the
    default on virtually every modern Windows laptop — gets bitmap-
    stretched by Windows' compatibility shim instead of drawn at native
    resolution: blurry text, chunky pixelated edges on the rounded
    Card/PillButton corners, everything looking a couple of decades older
    than it actually is, even though the underlying UI (brand colors,
    Segoe UI, custom-drawn rounded widgets matching the web dashboard) is
    already modern. This was almost certainly the actual cause of the app
    "feeling like 1980" on Windows — Tk itself never opts into DPI
    awareness on your behalf. No-op on macOS/Linux."""
    if platform.system() != "Windows":
        return
    try:
        import ctypes
        try:
            # PROCESS_PER_MONITOR_DPI_AWARE (2): stays crisp even if the
            # window is dragged between two monitors with different scale
            # factors. Falls back to the older, coarser "system DPI aware"
            # call on Windows setups where shcore isn't available.
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass  # Never let a DPI-awareness failure block the app from starting.


def _apply_tk_dpi_scaling(root):
    """Companion to _enable_windows_dpi_awareness(): once the process is
    marked DPI-aware, Tk still needs to be told the *actual* scale factor —
    it doesn't infer it on its own on every Tk/Tcl build this app has
    shipped with — or fonts/paddings render too small and cramped on a
    high-DPI screen instead of matching the rest of Windows' UI. Deriving
    it from the screen's real pixels-per-inch (winfo_fpixels("1i") / 72,
    the standard Tk scaling formula) keeps this correct across whatever
    monitor/scale combination the machine actually has, rather than
    hardcoding a single guess. Harmless no-op if it ever fails."""
    try:
        root.tk.call('tk', 'scaling', root.winfo_fpixels('1i') / 72.0)
    except Exception:
        pass


def main():
    setup_logging()

    # Relaunched by a restart/update hand-off: let the previous process exit
    # completely before we try to claim the single-instance lock below.
    if WAIT_FOR_PID_ARG in sys.argv:
        try:
            _wait_for_pid_exit(sys.argv[sys.argv.index(WAIT_FOR_PID_ARG) + 1])
        except (IndexError, ValueError):
            pass

    # Must run before the very first tk.Tk() anywhere in this process — see
    # the docstring above for why.
    _enable_windows_dpi_awareness()

    # Single instance FIRST — before the permission prompt, update check or
    # anything else a second copy could do (download an update, show prompts,
    # start a loop). A second launch just brings the running window forward.
    if not acquire_single_instance_lock():
        if not signal_existing_instance():
            # Older build that can't be signalled — fall back to a clear popup.
            root = tk.Tk()
            _apply_tk_dpi_scaling(root)
            root.withdraw()
            messagebox.showwarning(
                APP_NAME,
                f"{APP_NAME} is already running.\n\n" + tray_location_hint(),
            )
            root.destroy()
        sys.exit(0)

    # Trigger macOS native permission prompt on launch if running on Darwin.
    # Stashed and handed to TrackerApp below so a denied permission shows up
    # in the app's own status card from the very first frame, not just in a
    # console the packaged build never shows (see request_mac_permissions()
    # docstring).
    mac_permission_warning = request_mac_permissions()

    # Check GitHub for a newer release and offer to update before the real
    # app starts. Never blocks startup on failure — check_for_update()
    # swallows every error and just returns None.
    _check_and_prompt_update()

    root = tk.Tk()
    _apply_tk_dpi_scaling(root)
    app = TrackerApp(root, initial_warning=mac_permission_warning)
    start_single_instance_listener(lambda: root.after(0, app.show_window))
    root.mainloop()


if __name__ == "__main__":
    main()

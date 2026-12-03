# How the proctoring works (developer guide)

This explains how each control is built, what it can and cannot catch, and how to run it in a school lab. Read it before changing `public/exam.js` or `server.js`.

## Architecture

```
Student browser (exam.js)                         Server (server.js, Node + Express)
───────────────────────────                       ─────────────────────────────────
camera + mic  ── getUserMedia ──┐                 /api/exams/:id/start   creates attempt, returns questions
entire screen ── getDisplayMedia┤                                         (never the correct answers)
                                ├─ photos (JPEG) ─▶ /api/attempts/:id/snapshot   saved to data/snapshots/<attempt>/
browser events (tab, focus,     │                 /api/attempts/:id/events       scored, may auto-submit
fullscreen, keys, DOM, timing) ─┴─ events ───────▶ /api/attempts/:id/answers      autosave every 5 s
                                                  sweep every 15 s: time-up, monitoring gaps
Teacher browser (teacher.html) ◀──────────────── results, photos, timeline, grading, CSV
```

Rules that keep it honest:

- **The server decides.** Timer, scoring, tab-switch limit and auto-submit all run on the server. The page only reports. If the page is tampered with, the server still ends the exam on time and flags missing photos.
- **Correct answers never reach the browser.**
- **Every flag is evidence for a teacher to review, not an automatic verdict** (except the limits the teacher chose: tab switches, major violations, time).

## The three required controls

### 1. Camera on
- `getUserMedia({ video, audio })` before the exam starts (step 1 of the start screen).
- Webcam photo at start, every *N* seconds (teacher setting), and on events (tab switch, multiple faces).
- If the camera track ends (`ended` event), the exam is **covered by a lock screen** until the camera is back, and `camera_off` (major) is recorded.
- Camera label is checked against known virtual-camera software (OBS, ManyCam, XSplit…) → `virtual_camera`.
- Microphone: loudness only (no audio is recorded) → `noise`.

### 2. Entire screen shared
- `getDisplayMedia({ video: { displaySurface: 'monitor' }, surfaceSwitching: 'exclude', monitorTypeSurfaces: 'include' })`.
- After sharing, `track.getSettings().displaySurface` must be `'monitor'`. A shared window or tab is rejected and the student must share again.
- Screen capture every *N* seconds, **1.5 s after every tab switch**, on focus loss, and when the page is narrowed. Captures use `ImageCapture.grabFrame()` on the screen track, which keeps working while the exam tab is hidden, so the teacher sees what the student switched to.
- If the student clicks "Stop sharing", the exam is covered until they share the entire screen again; `screen_share_stopped` (major) is recorded.
- Teacher can turn this off per exam ("Require entire-screen sharing").

### 3. Tab switching off
A web page cannot stop the operating system from switching windows. What it can do, and what we do:
- On `visibilitychange` → hidden: the exam is **covered immediately**, the event is sent at once (answers are saved first), and a screen capture is taken.
- The server counts switches and **auto-submits when the teacher's limit is exceeded** (setting: not allowed / 1–3 warnings / record only). The submit happens on the server, so it works even if the student never comes back.
- On return: time away is recorded and shown to the student and teacher.
- `blur` (focus moved to another window without hiding the tab) → `window_blur` plus a screen capture.
- Fullscreen exit → `fullscreen_exit` (major) and the cover screen.

To make switching truly impossible, run the exam in a lockdown browser or kiosk (see "School lab setup").

## Extra detectors (from the threat research)

| Detector | How | Event |
|---|---|---|
| Extension hiding tab switches | `requestAnimationFrame` stops when a page is not shown. A gap of more than 3 s with no visibility event means something hid it | `hidden_timing` |
| Overlay apps drawn on top of the exam (AI answer boxes that read the screen and are never clicked, so no browser event fires) | **Screen check**: every 15–35 s the page fills the whole fullscreen screen with one teal colour for about half a second and grabs a frame of the shared screen. Anything in that frame that is not teal (ignoring the pointer and Chrome's sharing bar at the bottom) was drawn by another program. Seen twice, 8 s apart, it is flagged and the frame is saved as evidence | `screen_overlay` (major, weight 10) |
| Shared screen is not the exam screen | Same check: the teal colour never appears in the shared screen (a second monitor was shared, or the capture is frozen). Flagged after two checks | `screen_mismatch` |
| AI extension popups / widgets | `MutationObserver` on the page: new top-level elements, iframes, shadow roots, or head styles/scripts the exam did not create. Also scanned once at start | `page_injection` |
| Side panel or docked dev tools | In fullscreen, page width drops below screen width | `page_resized` |
| Second monitor | `screen.isExtended` (Chrome/Edge) | `multi_monitor` (major) |
| Virtual machine | WebGL renderer name (VMware, VirtualBox, llvmpipe, SwiftShader, Microsoft Basic Render…) | `vm_suspected` |
| Page code tampered / camera or screen silently stopped | Server: no camera photo or screen capture for `3 × interval + 30 s` | `monitoring_gap` |
| Copy, paste, right-click, shortcuts | Blocked and logged | `copy`, `paste`, `blocked_key`… |

Known false positives, which is why these are not "major":
- `vm_suspected`: lab PCs without graphics drivers (or used over Remote Desktop) report "Microsoft Basic Render Driver".
- `page_injection`: legitimate extensions (grammar checkers, password managers) also add elements. In a lab, block extensions by policy and this becomes a clean signal.
- `hidden_timing`: a frozen or very slow PC.
- `screen_overlay`: a Windows notification or an antivirus pop-up that stays on screen for both checks. The saved evidence frame shows what it was. Overlays that hide themselves from screen capture (Cluely-style, `WDA_EXCLUDEFROMCAPTURE`) do not appear in any capture, so this check cannot see them: block them with lab software policy or the native agent.

## What a browser cannot catch (needs a native agent or people)

| Threat | Why the browser can't see it | What to do |
|---|---|---|
| Overlay apps hidden from capture (Cluely, Interview Coder) | Windows `WDA_EXCLUDEFROMCAPTURE` / macOS `sharingType = none` hide them from our screen captures too | Lab: block with AppLocker. Native agent: `EnumWindows` + `GetWindowDisplayAffinity` ≠ 0 |
| Remote control (AnyDesk, TeamViewer, RDP) | Runs outside the browser | Lab: block by firewall/AppLocker. Native agent: process list, `SM_REMOTESESSION`, injected-input flags |
| Phone, smart glasses, earpiece | Not on the computer | Collect phones, invigilator, side camera |

### Next step: a small native agent (Windows)
A signed Windows service started before the exam that every few seconds:
1. Lists visible windows and flags any with display affinity ≠ 0, or topmost + layered + transparent windows.
2. Lists processes against a blocklist (remote desktop, VM tools, known overlay apps).
3. Checks `GetSystemMetrics(SM_REMOTESESSION)` and the number of monitors (`EnumDisplayMonitors`, including virtual display drivers).
4. Sends results to a new endpoint, e.g. `POST /api/attempts/:id/agent`, authenticated with a one-time token shown on the start screen.
The exam start screen would then require "agent connected" as step 0.

## School lab setup (strongest protection)

Ask the lab administrator to apply these before exam day:

1. **Standard (non-admin) student accounts.**
2. **Chrome policies** (Group Policy / registry):
   - `ExtensionInstallBlocklist` = `*` (block all extensions), with only needed ones in `ExtensionInstallAllowlist`
   - `BrowserGuestModeEnabled` = false, `IncognitoModeAvailability` = 1 (disabled)
   - `DeveloperToolsAvailability` = 2 (disallowed)
   - `ScreenCaptureAllowedByOrigins` = your exam site, so sharing works without extra prompts
3. **AppLocker / WDAC**: allow only Chrome and required apps.
4. **Firewall/DNS during the exam**: block AI sites and remote-desktop services; allow only the exam server.
5. **USB storage disabled**; reset software that restores the PC after reboot.
6. **Phones collected; one invigilator in the room.**
7. Optional: **Safe Exam Browser** or Chrome **kiosk mode** (`chrome --kiosk https://your-exam-site`) so students cannot leave the exam window at all.

## Running it

- HTTPS is required for camera and screen sharing (except on `localhost`).
- Chrome or Edge (latest) recommended: `displaySurface` checks, `screen.isExtended` and `ImageCapture` are Chromium features. Firefox works but cannot confirm "entire screen" or detect a second monitor.
- Storage: screen captures are about 100–200 KB each. With 30-second intervals a 1-hour exam is about 120 screen + 120 webcam images (≈ 20–30 MB) per student. Delete old exams to free space.

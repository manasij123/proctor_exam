# Online Proctored Exam — Requirements

This document lists what an online proctoring system needs, and marks what the
MVP in this repository already covers (✅), covers partially (🟡), or leaves for
later (⬜).

## 1. Users and roles

| Role | Needs |
|---|---|
| Teacher / Admin | Create exams, add questions, set duration and schedule, enroll students, review proctoring evidence, grade, export results |
| Student | Log in, pass a system check, give consent, take the exam, submit |
| Proctor (optional) | Watch live sessions, flag or end an attempt |

- ✅ Teacher and student accounts with hashed passwords
- ⬜ Separate live-proctor role, SSO (Google / college login)

## 2. Exam management (functional)

- ✅ Create exams with title, instructions, duration
- ✅ Multiple-choice questions (auto-graded) and short/long-answer questions (manual grading)
- ✅ Shuffle question order per student
- ✅ Exam access code so only your class can join
- ✅ Start / end window (exam opens and closes at set times)
- ✅ One attempt per student
- ✅ Server-enforced timer (closing the browser does not stop the clock)
- ✅ Answers autosaved every few seconds
- ✅ Results page with scores, CSV export
- ⬜ Question banks with random pick per student, negative marking, sections
- ⬜ File-upload answers, math editor, code questions

## 3. Proctoring (anti-cheating)

| Control | Status | How |
|---|---|---|
| Webcam required + periodic snapshots | ✅ | Photo every 30 s stored with the attempt |
| Identity photo at start | ✅ | Snapshot taken when exam begins |
| Microphone check | ✅ | Required in system check; noise-level spikes logged |
| Fullscreen enforcement | ✅ | Exit is logged and the student is warned |
| Tab switch / window blur detection | ✅ | `visibilitychange` and `blur` events logged |
| Copy / paste / right-click / print-screen block | ✅ | Blocked and logged |
| Multiple monitors | 🟡 | `screen.isExtended` (Chrome/Edge only) |
| Face presence / multiple faces | 🟡 | Browser `FaceDetector` API where available; otherwise teacher reviews snapshots |
| Suspicion score per attempt | ✅ | Weighted sum of events, shown to the teacher |
| Auto-submit after too many violations | ✅ | Configurable limit per exam |
| Entire-screen sharing (required) | ✅ | Window/tab shares rejected; screen captures at intervals and after every tab switch; exam locked if sharing stops |
| Tab switching off | ✅ | Exam covered on switch; auto-submit after the teacher's limit (0–3 warnings); time away recorded |
| Overlay apps on top of the exam | ✅ | Screen check: page briefly turns one colour, anything else in the shared screen is flagged with an evidence frame (capture-hidden overlays still need lab lockdown) |
| Extension / tampering signals | 🟡 | Page injection, side panel, hidden-page timing, virtual camera, VM, monitoring gaps |
| AI gaze / phone detection | ⬜ | Needs an ML model (e.g. TensorFlow.js, MediaPipe) |
| Lockdown browser | ⬜ | Browser-only apps cannot block other apps; needs Safe Exam Browser or a desktop app |
| Live human proctor | ⬜ | Needs WebRTC streaming |

**Important limitation:** any browser-based proctoring can *detect and record*
suspicious behaviour, but it cannot fully *prevent* cheating (e.g. a second
phone outside the camera's view). Teachers should review flagged attempts.

## 4. Student system requirements

- Laptop/desktop (phones and tablets not supported for proctored mode)
- Latest Chrome, Edge, or Firefox
- Working webcam and microphone
- Stable internet: at least 1 Mbps upload
- Quiet, well-lit room; only the student visible

## 5. Non-functional requirements

- **Security:** HTTPS is mandatory (browsers only allow camera access on HTTPS or localhost); hashed passwords; correct answers never sent to the browser; server-side timer and scoring.
- **Privacy / legal:** clear consent screen before the camera turns on; tell students what is recorded, why, who sees it and how long it is kept; delete recordings after a set period. Check your country's law (e.g. India DPDP Act 2023, GDPR in the EU) and your institution's policy.
- **Reliability:** autosave; resume after a disconnect within the time limit.
- **Scalability:** the MVP uses a JSON file and handles one class (≈100 students). For larger use: PostgreSQL/MongoDB, object storage (S3) for images, a reverse proxy.
- **Accessibility:** extra-time option for students who need it (⬜), keyboard navigation, readable fonts.

## 6. Hosting to run a real exam

1. A server or VPS (any small cloud VM) or a platform like Render / Railway.
2. A domain name and an HTTPS certificate (free via Let's Encrypt, or the platform's built-in HTTPS).
3. Node.js 18+.
4. Backups of the `data/` folder.

## 7. Suggested roadmap

1. **MVP (this repo):** exams, MCQ + written answers, browser proctoring, review dashboard.
2. **v2:** database, question banks, bulk student import (CSV), email notifications, extra time.
3. **v3:** ML face/gaze/phone detection, screen recording, live proctor view, lockdown-browser integration.

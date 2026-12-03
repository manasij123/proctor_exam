# Proctored Exam

Online assessment software with browser-based proctoring, for teachers who run exams for their own students.

- **Teachers** create exams (multiple-choice + written answers), share an access code, and review each student's score, webcam photos, and a timeline of suspicious activity with a risk score.
- **Students** pass a system check (webcam, mic, fullscreen, single monitor), agree to proctoring, and take a timed exam in fullscreen.

How each control is built, its limits and the school-lab setup: **[docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md)**.

See **[REQUIREMENTS.md](REQUIREMENTS.md)** for the full list of requirements (functional, proctoring, hardware, legal/privacy, hosting) and what is done vs. planned.

## Features

| Exams | Proctoring |
|---|---|
| MCQ (auto-graded) + written answers (teacher grades) | Webcam photo at start and every N seconds |
| Per-exam access code, open/close times | Tab switch, window focus loss, fullscreen exit |
| Server-side timer, auto-submit on time-up | Copy / paste / right-click / shortcut blocking |
| Answers autosaved, resume after reload | Multiple monitor detection (Chrome/Edge) |
| Shuffled question order, one attempt per student | Loud-noise detection (audio not recorded) |
| Results table + CSV export | Face count (where browser supports `FaceDetector`) |
| Allow re-attempt | Risk score + auto-submit after N major violations |

## Run it

Requires Node.js 18+.

```bash
npm install
```

```bash
TEACHER_CODE=choose-a-secret npm start
```

Open http://localhost:3000.

1. Register as **Teacher** using the `TEACHER_CODE` (if you don't set it, a random one is printed in the console).
2. Create an exam → copy its **access code**.
3. Students register as **Student**, enter the code, pass the system check, and start.
4. Open **Results & proctoring** to see scores, photos and flagged events; grade written answers; download CSV.

Run the tests:

```bash
npm test
```

## Using it for a real exam

- **HTTPS is required.** Browsers only allow camera access on `https://` (or `localhost`). Deploy behind a reverse proxy (Nginx/Caddy) with a certificate, or on a platform with built-in HTTPS (Render, Railway, etc.).
- Data is stored in `data/` (`db.json` + webcam images). Back it up, and set `DATA_DIR` to a persistent disk when deploying.
- Environment variables: `PORT` (default 3000), `TEACHER_CODE`, `DATA_DIR`.
- Do a short practice exam with your students first so they can fix camera/browser issues before the real one.
- Tell students how long photos are kept, and delete old exams (this deletes their photos) when you no longer need them.

## Limitations

Browser proctoring **detects and records** suspicious behaviour; it cannot fully prevent cheating (e.g. a phone outside the camera view, a second person off-screen). Use the risk score to decide which attempts to review, not as automatic proof of cheating. See the roadmap in REQUIREMENTS.md for ML-based detection, screen recording and lockdown-browser options.

## Project layout

```
server.js          Express API, storage, scoring, proctoring event rules
public/index.html  Login / register
public/teacher.html Exam editor, results, attempt review & grading
public/student.html Join exam, system check, consent
public/exam.html + exam.js  Proctored exam (fullscreen, webcam, monitoring, timer)
test/e2e.js        API end-to-end test
```

## Deploy free on Render

1. Sign in at https://render.com with GitHub.
2. **New → Blueprint**, choose this repository and branch. `render.yaml` sets everything up.
3. When it finishes, open the `https://…onrender.com` link. HTTPS is included, so the webcam works.
4. Find the teacher registration code under the service's **Environment** tab (`TEACHER_CODE`).

On the free plan the service sleeps after 15 minutes idle (first visit takes ~1 minute) and stored data is **lost on each restart or redeploy**. Fine for testing; for a real exam add a persistent disk (paid) and set `DATA_DIR` to its mount path.

## Importing questions from text

In the exam editor, paste questions into **Import questions from text** (or upload a `.txt` file) and click **Add these questions**:

```
1. What is the SI unit of force?
a) Joule
b) Newton
c) Watt
Answer: b

2. Which quantity is a vector? [2 marks]
A. Speed
B. Velocity *

3. State Newton's first law. [5 marks]
```

Number each question; options start with `a)`, `(a)` or `A.`; mark the right option with `Answer: b` (or the option text) or a `*` at its end; `[2 marks]` sets marks. A question without options becomes a written question. Questions with problems are listed with their line number and skipped. From Word or PDF, copy the text and paste it in.

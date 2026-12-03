'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SNAP_DIR = path.join(DATA_DIR, 'snapshots');
const SUBMIT_GRACE_MS = 30 * 1000; // allow late autosave/submit for network delay

// Teachers need this code to register, so students cannot sign up as teachers.
const TEACHER_CODE = process.env.TEACHER_CODE || crypto.randomBytes(4).toString('hex');

// Proctoring event weights for the suspicion score. "major" events count
// toward the exam's auto-submit violation limit.
const EVENTS = {
  tab_hidden: { weight: 3, major: true, label: 'Switched tab / minimised' },
  window_blur: { weight: 3, major: true, label: 'Left exam window (clicked another app or overlay)' },
  fullscreen_exit: { weight: 3, major: true, label: 'Exited fullscreen' },
  copy: { weight: 2, major: false, label: 'Copy attempt' },
  paste: { weight: 2, major: false, label: 'Paste attempt' },
  cut: { weight: 2, major: false, label: 'Cut attempt' },
  right_click: { weight: 1, major: false, label: 'Right-click' },
  blocked_key: { weight: 2, major: false, label: 'Blocked shortcut key' },
  no_face: { weight: 3, major: false, label: 'No face in camera' },
  multiple_faces: { weight: 5, major: true, label: 'Multiple faces in camera' },
  multi_monitor: { weight: 5, major: true, label: 'Multiple monitors detected' },
  camera_off: { weight: 5, major: true, label: 'Camera stopped' },
  noise: { weight: 1, major: false, label: 'Loud noise / talking' },
  screen_share_stopped: { weight: 5, major: true, label: 'Stopped screen sharing' },
  virtual_camera: { weight: 4, major: false, label: 'Virtual / software camera in use' },
  vm_suspected: { weight: 3, major: false, label: 'Possible virtual machine' },
  page_resized: { weight: 2, major: false, label: 'Exam page narrowed (side panel or dev tools?)' },
  page_injection: { weight: 3, major: false, label: 'Unknown content added to exam page (extension?)' },
  hidden_timing: { weight: 3, major: false, label: 'Exam page not visible (timing check)' },
  monitoring_gap: { weight: 3, major: false, label: 'Monitoring gap (no photo received)' },
  screen_overlay: { weight: 10, major: true, label: 'Another app was drawn over the exam (overlay)' },
  screen_mismatch: { weight: 4, major: false, label: 'Shared screen does not show the exam' },
  tab_return: { weight: 0, major: false, label: 'Returned to exam' },
  reconnect: { weight: 0, major: false, label: 'Resumed exam (reload/reconnect)' },
};

// ---------- storage ----------
fs.mkdirSync(SNAP_DIR, { recursive: true });
let db = { users: [], sessions: {}, exams: [], attempts: [] };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  }, 200);
}
function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  fs.writeFileSync(DB_FILE, JSON.stringify(db));
}
process.on('SIGINT', () => { flushSave(); process.exit(0); });
process.on('SIGTERM', () => { flushSave(); process.exit(0); });

const id = () => crypto.randomBytes(8).toString('hex');
const now = () => Date.now();

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex') };
}
function checkPassword(pw, user) {
  const h = crypto.scryptSync(pw, user.salt, 64);
  return crypto.timingSafeEqual(h, Buffer.from(user.hash, 'hex'));
}

// ---------- app ----------
const app = express();
app.use(express.json({ limit: '3mb' }));
app.use(express.static(path.join(__dirname, 'public')));

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const wrap = (fn) => (req, res, next) => {
  try { const r = fn(req, res, next); if (r !== undefined) res.json(r); } catch (e) { next(e); }
};

function auth(role) {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token;
    const s = token && db.sessions[token];
    const user = s && db.users.find((u) => u.id === s.userId);
    if (!user) return res.status(401).json({ error: 'Please log in again.' });
    if (role && user.role !== role) return res.status(403).json({ error: 'Not allowed.' });
    req.user = user;
    next();
  };
}
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, rollNo: u.rollNo });

// ---------- auth routes ----------
app.post('/api/register', wrap((req) => {
  const { name, email, password, role, teacherCode, rollNo } = req.body || {};
  if (!name || !email || !password) throw new HttpError(400, 'Name, email and password are required.');
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters.');
  const r = role === 'teacher' ? 'teacher' : 'student';
  if (r === 'teacher' && teacherCode !== TEACHER_CODE) throw new HttpError(403, 'Invalid teacher registration code.');
  const em = String(email).trim().toLowerCase();
  if (db.users.some((u) => u.email === em)) throw new HttpError(409, 'Email already registered.');
  const user = { id: id(), name: String(name).trim(), email: em, role: r, rollNo: rollNo || '', ...hashPassword(password), createdAt: now() };
  db.users.push(user);
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = { userId: user.id, createdAt: now() };
  save();
  return { token, user: publicUser(user) };
}));

app.post('/api/login', wrap((req) => {
  const { email, password } = req.body || {};
  const user = db.users.find((u) => u.email === String(email || '').trim().toLowerCase());
  if (!user || !checkPassword(String(password || ''), user)) throw new HttpError(401, 'Wrong email or password.');
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = { userId: user.id, createdAt: now() };
  save();
  return { token, user: publicUser(user) };
}));

app.post('/api/logout', auth(), wrap((req) => {
  const token = (req.headers.authorization || '').slice(7);
  delete db.sessions[token];
  save();
  return { ok: true };
}));

app.get('/api/me', auth(), wrap((req) => ({ user: publicUser(req.user) })));

// ---------- helpers ----------
function getExam(examId) {
  const e = db.exams.find((x) => x.id === examId);
  if (!e) throw new HttpError(404, 'Exam not found.');
  return e;
}
function ownExam(req, examId) {
  const e = getExam(examId);
  if (e.teacherId !== req.user.id) throw new HttpError(403, 'Not your exam.');
  return e;
}
function getAttempt(attemptId) {
  const a = db.attempts.find((x) => x.id === attemptId);
  if (!a) throw new HttpError(404, 'Attempt not found.');
  return a;
}
function deadlineOf(attempt, exam) {
  let d = attempt.startedAt + exam.durationMin * 60 * 1000;
  if (exam.endAt) d = Math.min(d, exam.endAt);
  return d;
}

// Leaving the exam counts the same whether the student switched tabs or clicked another window
// (for example an AI overlay app drawn on top of the exam).
const timesLeft = (a) => ((a.flagCounts && a.flagCounts.tab_hidden) || 0) + ((a.flagCounts && a.flagCounts.window_blur) || 0);

function parseTabLimit(v) {
  if (v === undefined || v === null || v === '') return 1;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 1;
  return Math.max(-1, Math.min(20, n));
}

function validateExam(body) {
  const title = String(body.title || '').trim();
  if (!title) throw new HttpError(400, 'Title is required.');
  const durationMin = Number(body.durationMin);
  if (!(durationMin > 0 && durationMin <= 600)) throw new HttpError(400, 'Duration must be 1–600 minutes.');
  const qs = Array.isArray(body.questions) ? body.questions : [];
  if (!qs.length) throw new HttpError(400, 'Add at least one question.');
  const questions = qs.map((q, i) => {
    const text = String(q.text || '').trim();
    if (!text) throw new HttpError(400, `Question ${i + 1} has no text.`);
    const marks = Number(q.marks) > 0 ? Number(q.marks) : 1;
    if (q.type === 'mcq') {
      const options = (q.options || []).map((o) => String(o).trim()).filter(Boolean);
      if (options.length < 2) throw new HttpError(400, `Question ${i + 1} needs at least 2 options.`);
      const correct = Number(q.correct);
      if (!(correct >= 0 && correct < options.length)) throw new HttpError(400, `Question ${i + 1}: choose the correct option.`);
      return { id: q.id || id(), type: 'mcq', text, options, correct, marks };
    }
    return { id: q.id || id(), type: 'text', text, marks };
  });
  const startAt = body.startAt ? Number(new Date(body.startAt)) : null;
  const endAt = body.endAt ? Number(new Date(body.endAt)) : null;
  if (startAt && endAt && endAt <= startAt) throw new HttpError(400, 'End time must be after start time.');
  return {
    title,
    instructions: String(body.instructions || ''),
    durationMin,
    startAt: startAt || null,
    endAt: endAt || null,
    maxViolations: Math.max(0, Number(body.maxViolations) || 0),
    shuffle: body.shuffle !== false,
    snapshotSec: Math.min(300, Math.max(10, Number(body.snapshotSec) || 30)),
    requireScreen: body.requireScreen !== false,
    // Tab switches allowed before auto-submit: 0 = none (first switch submits), -1 = unlimited (record only).
    tabSwitchLimit: parseTabLimit(body.tabSwitchLimit),
    questions,
  };
}

function scoreAttempt(attempt, exam) {
  let auto = 0, manual = 0, total = 0, pending = 0;
  for (const q of exam.questions) {
    total += q.marks;
    const ans = attempt.answers[q.id];
    if (q.type === 'mcq') {
      if (ans !== undefined && ans !== null && Number(ans) === q.correct) auto += q.marks;
    } else if (attempt.manualMarks && attempt.manualMarks[q.id] !== undefined) {
      manual += Number(attempt.manualMarks[q.id]) || 0;
    } else if (ans && String(ans).trim()) {
      pending++;
    }
  }
  return { score: auto + manual, total, pendingGrading: pending };
}

function finalize(attempt, reason) {
  if (attempt.status !== 'in_progress') return;
  const exam = getExam(attempt.examId);
  attempt.status = 'submitted';
  attempt.submittedAt = now();
  attempt.submitReason = reason;
  Object.assign(attempt, scoreAttempt(attempt, exam));
  save();
}

function attemptSummary(a) {
  const student = db.users.find((u) => u.id === a.studentId) || {};
  return {
    id: a.id, examId: a.examId, status: a.status,
    student: { name: student.name, email: student.email, rollNo: student.rollNo },
    startedAt: a.startedAt, submittedAt: a.submittedAt, submitReason: a.submitReason,
    score: a.score, total: a.total, pendingGrading: a.pendingGrading,
    suspicion: a.suspicion, violations: a.violations, snapshotCount: a.snapshots.length,
    flags: a.flagCounts,
    tabSwitches: timesLeft(a), awaySec: a.awaySec || 0,
  };
}

// Close attempts whose time has run out, even if the student left.
setInterval(() => {
  const t = now();
  for (const a of db.attempts) {
    if (a.status !== 'in_progress') continue;
    const exam = db.exams.find((e) => e.id === a.examId);
    if (!exam) continue;
    if (t > deadlineOf(a, exam) + SUBMIT_GRACE_MS) { finalize(a, 'time_up'); continue; }
    checkMonitoringGap(a, exam, t);
  }
}, 15 * 1000).unref();

// Flag once per gap when photos stop arriving (camera/screen turned off, page code tampered with, or connection lost).
function checkMonitoringGap(a, exam, t) {
  const limit = (exam.snapshotSec * 3 + 30) * 1000;
  const sources = exam.requireScreen ? ['camera', 'screen'] : ['camera'];
  for (const src of sources) {
    const last = (a.lastShotAt && a.lastShotAt[src]) || a.startedAt;
    a.gapFlagged = a.gapFlagged || {};
    if (t - last > limit && a.gapFlagged[src] !== last) {
      a.gapFlagged[src] = last;
      addEvents(a, exam, [{ type: 'monitoring_gap', detail: `No ${src === 'screen' ? 'screen capture' : 'webcam photo'} for ${Math.round((t - last) / 1000)} s` }]);
      save();
    }
  }
}

// ---------- teacher routes ----------
const genCode = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from(crypto.randomBytes(6), (b) => chars[b % chars.length]).join(''); }
  while (db.exams.some((e) => e.accessCode === c));
  return c;
};

app.post('/api/exams', auth('teacher'), wrap((req) => {
  const exam = { id: id(), teacherId: req.user.id, accessCode: genCode(), createdAt: now(), published: true, ...validateExam(req.body || {}) };
  db.exams.push(exam);
  save();
  return { exam };
}));

app.put('/api/exams/:id', auth('teacher'), wrap((req) => {
  const exam = ownExam(req, req.params.id);
  if (db.attempts.some((a) => a.examId === exam.id)) throw new HttpError(409, 'Students have already started this exam; it can no longer be edited.');
  Object.assign(exam, validateExam(req.body || {}));
  save();
  return { exam };
}));

app.post('/api/exams/:id/publish', auth('teacher'), wrap((req) => {
  const exam = ownExam(req, req.params.id);
  exam.published = !!(req.body && req.body.published);
  save();
  return { exam };
}));

app.get('/api/exams', auth('teacher'), wrap((req) => ({
  exams: db.exams.filter((e) => e.teacherId === req.user.id).map((e) => ({
    ...e,
    attemptCount: db.attempts.filter((a) => a.examId === e.id).length,
  })),
})));

app.get('/api/exams/:id', auth('teacher'), wrap((req) => ({ exam: ownExam(req, req.params.id) })));

app.delete('/api/exams/:id', auth('teacher'), wrap((req) => {
  const exam = ownExam(req, req.params.id);
  const attemptIds = db.attempts.filter((a) => a.examId === exam.id).map((a) => a.id);
  for (const aid of attemptIds) fs.rmSync(path.join(SNAP_DIR, aid), { recursive: true, force: true });
  db.attempts = db.attempts.filter((a) => a.examId !== exam.id);
  db.exams = db.exams.filter((e) => e.id !== exam.id);
  save();
  return { ok: true };
}));

app.get('/api/exams/:id/attempts', auth('teacher'), wrap((req) => {
  const exam = ownExam(req, req.params.id);
  return { exam, attempts: db.attempts.filter((a) => a.examId === exam.id).map(attemptSummary) };
}));

app.get('/api/attempts/:id', auth('teacher'), wrap((req) => {
  const a = getAttempt(req.params.id);
  const exam = ownExam(req, a.examId);
  return { attempt: { ...attemptSummary(a), answers: a.answers, manualMarks: a.manualMarks, events: a.events, snapshots: a.snapshots, env: a.env }, exam, eventInfo: EVENTS };
}));

app.post('/api/attempts/:id/grade', auth('teacher'), wrap((req) => {
  const a = getAttempt(req.params.id);
  const exam = ownExam(req, a.examId);
  const marks = (req.body && req.body.marks) || {};
  a.manualMarks = a.manualMarks || {};
  for (const q of exam.questions) {
    if (q.type !== 'text' || marks[q.id] === undefined || marks[q.id] === '') continue;
    const m = Number(marks[q.id]);
    if (!(m >= 0 && m <= q.marks)) throw new HttpError(400, `Marks for a question must be between 0 and ${q.marks}.`);
    a.manualMarks[q.id] = m;
  }
  Object.assign(a, scoreAttempt(a, exam));
  save();
  return { attempt: attemptSummary(a) };
}));

app.post('/api/attempts/:id/reset', auth('teacher'), wrap((req) => {
  const a = getAttempt(req.params.id);
  ownExam(req, a.examId);
  fs.rmSync(path.join(SNAP_DIR, a.id), { recursive: true, force: true });
  db.attempts = db.attempts.filter((x) => x.id !== a.id);
  save();
  return { ok: true };
}));

app.get('/api/snapshots/:attemptId/:file', auth('teacher'), (req, res, next) => {
  try {
    const a = getAttempt(req.params.attemptId);
    ownExam(req, a.examId);
    const file = path.basename(req.params.file);
    if (!a.snapshots.some((s) => s.file === file)) throw new HttpError(404, 'Not found');
    res.sendFile(path.join(SNAP_DIR, a.id, file));
  } catch (e) { next(e); }
});

app.get('/api/exams/:id/export.csv', auth('teacher'), (req, res, next) => {
  try {
    const exam = ownExam(req, req.params.id);
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Name', 'Email', 'Roll No', 'Status', 'Score', 'Total', 'Pending grading', 'Suspicion score', 'Major violations', 'Times left exam (tab or window)', 'Seconds away', 'Started', 'Submitted', 'Submit reason']];
    for (const a of db.attempts.filter((x) => x.examId === exam.id).map(attemptSummary)) {
      rows.push([a.student.name, a.student.email, a.student.rollNo, a.status, a.score, a.total, a.pendingGrading, a.suspicion, a.violations, a.tabSwitches, a.awaySec,
        new Date(a.startedAt).toISOString(), a.submittedAt ? new Date(a.submittedAt).toISOString() : '', a.submitReason || '']);
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="results-${exam.accessCode}.csv"`);
    res.send(rows.map((r) => r.map(esc).join(',')).join('\n'));
  } catch (e) { next(e); }
});

// ---------- student routes ----------
function studentExamView(exam) {
  return {
    id: exam.id, title: exam.title, instructions: exam.instructions, durationMin: exam.durationMin,
    startAt: exam.startAt, endAt: exam.endAt, questionCount: exam.questions.length,
    totalMarks: exam.questions.reduce((s, q) => s + q.marks, 0), maxViolations: exam.maxViolations,
    snapshotSec: exam.snapshotSec, requireScreen: !!exam.requireScreen,
    tabSwitchLimit: typeof exam.tabSwitchLimit === 'number' ? exam.tabSwitchLimit : -1,
  };
}

app.post('/api/join', auth('student'), wrap((req) => {
  const code = String((req.body && req.body.accessCode) || '').trim().toUpperCase();
  const exam = db.exams.find((e) => e.accessCode === code && e.published);
  if (!exam) throw new HttpError(404, 'No exam with that code.');
  const attempt = db.attempts.find((a) => a.examId === exam.id && a.studentId === req.user.id);
  return { exam: studentExamView(exam), attempt: attempt ? { id: attempt.id, status: attempt.status } : null };
}));

app.get('/api/my-attempts', auth('student'), wrap((req) => ({
  attempts: db.attempts.filter((a) => a.studentId === req.user.id).map((a) => {
    const exam = db.exams.find((e) => e.id === a.examId);
    return {
      id: a.id, status: a.status, startedAt: a.startedAt, submittedAt: a.submittedAt,
      exam: exam ? { id: exam.id, title: exam.title, accessCode: exam.accessCode } : null,
    };
  }),
})));

app.post('/api/exams/:id/start', auth('student'), wrap((req) => {
  const exam = getExam(req.params.id);
  if (!exam.published) throw new HttpError(403, 'This exam is not open.');
  const t = now();
  let a = db.attempts.find((x) => x.examId === exam.id && x.studentId === req.user.id);
  if (a && a.status !== 'in_progress') throw new HttpError(409, 'You have already submitted this exam.');
  if (a && t > deadlineOf(a, exam) + SUBMIT_GRACE_MS) { finalize(a, 'time_up'); throw new HttpError(409, 'Time is over for this exam.'); }
  if (!a) {
    if (exam.startAt && t < exam.startAt) throw new HttpError(403, `Exam opens at ${new Date(exam.startAt).toLocaleString()}.`);
    if (exam.endAt && t >= exam.endAt) throw new HttpError(403, 'This exam has closed.');
    const order = exam.questions.map((q) => q.id);
    if (exam.shuffle) {
      for (let i = order.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    }
    a = {
      id: id(), examId: exam.id, studentId: req.user.id, status: 'in_progress', startedAt: t,
      order, answers: {}, events: [], snapshots: [], suspicion: 0, violations: 0, flagCounts: {},
      env: { userAgent: req.headers['user-agent'], ip: req.ip, consentAt: t, ...(req.body && req.body.env) },
    };
    db.attempts.push(a);
  } else {
    addEvents(a, exam, [{ type: 'reconnect' }]);
  }
  save();
  const byId = Object.fromEntries(exam.questions.map((q) => [q.id, q]));
  return {
    attempt: { id: a.id, answers: a.answers, deadline: deadlineOf(a, exam), serverNow: t, violations: a.violations, tabSwitches: timesLeft(a) },
    exam: studentExamView(exam),
    // Correct answers are never sent to the browser.
    questions: a.order.map((qid) => byId[qid]).filter(Boolean).map((q) => ({ id: q.id, type: q.type, text: q.text, options: q.options, marks: q.marks })),
  };
}));

function studentAttempt(req, { allowLate = true } = {}) {
  const a = getAttempt(req.params.id);
  if (a.studentId !== req.user.id) throw new HttpError(403, 'Not your attempt.');
  const exam = getExam(a.examId);
  if (a.status !== 'in_progress') throw new HttpError(409, 'This exam has already been submitted.');
  if (now() > deadlineOf(a, exam) + (allowLate ? SUBMIT_GRACE_MS : 0)) { finalize(a, 'time_up'); throw new HttpError(409, 'Time is over. Your exam was submitted.'); }
  return { a, exam };
}

app.put('/api/attempts/:id/answers', auth('student'), wrap((req) => {
  const { a, exam } = studentAttempt(req);
  const incoming = (req.body && req.body.answers) || {};
  for (const q of exam.questions) {
    if (!(q.id in incoming)) continue;
    const v = incoming[q.id];
    if (v === null || v === '') { delete a.answers[q.id]; continue; }
    if (q.type === 'mcq') {
      const n = Number(v);
      if (n >= 0 && n < q.options.length) a.answers[q.id] = n;
    } else {
      a.answers[q.id] = String(v).slice(0, 20000);
    }
  }
  a.lastSeenAt = now();
  save();
  return { ok: true, savedAt: a.lastSeenAt };
}));

function addEvents(a, exam, events) {
  for (const ev of events.slice(0, 50)) {
    const info = EVENTS[ev && ev.type];
    if (!info) continue;
    const rec = { type: ev.type, detail: String(ev.detail || '').slice(0, 200), at: now() };
    if (ev.type === 'tab_return') {
      const secs = Math.max(0, Math.min(86400, Math.round(Number(ev.awaySec) || 0)));
      rec.awaySec = secs;
      rec.detail = `Away for ${secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`}`;
      a.awaySec = (a.awaySec || 0) + secs;
    }
    a.events.push(rec);
    a.suspicion += info.weight;
    a.flagCounts[ev.type] = (a.flagCounts[ev.type] || 0) + 1;
    if (info.major) a.violations++;
  }
  const tabs = timesLeft(a);
  if (typeof exam.tabSwitchLimit === 'number' && exam.tabSwitchLimit >= 0 && tabs > exam.tabSwitchLimit) finalize(a, 'too_many_tab_switches');
  else if (exam.maxViolations > 0 && a.violations >= exam.maxViolations) finalize(a, 'too_many_violations');
}

app.post('/api/attempts/:id/events', auth('student'), wrap((req) => {
  const { a, exam } = studentAttempt(req);
  addEvents(a, exam, Array.isArray(req.body && req.body.events) ? req.body.events : []);
  a.lastSeenAt = now();
  save();
  return {
    violations: a.violations, maxViolations: exam.maxViolations, status: a.status, submitReason: a.submitReason,
    tabSwitches: timesLeft(a), tabSwitchLimit: studentExamView(exam).tabSwitchLimit,
  };
}));

app.post('/api/attempts/:id/snapshot', auth('student'), wrap((req) => {
  const { a } = studentAttempt(req);
  const img = String((req.body && req.body.image) || '');
  const m = img.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new HttpError(400, 'Invalid image.');
  const buf = Buffer.from(m[1], 'base64');
  const source = req.body.source === 'screen' ? 'screen' : 'camera';
  if (buf.length > (source === 'screen' ? 1.5 : 1) * 1024 * 1024) throw new HttpError(413, 'Image too large.');
  a.lastShotAt = a.lastShotAt || {};
  a.lastShotAt[source] = now();
  if (a.snapshots.length >= 4000) { save(); return { ok: true }; }
  const dir = path.join(SNAP_DIR, a.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = `${now()}-${crypto.randomBytes(3).toString('hex')}.jpg`;
  fs.writeFileSync(path.join(dir, file), buf);
  const kind = ['start', 'periodic', 'event'].includes(req.body.kind) ? req.body.kind : 'periodic';
  a.snapshots.push({ file, at: now(), kind, source, faces: typeof req.body.faces === 'number' ? req.body.faces : null, note: String(req.body.note || '').slice(0, 100) });
  save();
  return { ok: true };
}));

app.post('/api/attempts/:id/submit', auth('student'), wrap((req) => {
  const { a } = studentAttempt(req);
  finalize(a, 'student');
  return { ok: true };
}));

// ---------- errors ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.status) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
  console.error(err);
  res.status(500).json({ error: 'Server error.' });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Proctored exam server running at http://localhost:${PORT}`);
    console.log(`Teacher registration code: ${TEACHER_CODE}${process.env.TEACHER_CODE ? '' : '  (set TEACHER_CODE env var to fix it)'}`);
  });
}

module.exports = { app, EVENTS, checkMonitoringGap };

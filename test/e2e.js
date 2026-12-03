// API end-to-end test: teacher creates exam, student takes it with proctoring events, teacher grades.
// Run: npm test
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctor-test-'));
process.env.TEACHER_CODE = 'test-code';
const { app, checkMonitoringGap } = require('../server');

const PIXEL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, token) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
  };
  try {
    // Teacher signup requires the code.
    assert.equal((await call('POST', '/api/register', { name: 'T', email: 't@x.com', password: 'secret1', role: 'teacher', teacherCode: 'bad' })).status, 403);
    const t = (await call('POST', '/api/register', { name: 'Teacher', email: 't@x.com', password: 'secret1', role: 'teacher', teacherCode: 'test-code' })).body.token;
    const s = (await call('POST', '/api/register', { name: 'Stu', email: 's@x.com', password: 'secret1', rollNo: 'R1' })).body.token;
    assert.ok(t && s);
    assert.equal((await call('POST', '/api/login', { email: 's@x.com', password: 'nope' })).status, 401);

    // Students cannot create exams.
    assert.equal((await call('POST', '/api/exams', {}, s)).status, 403);

    const ex = await call('POST', '/api/exams', {
      title: 'Quiz 1', durationMin: 10, maxViolations: 3,
      questions: [
        { type: 'mcq', text: '2+2?', options: ['3', '4'], correct: 1, marks: 2 },
        { type: 'mcq', text: 'Sky?', options: ['blue', 'green'], correct: 0, marks: 2 },
        { type: 'text', text: 'Explain gravity', marks: 6 },
      ],
    }, t);
    assert.equal(ex.status, 200);
    const exam = ex.body.exam;

    const join = await call('POST', '/api/join', { accessCode: exam.accessCode.toLowerCase() }, s);
    assert.equal(join.status, 200);
    const st = await call('POST', `/api/exams/${exam.id}/start`, { env: { screens: 'single' } }, s);
    assert.equal(st.status, 200);
    assert.ok(st.body.questions.every((q) => q.correct === undefined), 'correct answers must not leak');
    const aid = st.body.attempt.id;
    const qs = Object.fromEntries(exam.questions.map((q) => [q.text, q.id]));

    assert.equal((await call('PUT', `/api/attempts/${aid}/answers`, { answers: { [qs['2+2?']]: 1, [qs['Sky?']]: 1, [qs['Explain gravity']]: 'Mass attracts mass.' } }, s)).status, 200);
    const ev = await call('POST', `/api/attempts/${aid}/events`, { events: [{ type: 'tab_hidden' }, { type: 'copy' }, { type: 'bogus' }] }, s);
    assert.deepEqual([ev.body.violations, ev.body.status], [1, 'in_progress']);
    await call('POST', `/api/attempts/${aid}/events`, { events: [{ type: 'tab_return', awaySec: 75 }] }, s);
    assert.equal((await call('POST', `/api/attempts/${aid}/snapshot`, { image: PIXEL, kind: 'start' }, s)).status, 200);
    assert.equal((await call('POST', `/api/attempts/${aid}/snapshot`, { image: 'data:text/html;base64,AAAA' }, s)).status, 400);

    // Editing is blocked once attempts exist.
    assert.equal((await call('PUT', `/api/exams/${exam.id}`, { ...exam }, t)).status, 409);

    assert.equal((await call('POST', `/api/attempts/${aid}/submit`, {}, s)).status, 200);
    assert.equal((await call('POST', `/api/exams/${exam.id}/start`, {}, s)).status, 409, 'single attempt');

    const res = await call('GET', `/api/exams/${exam.id}/attempts`, null, t);
    const a = res.body.attempts[0];
    assert.deepEqual([a.score, a.total, a.pendingGrading, a.suspicion, a.violations], [2, 10, 1, 5, 1]);
    assert.deepEqual([a.tabSwitches, a.awaySec], [1, 75]);

    const g = await call('POST', `/api/attempts/${aid}/grade`, { marks: { [qs['Explain gravity']]: 4 } }, t);
    assert.deepEqual([g.body.attempt.score, g.body.attempt.pendingGrading], [6, 0]);
    assert.equal((await call('POST', `/api/attempts/${aid}/grade`, { marks: { [qs['Explain gravity']]: 99 } }, t)).status, 400);

    const detail = await call('GET', `/api/attempts/${aid}`, null, t);
    const snap = detail.body.attempt.snapshots[0].file;
    assert.equal((await call('GET', `/api/snapshots/${aid}/${snap}?token=${t}`)).status, 200);
    assert.equal((await call('GET', `/api/snapshots/${aid}/${snap}?token=${s}`)).status, 403, 'students cannot view photos');

    const csv = await call('GET', `/api/exams/${exam.id}/export.csv?token=${t}`);
    assert.ok(csv.body.includes('"Stu"') && csv.body.includes('"6"'));

    // Auto-submit after too many violations.
    const s2 = (await call('POST', '/api/register', { name: 'Stu2', email: 's2@x.com', password: 'secret1' })).body.token;
    const a2 = (await call('POST', `/api/exams/${exam.id}/start`, {}, s2)).body.attempt.id;
    const ev2 = await call('POST', `/api/attempts/${a2}/events`, { events: [{ type: 'fullscreen_exit' }, { type: 'tab_hidden' }, { type: 'multiple_faces' }] }, s2);
    assert.equal(ev2.body.status, 'submitted');
    assert.equal((await call('PUT', `/api/attempts/${a2}/answers`, { answers: {} }, s2)).status, 409);

    // Tab switching not allowed: the first switch submits the exam.
    const strict = (await call('POST', '/api/exams', { title: 'Strict', durationMin: 5, tabSwitchLimit: 0, questions: [{ type: 'text', text: 'x' }] }, t)).body.exam;
    assert.deepEqual([strict.tabSwitchLimit, strict.requireScreen], [0, true]);
    const s3 = (await call('POST', '/api/register', { name: 'Stu3', email: 's3@x.com', password: 'secret1' })).body.token;
    const st3 = (await call('POST', `/api/exams/${strict.id}/start`, {}, s3)).body;
    assert.deepEqual([st3.exam.requireScreen, st3.exam.tabSwitchLimit], [true, 0]);
    const a3 = st3.attempt.id;
    assert.equal((await call('POST', `/api/attempts/${a3}/snapshot`, { image: PIXEL, kind: 'periodic', source: 'screen' }, s3)).status, 200);
    const ev3 = await call('POST', `/api/attempts/${a3}/events`, { events: [{ type: 'tab_hidden' }] }, s3);
    assert.deepEqual([ev3.body.status, ev3.body.submitReason, ev3.body.tabSwitches], ['submitted', 'too_many_tab_switches', 1]);
    const d3 = (await call('GET', `/api/attempts/${a3}`, null, t)).body.attempt;
    assert.equal(d3.snapshots[0].source, 'screen');

    // One warning allowed (default): first switch is recorded, second submits.
    const lenient = (await call('POST', '/api/exams', { title: 'Lenient', durationMin: 5, questions: [{ type: 'text', text: 'x' }] }, t)).body.exam;
    assert.equal(lenient.tabSwitchLimit, 1);
    const a4 = (await call('POST', `/api/exams/${lenient.id}/start`, {}, s3)).body.attempt.id;
    assert.equal((await call('POST', `/api/attempts/${a4}/events`, { events: [{ type: 'tab_hidden' }] }, s3)).body.status, 'in_progress');
    // Clicking another window (e.g. an overlay app) counts the same as a tab switch.
    const left = await call('POST', `/api/attempts/${a4}/events`, { events: [{ type: 'window_blur' }] }, s3);
    assert.deepEqual([left.body.status, left.body.submitReason, left.body.tabSwitches], ['submitted', 'too_many_tab_switches', 2]);

    // Monitoring gap: flagged once when no photos arrive.
    const fakeExam = { snapshotSec: 10, requireScreen: true, questions: [], maxViolations: 0 };
    const fake = { startedAt: 0, events: [], flagCounts: {}, suspicion: 0, violations: 0, status: 'in_progress', lastShotAt: { camera: 0, screen: 100000 } };
    checkMonitoringGap(fake, fakeExam, 70000);
    checkMonitoringGap(fake, fakeExam, 80000);
    assert.deepEqual(fake.events.map((e) => e.type), ['monitoring_gap'], 'camera gap flagged once, screen still fresh');

    // Scheduled window.
    const future = await call('POST', '/api/exams', { title: 'Later', durationMin: 5, startAt: new Date(Date.now() + 3600e3).toISOString(), questions: [{ type: 'text', text: 'x' }] }, t);
    assert.equal((await call('POST', `/api/exams/${future.body.exam.id}/start`, {}, s)).status, 403);

    // Text import parser.
    const { parseQuestions, SAMPLE } = require('../public/importer.js');
    const imp = parseQuestions(SAMPLE);
    assert.deepEqual(imp.errors, []);
    assert.deepEqual(imp.questions.map((q) => [q.type, q.correct, q.marks]), [['mcq', 1, 1], ['mcq', 2, 2], ['text', undefined, 5]]);
    const bad = parseQuestions('Q1: Capital?\n(a) Mumbai\n(b) New Delhi\nAns: New Delhi\n2. Pick one\na) x\nb) y');
    assert.equal(bad.questions[0].correct, 1);
    assert.equal(bad.errors.length, 1, 'question without an answer is reported');
    // Imported questions are accepted by the server.
    assert.equal((await call('POST', '/api/exams', { title: 'Imported', durationMin: 5, questions: imp.questions }, t)).status, 200);

    // Screen check: a solid frame is clean; an overlay panel is found; a pointer and the share bar are not.
    const SC = require('../public/screencheck.js');
    const frame = (w, h, paint) => {
      const d = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const c = paint(x, y) || SC.COLOR; const i = (y * w + x) * 4;
        d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
      }
      return d;
    };
    const W = 320, H = 180, DARK = [30, 30, 35];
    const clean = SC.analyze(frame(W, H, () => null), W, H);
    assert.ok(clean.match > 0.99 && clean.foreign === 0);
    const pointerAndBar = SC.analyze(frame(W, H, (x, y) => ((x > 100 && x < 104 && y > 50 && y < 56) || (y > 168 && x > 90 && x < 230) ? DARK : null)), W, H);
    assert.ok(pointerAndBar.foreign < SC.FOREIGN_FLAG, 'mouse pointer and share bar are ignored');
    const overlay = SC.analyze(frame(W, H, (x, y) => (x > 110 && x < 200 && y > 5 && y < 160 ? DARK : null)), W, H);
    assert.ok(overlay.foreign > 0.2 && overlay.match >= SC.COVER_READY && /centre/.test(overlay.where), JSON.stringify(overlay));
    const otherScreen = SC.analyze(frame(W, H, () => DARK), W, H);
    assert.ok(otherScreen.match < SC.COVER_READY, 'shared screen without the exam');
    assert.equal((await call('POST', `/api/attempts/${a4}/events`, { events: [{ type: 'screen_overlay' }] }, s3)).status, 409, 'events after submit are refused');

    console.log('All tests passed');
  } finally {
    server.close();
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
    process.exit(process.exitCode || 0);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; process.exit(1); });

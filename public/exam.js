// Proctored exam client: fullscreen, webcam snapshots, activity monitoring, autosave, timer.
(function () {
  const me = Auth.require('student');
  if (!me) return;
  const examId = new URLSearchParams(location.search).get('id');
  if (!examId || sessionStorage.getItem('consent') !== '1') { location.href = '/student.html'; return; }

  let attempt, exam, questions, current = 0, stream = null, finished = false, started = false;
  let clockOffset = 0; // serverNow - clientNow
  const answers = {};
  let dirty = new Set(), pendingEvents = [], lastEventAt = {};
  let faceDetector = null;
  const LS_KEY = 'answers-' + examId;

  // ---------- start ----------
  $('#gateBtn').onclick = async () => {
    $('#gateErr').textContent = '';
    try {
      await document.documentElement.requestFullscreen();
    } catch { $('#gateErr').textContent = 'Fullscreen is required. Please allow it and try again.'; return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: true });
    } catch {
      $('#gateErr').textContent = 'Camera and microphone access are required. Allow them in the address bar and try again.';
      return;
    }
    $('#cam').srcObject = stream;
    try {
      const env = { screens: 'isExtended' in screen ? (screen.isExtended ? 'multiple' : 'single') : 'unknown', screen: `${screen.width}x${screen.height}` };
      const r = await api('POST', `/api/exams/${examId}/start`, { env });
      attempt = r.attempt; exam = r.exam; questions = r.questions;
      clockOffset = r.attempt.serverNow - Date.now();
    } catch (e) {
      stopMedia();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      $('#gateErr').textContent = e.message;
      return;
    }
    Object.assign(answers, attempt.answers);
    // Restore anything typed but not yet saved before a reload.
    try { const local = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); for (const k in local) if (!(k in attempt.answers)) { answers[k] = local[k]; dirty.add(k); } } catch {}
    started = true;
    $('#gate').classList.add('hidden');
    $('#examUI').classList.remove('hidden');
    $('#title').textContent = exam.title;
    renderNav(); renderQuestion();
    startProctoring();
    tick(); setInterval(tick, 1000);
    setInterval(flushAnswers, 5000);
    setInterval(flushEvents, 3000);
  };

  // ---------- questions ----------
  function renderNav() {
    $('#qnav').innerHTML = questions.map((q, i) => {
      const a = answers[q.id];
      const answered = a !== undefined && a !== null && a !== '';
      return `<button class="${answered ? 'answered' : ''} ${i === current ? 'current' : ''}" data-i="${i}">${i + 1}</button>`;
    }).join('');
  }
  $('#qnav').onclick = (e) => { const b = e.target.closest('button'); if (b) { current = +b.dataset.i; renderQuestion(); renderNav(); } };
  $('#prev').onclick = () => { if (current > 0) { current--; renderQuestion(); renderNav(); } };
  $('#next').onclick = () => { if (current < questions.length - 1) { current++; renderQuestion(); renderNav(); } };

  function renderQuestion() {
    const q = questions[current];
    const head = `<div class="muted">Question ${current + 1} of ${questions.length} · ${q.marks} mark${q.marks === 1 ? '' : 's'}</div><div class="qtext" style="margin:8px 0 12px">${esc(q.text)}</div>`;
    if (q.type === 'mcq') {
      $('#qCard').innerHTML = head + q.options.map((o, j) => `<label class="choice"><input type="radio" name="ans" value="${j}" ${answers[q.id] === j ? 'checked' : ''}><span>${esc(o)}</span></label>`).join('')
        + `<button class="secondary" id="clearAns" style="margin-top:8px">Clear answer</button>`;
      $('#qCard').querySelectorAll('input[name=ans]').forEach((r) => r.onchange = () => setAnswer(q.id, +r.value));
      $('#clearAns').onclick = () => { setAnswer(q.id, null); renderQuestion(); };
    } else {
      $('#qCard').innerHTML = head + `<textarea id="txt" style="min-height:220px" spellcheck="false" placeholder="Type your answer here">${esc(answers[q.id] || '')}</textarea>`;
      $('#txt').oninput = (e) => setAnswer(q.id, e.target.value);
    }
    $('#prev').disabled = current === 0; $('#next').disabled = current === questions.length - 1;
  }

  function setAnswer(qid, v) {
    if (v === null || v === '') delete answers[qid]; else answers[qid] = v;
    dirty.add(qid);
    try { localStorage.setItem(LS_KEY, JSON.stringify(answers)); } catch {}
    $('#saveState').textContent = 'Unsaved changes…';
    renderNav();
  }

  async function flushAnswers() {
    if (finished || !dirty.size) return;
    const batch = {}; for (const k of dirty) batch[k] = k in answers ? answers[k] : null;
    const sent = new Set(dirty); dirty = new Set();
    try {
      await api('PUT', `/api/attempts/${attempt.id}/answers`, { answers: batch });
      $('#saveState').textContent = 'All answers saved ' + new Date().toLocaleTimeString();
    } catch (e) {
      for (const k of sent) dirty.add(k);
      if (e.status === 409) return finish(e.message);
      $('#saveState').textContent = 'Offline — will retry';
    }
  }

  // ---------- timer & submit ----------
  function tick() {
    if (finished) return;
    const left = Math.max(0, attempt.deadline - (Date.now() + clockOffset));
    const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    $('#timer').textContent = `${m}:${String(s).padStart(2, '0')}`;
    $('#timer').classList.toggle('low', left < 5 * 60000);
    if (left <= 0) submit(true);
  }

  let submitting = false;
  async function submit(auto) {
    if (finished || submitting) return;
    if (!auto) {
      const unanswered = questions.filter((q) => answers[q.id] === undefined).length;
      if (!confirm(unanswered ? `You have ${unanswered} unanswered question(s). Submit anyway?` : 'Submit your exam now? You cannot change answers after this.')) return;
    }
    submitting = true;
    await flushAnswers(); await flushEvents();
    try { await api('POST', `/api/attempts/${attempt.id}/submit`); finish(auto ? 'Time is up. Your answers were submitted automatically.' : null); }
    catch (e) { submitting = false; if (e.status === 409) finish(e.message); else alert('Could not submit: ' + e.message + '. Check your connection and try again.'); }
  }
  $('#submitBtn').onclick = () => submit(false);

  function finish(msg) {
    if (finished) return;
    finished = true;
    stopMedia();
    try { localStorage.removeItem(LS_KEY); } catch {}
    sessionStorage.removeItem('consent');
    $('#warn').classList.add('hidden');
    if (msg) $('#doneMsg').textContent = msg;
    $('#done').classList.remove('hidden');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  function stopMedia() { if (stream) stream.getTracks().forEach((t) => t.stop()); }

  window.addEventListener('beforeunload', (e) => { if (started && !finished) { e.preventDefault(); e.returnValue = ''; } });

  // ---------- proctoring ----------
  function report(type, detail = '', throttleMs = 0) {
    if (finished || !started) return;
    const t = Date.now();
    if (throttleMs && lastEventAt[type] && t - lastEventAt[type] < throttleMs) return;
    lastEventAt[type] = t;
    pendingEvents.push({ type, detail });
  }
  async function flushEvents() {
    if (finished || !pendingEvents.length) return;
    const events = pendingEvents; pendingEvents = [];
    try {
      const r = await api('POST', `/api/attempts/${attempt.id}/events`, { events });
      attempt.violations = r.violations;
      $('#violState').textContent = r.maxViolations ? `Warnings: ${r.violations} / ${r.maxViolations}` : `Warnings: ${r.violations}`;
      if (r.status === 'submitted') finish('Your exam was submitted automatically because of too many proctoring violations.');
    } catch (e) {
      if (e.status === 409) finish(e.message); else pendingEvents = events.concat(pendingEvents);
    }
  }
  function warn(msg) {
    if (finished) return;
    $('#warnMsg').textContent = msg + ' This has been recorded and your teacher will see it.';
    $('#warnCount').textContent = exam.maxViolations ? `Your exam is submitted automatically after ${exam.maxViolations} serious violations.` : '';
    $('#warn').classList.remove('hidden');
  }
  $('#warnBtn').onclick = async () => {
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); } catch {}
    if (document.fullscreenElement) $('#warn').classList.add('hidden');
  };

  function startProctoring() {
    let hiddenAt = 0, tabSwitches = 0, awayTotal = 0;
    const fmtDur = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (finished) return;
        hiddenAt = Date.now(); tabSwitches++;
        report('tab_hidden', 'Left the exam tab'); snapshot('event', 'tab switch');
        flushEvents();
        return;
      }
      if (!hiddenAt || finished) return;
      const secs = Math.round((Date.now() - hiddenAt) / 1000); hiddenAt = 0; awayTotal += secs;
      pendingEvents.push({ type: 'tab_return', awaySec: secs });
      $('#tabState').textContent = `Tab switches: ${tabSwitches} · away ${fmtDur(awayTotal)}`;
      warn(`You left the exam tab for ${fmtDur(secs)}.`);
    });
    window.addEventListener('blur', () => setTimeout(() => { if (!document.hidden) report('window_blur', 'Focus left the exam window', 3000); }, 300));
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && !finished) { report('fullscreen_exit'); warn('You exited fullscreen.'); }
    });
    for (const t of ['copy', 'cut', 'paste']) document.addEventListener(t, (e) => { e.preventDefault(); report(t, '', 2000); });
    document.addEventListener('contextmenu', (e) => { e.preventDefault(); report('right_click', '', 2000); });
    document.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const blocked = (mod && ['c', 'v', 'x', 'p', 's', 'u', 'a', 'f'].includes(k)) || k === 'f12' || k === 'printscreen'
        || (mod && e.shiftKey && ['i', 'j', 'c'].includes(k));
      if (blocked) { e.preventDefault(); report('blocked_key', `${mod ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`, 1000); }
    });
    window.addEventListener('keyup', (e) => { if (e.key === 'PrintScreen') { report('blocked_key', 'PrintScreen'); try { navigator.clipboard.writeText(''); } catch {} } });

    // Multiple monitors (Chromium only).
    if ('isExtended' in screen) {
      const chk = () => { if (screen.isExtended) { report('multi_monitor', 'Extended display detected', 60000); } };
      chk(); setInterval(chk, 10000);
      if (screen.addEventListener) screen.addEventListener('change', chk);
    }

    // Camera stopped / unplugged.
    stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => { report('camera_off'); $('#camState').textContent = '⚠ Camera stopped'; warn('Your camera stopped. Reload the page to reconnect it.'); }));

    // Face detection where the browser supports it (Chrome with experimental features). Otherwise teacher reviews photos.
    if ('FaceDetector' in window) { try { faceDetector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 5 }); } catch {} }

    setTimeout(() => snapshot('start', 'exam start'), 1500);
    setInterval(() => snapshot('periodic'), exam.snapshotSec * 1000);
    if (faceDetector) setInterval(checkFaces, 5000);

    startNoiseMonitor();
  }

  async function countFaces() {
    if (!faceDetector) return null;
    try { return (await faceDetector.detect($('#cam'))).length; } catch { return null; }
  }
  let noFaceStreak = 0;
  async function checkFaces() {
    const n = await countFaces();
    if (n === null) return;
    if (n === 0) { if (++noFaceStreak >= 2) { report('no_face', '', 30000); $('#camState').textContent = '⚠ Face not visible'; } }
    else { noFaceStreak = 0; $('#camState').textContent = 'Camera on · being proctored'; }
    if (n > 1) { report('multiple_faces', `${n} faces`, 30000); snapshot('event', 'multiple faces'); }
  }

  let lastEventSnap = 0;
  async function snapshot(kind, note = '') {
    if (finished || !stream) return;
    if (kind === 'event') { if (Date.now() - lastEventSnap < 10000) return; lastEventSnap = Date.now(); }
    const v = $('#cam');
    if (!v.videoWidth) return;
    const c = $('#canvas'), ctx = c.getContext('2d');
    ctx.drawImage(v, 0, 0, c.width, c.height);
    const faces = await countFaces();
    try {
      await api('POST', `/api/attempts/${attempt.id}/snapshot`, { image: c.toDataURL('image/jpeg', 0.6), kind, faces, note });
    } catch (e) { if (e.status === 409) finish(e.message); }
  }

  function startNoiseMonitor() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ac = new AC();
      const src = ac.createMediaStreamSource(stream);
      const an = ac.createAnalyser(); an.fftSize = 1024; src.connect(an);
      const buf = new Float32Array(an.fftSize);
      let loud = 0;
      setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let sum = 0; for (const x of buf) sum += x * x;
        const rms = Math.sqrt(sum / buf.length);
        loud = rms > 0.08 ? loud + 1 : 0;
        if (loud >= 6) { report('noise', `level ${rms.toFixed(2)}`, 30000); loud = 0; } // ~3 s of sustained sound
      }, 500);
    } catch {}
  }
})();

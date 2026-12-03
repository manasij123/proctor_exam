// Proctored exam client: camera + entire-screen sharing, fullscreen, tab-switch lock,
// activity monitoring, autosave and timer.
(function () {
  const me = Auth.require('student');
  if (!me) return;
  const examId = new URLSearchParams(location.search).get('id');
  if (!examId || sessionStorage.getItem('consent') !== '1') { location.href = '/student.html'; return; }

  // Settings the student page saved when joining; the start call returns the authoritative copy.
  let info = {};
  try { info = JSON.parse(sessionStorage.getItem('examInfo-' + examId) || '{}'); } catch {}
  const requireScreen = info.requireScreen !== false;

  let attempt, exam, questions, current = 0, finished = false, started = false;
  let camStream = null, screenStream = null;
  let clockOffset = 0; // serverNow - clientNow
  const answers = {};
  let dirty = new Set(), pendingEvents = [], lastEventAt = {};
  const startFlags = []; // findings from setup, reported once the attempt exists
  let faceDetector = null;
  const LS_KEY = 'answers-' + examId;
  const VIRTUAL_CAM = /virtual|obs|manycam|xsplit|snap camera|droidcam|epoccam|ivcam|camo|mmhmm|vcam|splitcam|youcam/i;
  const VM_GPU = /vmware|virtualbox|vbox|parallels|qemu|virgl|hyper-v|microsoft basic render|llvmpipe|swiftshader/i;
  let ownDialog = false; // true while the browser shows a picker or confirm we opened
  const fmtDur = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);

  // ---------- setup steps ----------
  if (!requireScreen) { $('#stScreen').classList.add('hidden'); }
  const stepDone = (id, msg) => { $('#' + id).classList.add('done'); if (msg) $('#' + id + 'Msg').textContent = msg; };
  function refreshSteps() {
    const camOk = camLive();
    const screenOk = !requireScreen || screenLive();
    $('#btnScreen').disabled = !camOk;
    $('#btnStart').disabled = !(camOk && screenOk);
  }
  const camLive = () => !!camStream && camStream.getVideoTracks().some((t) => t.readyState === 'live');
  const screenLive = () => !!screenStream && screenStream.getVideoTracks().some((t) => t.readyState === 'live');

  async function getCamera() {
    ownDialog = true;
    try { return await getCameraInner(); } finally { setTimeout(() => { ownDialog = false; }, 800); }
  }
  async function getCameraInner() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Camera is not available. Open the exam over HTTPS in Chrome or Edge.');
    let s;
    try { s = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: true }); }
    catch { throw new Error('Camera and microphone access are required. Allow them in the address bar and try again.'); }
    const label = (s.getVideoTracks()[0] && s.getVideoTracks()[0].label) || '';
    if (VIRTUAL_CAM.test(label)) { if (started) report('virtual_camera', label.slice(0, 80)); else startFlags.push({ type: 'virtual_camera', detail: label.slice(0, 80) }); }
    camStream = s;
    $('#cam').srcObject = s;
    s.getVideoTracks().forEach((t) => t.addEventListener('ended', () => onLost('camera')));
    return label;
  }

  async function getScreen() {
    ownDialog = true;
    try { return await getScreenInner(); } finally { setTimeout(() => { ownDialog = false; }, 800); }
  }
  async function getScreenInner() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('Screen sharing is not supported in this browser. Use Chrome or Edge on a computer.');
    let s;
    try {
      s = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor', frameRate: 5 }, audio: false,
        selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'include',
      });
    } catch { throw new Error('Screen sharing was cancelled. Click “Share screen” and choose Entire screen.'); }
    const track = s.getVideoTracks()[0];
    const surface = track && track.getSettings ? track.getSettings().displaySurface : undefined;
    if (surface && surface !== 'monitor') {
      s.getTracks().forEach((t) => t.stop());
      throw new Error(`You shared a ${surface === 'browser' ? 'tab' : 'window'}. Click “Share screen” again and choose “Entire screen”.`);
    }
    if (screenStream) screenStream.getTracks().forEach((t) => t.stop());
    screenStream = s;
    $('#screenVideo').srcObject = s;
    track.addEventListener('ended', () => onLost('screen'));
    $('#screenState').textContent = requireScreen ? 'Screen shared · being recorded' : '';
    return surface;
  }

  $('#btnCam').onclick = async () => {
    $('#gateErr').textContent = '';
    try { const label = await getCamera(); stepDone('stCam', label ? `Using ${label}` : 'Camera on'); } catch (e) { $('#gateErr').textContent = e.message; }
    refreshSteps();
  };
  $('#btnScreen').onclick = async () => {
    $('#gateErr').textContent = '';
    try { const surf = await getScreen(); stepDone('stScreen', surf ? 'Entire screen shared' : 'Screen shared (browser could not confirm it is the entire screen)'); }
    catch (e) { $('#gateErr').textContent = e.message; }
    refreshSteps();
  };

  $('#btnStart').onclick = async () => {
    $('#gateErr').textContent = '';
    if (!camLive() || (requireScreen && !screenLive())) { refreshSteps(); $('#gateErr').textContent = 'Camera or screen sharing stopped. Turn it on again.'; return; }
    try { await document.documentElement.requestFullscreen(); }
    catch { $('#gateErr').textContent = 'Fullscreen is required. Please allow it and try again.'; return; }
    const gpu = gpuName();
    if (gpu && VM_GPU.test(gpu)) startFlags.push({ type: 'vm_suspected', detail: gpu.slice(0, 120) });
    try {
      const env = {
        screens: 'isExtended' in screen ? (screen.isExtended ? 'multiple' : 'single') : 'unknown',
        screen: `${screen.width}x${screen.height}`, gpu: gpu.slice(0, 120),
        camera: ((camStream.getVideoTracks()[0] || {}).label || '').slice(0, 80),
        screenShare: screenStream ? ((screenStream.getVideoTracks()[0].getSettings() || {}).displaySurface || 'unknown') : 'off',
      };
      const r = await api('POST', `/api/exams/${examId}/start`, { env });
      attempt = r.attempt; exam = r.exam; questions = r.questions;
      clockOffset = r.attempt.serverNow - Date.now();
    } catch (e) {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      $('#gateErr').textContent = e.message;
      return;
    }
    if (exam.requireScreen && !screenLive()) { location.reload(); return; } // settings changed since joining
    Object.assign(answers, attempt.answers);
    // Restore anything typed but not yet saved before a reload.
    try { const local = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); for (const k in local) if (!(k in attempt.answers)) { answers[k] = local[k]; dirty.add(k); } } catch {}
    started = true;
    $('#gate').classList.add('hidden');
    $('#examUI').classList.remove('hidden');
    $('#title').textContent = exam.title;
    renderNav(); renderQuestion(); updateTabState(attempt.tabSwitches || 0);
    for (const f of startFlags) report(f.type, f.detail);
    startProctoring();
    tick(); setInterval(tick, 1000);
    setInterval(flushAnswers, 5000);
    setInterval(flushEvents, 3000);
  };

  function gpuName() {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    } catch { return ''; }
  }

  // ---------- lost camera / screen: lock the exam until restored ----------
  let blocked = null;
  function onLost(kind) {
    if (finished) return;
    if (!started) { $('#' + (kind === 'camera' ? 'stCam' : 'stScreen')).classList.remove('done'); refreshSteps(); return; }
    if (kind === 'screen' && !exam.requireScreen) return;
    report(kind === 'camera' ? 'camera_off' : 'screen_share_stopped');
    flushEvents();
    blocked = kind;
    $('#blockTitle').textContent = kind === 'camera' ? 'Camera turned off' : 'Screen sharing stopped';
    $('#blockMsg').textContent = kind === 'camera'
      ? 'Your exam is hidden until your camera is back on.'
      : 'Your exam is hidden until you share your entire screen again.';
    $('#blockBtn').textContent = kind === 'camera' ? 'Turn camera on' : 'Share entire screen';
    $('#blockErr').textContent = '';
    $('#block').classList.remove('hidden');
    if (kind === 'camera') $('#camState').textContent = '⚠ Camera stopped';
    else $('#screenState').textContent = '⚠ Screen sharing stopped';
  }
  $('#blockBtn').onclick = async () => {
    $('#blockErr').textContent = '';
    try {
      if (blocked === 'camera') { await getCamera(); $('#camState').textContent = 'Camera on · being proctored'; }
      else await getScreen();
      blocked = null;
      $('#block').classList.add('hidden');
      try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); } catch {}
      snapshot('event', 'restored');
    } catch (e) { $('#blockErr').textContent = e.message; }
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
      ownDialog = true; setTimeout(() => { ownDialog = false; }, 800);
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
    $('#warn').classList.add('hidden'); $('#block').classList.add('hidden');
    if (msg) $('#doneMsg').textContent = msg;
    $('#done').classList.remove('hidden');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  function stopMedia() { for (const s of [camStream, screenStream]) if (s) s.getTracks().forEach((t) => t.stop()); }

  window.addEventListener('beforeunload', (e) => { if (started && !finished) { e.preventDefault(); e.returnValue = ''; } });

  // ---------- proctoring ----------
  function report(type, detail = '', throttleMs = 0) {
    if (finished || !started) return;
    const t = Date.now();
    if (throttleMs && lastEventAt[type] && t - lastEventAt[type] < throttleMs) return;
    lastEventAt[type] = t;
    pendingEvents.push({ type, detail });
  }
  const REASON_MSG = {
    too_many_tab_switches: 'Your exam was submitted automatically because you left the exam (switched tabs or clicked another window) more than allowed.',
    too_many_violations: 'Your exam was submitted automatically because of too many proctoring violations.',
  };
  async function flushEvents() {
    if (finished || !pendingEvents.length) return;
    const events = pendingEvents; pendingEvents = [];
    try {
      const r = await api('POST', `/api/attempts/${attempt.id}/events`, { events });
      attempt.violations = r.violations;
      $('#violState').textContent = r.maxViolations ? `Warnings: ${r.violations} / ${r.maxViolations}` : `Warnings: ${r.violations}`;
      updateTabState(r.tabSwitches);
      if (r.status === 'submitted') finish(REASON_MSG[r.submitReason] || 'Your exam was submitted automatically.');
    } catch (e) {
      if (e.status === 409) finish(e.message); else pendingEvents = events.concat(pendingEvents);
    }
  }

  let tabSwitches = 0, awayTotal = 0, blurAt = 0;
  function tabLimitText(n) {
    const lim = exam.tabSwitchLimit;
    if (lim < 0) return `Times left the exam: ${n}`;
    if (lim === 0) return 'Leaving the exam is not allowed. Switching tabs or clicking another window submits your exam.';
    const left = lim - n;
    return left > 0 ? `Times left the exam: ${n} of ${lim} allowed` : `Times left the exam: ${n} of ${lim}. Leaving again submits your exam.`;
  }
  function updateTabState(n) {
    if (typeof n === 'number') tabSwitches = Math.max(tabSwitches, n);
    $('#tabState').textContent = tabLimitText(tabSwitches) + (awayTotal ? ` · away ${fmtDur(awayTotal)}` : '');
  }

  function warn(msg) {
    if (finished) return;
    $('#warnMsg').textContent = msg + ' This has been recorded and your teacher will see it.';
    const parts = [];
    if (exam.tabSwitchLimit >= 0) parts.push(tabLimitText(tabSwitches));
    if (exam.maxViolations) parts.push(`Your exam is submitted automatically after ${exam.maxViolations} serious violations.`);
    $('#warnCount').textContent = parts.join(' ');
    $('#warn').classList.remove('hidden');
  }
  $('#warnBtn').onclick = async () => {
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); } catch {}
    if (document.fullscreenElement) $('#warn').classList.add('hidden');
  };

  function startProctoring() {
    // Tab switching: cover the exam immediately, capture the screen to see where the student went,
    // and send the event at once so the server can auto-submit even if the student never comes back.
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      lastVisChange = performance.now();
      if (finished) return;
      if (document.hidden) {
        if (blurAt) { screenShot('event', 'after leaving window'); return; } // same departure, already counted
        hiddenAt = Date.now();
        $('#warnMsg').textContent = 'You left the exam tab.';
        $('#warn').classList.remove('hidden');
        report('tab_hidden', 'Left the exam tab');
        // Save answers before the event, because this switch may auto-submit the exam.
        flushAnswers().finally(flushEvents);
        snapshot('event', 'tab switch');
        setTimeout(() => screenShot('event', 'after tab switch'), 1500);
        return;
      }
      if (!hiddenAt) return;
      const secs = Math.round((Date.now() - hiddenAt) / 1000); hiddenAt = 0; awayTotal += secs;
      pendingEvents.push({ type: 'tab_return', awaySec: secs });
      flushEvents();
      updateTabState();
      warn(`You left the exam tab for ${fmtDur(secs)}.`);
    });
    // Clicking any other window (another app, or an overlay drawn on top of the exam) counts as leaving.
    const leftWindow = (how) => {
      if (finished || document.hidden || blurAt || ownDialog || blocked) return;
      blurAt = Date.now();
      $('#warnMsg').textContent = 'You clicked outside the exam window.';
      $('#warn').classList.remove('hidden');
      report('window_blur', how);
      flushAnswers().finally(flushEvents);
      screenShot('event', 'left exam window'); // shows what was clicked, e.g. an overlay in front of the exam
    };
    window.addEventListener('blur', () => setTimeout(() => leftWindow('Focus moved to another window'), 300));
    setInterval(() => { if (!document.hasFocus()) leftWindow('Exam window lost focus'); }, 1000);
    window.addEventListener('focus', () => {
      if (!blurAt || finished || document.hidden) return;
      const secs = Math.round((Date.now() - blurAt) / 1000); blurAt = 0; awayTotal += secs;
      pendingEvents.push({ type: 'tab_return', awaySec: secs });
      flushEvents();
      updateTabState();
      warn(`You left the exam window for ${fmtDur(secs)}.`);
    });
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && !finished && !blocked) { report('fullscreen_exit'); warn('You exited fullscreen.'); }
    });
    for (const t of ['copy', 'cut', 'paste']) document.addEventListener(t, (e) => { e.preventDefault(); report(t, '', 2000); });
    document.addEventListener('contextmenu', (e) => { e.preventDefault(); report('right_click', '', 2000); });
    document.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const blockedKey = (mod && ['c', 'v', 'x', 'p', 's', 'u', 'a', 'f'].includes(k)) || k === 'f12' || k === 'printscreen'
        || (mod && e.shiftKey && ['i', 'j', 'c'].includes(k));
      if (blockedKey) { e.preventDefault(); report('blocked_key', `${mod ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`, 1000); }
    });
    window.addEventListener('keyup', (e) => { if (e.key === 'PrintScreen') { report('blocked_key', 'PrintScreen'); try { navigator.clipboard.writeText(''); } catch {} } });

    // Multiple monitors (Chromium only).
    if ('isExtended' in screen) {
      const chk = () => { if (screen.isExtended) { report('multi_monitor', 'Extended display detected', 60000); } };
      chk(); setInterval(chk, 10000);
      if (screen.addEventListener) screen.addEventListener('change', chk);
    }

    // A side panel (often used by AI extensions) or docked dev tools makes the fullscreen page narrower.
    window.addEventListener('resize', () => {
      if (document.fullscreenElement && window.innerWidth < screen.width - 60) {
        report('page_resized', `Page width ${window.innerWidth}px of ${screen.width}px`, 15000);
        screenShot('event', 'page narrowed');
      }
    });

    watchPageInjection();
    watchFrameTiming();

    // Face detection where the browser supports it. Otherwise the teacher reviews photos.
    if ('FaceDetector' in window) { try { faceDetector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 5 }); } catch {} }

    setTimeout(() => { snapshot('start', 'exam start'); screenShot('start', 'exam start'); }, 1500);
    setInterval(() => { snapshot('periodic'); screenShot('periodic'); }, exam.snapshotSec * 1000);
    if (faceDetector) setInterval(checkFaces, 5000);
    if (screenStream && window.ScreenCheck) scheduleScreenCheck(5000);

    startNoiseMonitor();
  }

  // Extensions add their own elements (answer popups, side widgets, frames) to the page.
  // Everything the exam page itself shows lives in these known containers.
  function watchPageInjection() {
    const OWN = new Set(['gate', 'block', 'warn', 'done', 'examUI', 'canvas', 'canary']);
    const describe = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/)[0] : ''}`.slice(0, 80);
    const foreignTop = (el) => el.nodeType === 1 && !OWN.has(el.id) && el.tagName !== 'SCRIPT' && el.tagName !== 'NOSCRIPT';
    const flag = (el) => report('page_injection', describe(el), 10000);
    // Anything already injected before the exam started.
    [...document.body.children].filter(foreignTop).forEach(flag);
    [...document.head.children].filter((el) => el.tagName === 'STYLE' || (el.tagName === 'SCRIPT') || (el.tagName === 'LINK' && !/\/app\.css$/.test(el.getAttribute('href') || ''))).forEach(flag);
    document.querySelectorAll('iframe').forEach(flag);
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        const parent = m.target;
        if (n.tagName === 'IFRAME' || (n.shadowRoot && !OWN.has(n.id))) flag(n);
        else if ((parent === document.body || parent === document.documentElement) && foreignTop(n)) flag(n);
        else if (parent === document.head && n.tagName !== 'TITLE') flag(n);
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  // Browsers stop drawing hidden pages. If drawing stopped for several seconds without a
  // visibility event, something hid the page from the exam (for example an extension that fakes tab visibility).
  let lastVisChange = performance.now();
  function watchFrameTiming() {
    let last = performance.now();
    const loop = (t) => {
      const gap = t - last;
      if (gap > 3000 && !document.hidden && t - lastVisChange > gap && !finished) {
        report('hidden_timing', `Page was not drawn for ${Math.round(gap / 1000)} s without a tab-switch event`, 10000);
      }
      last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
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
    else { noFaceStreak = 0; if (!blocked) $('#camState').textContent = 'Camera on · being proctored'; }
    if (n > 1) { report('multiple_faces', `${n} faces`, 30000); snapshot('event', 'multiple faces'); }
  }

  async function upload(body) {
    try { await api('POST', `/api/attempts/${attempt.id}/snapshot`, body); }
    catch (e) { if (e.status === 409) finish(e.message); }
  }

  let lastEventSnap = 0;
  async function snapshot(kind, note = '') {
    if (finished || !camLive()) return;
    if (kind === 'event') { if (Date.now() - lastEventSnap < 10000) return; lastEventSnap = Date.now(); }
    const v = $('#cam');
    if (!v.videoWidth) return;
    const c = $('#canvas'), ctx = c.getContext('2d');
    ctx.drawImage(v, 0, 0, c.width, c.height);
    const faces = await countFaces();
    await upload({ image: c.toDataURL('image/jpeg', 0.6), kind, faces, note, source: 'camera' });
  }

  // Screen captures come from the shared-screen track, so they also work while the exam tab is hidden.
  let lastEventScreen = 0;
  async function screenShot(kind, note = '') {
    if (finished || !screenLive()) return;
    if (kind === 'event') { if (Date.now() - lastEventScreen < 5000) return; lastEventScreen = Date.now(); }
    const track = screenStream.getVideoTracks()[0];
    let src = null;
    try { if ('ImageCapture' in window) src = await new window.ImageCapture(track).grabFrame(); } catch {}
    const v = $('#screenVideo');
    if (!src && v.videoWidth) src = v;
    if (!src) return;
    const w = src.width || src.videoWidth, h = src.height || src.videoHeight;
    if (!w || !h) return;
    const scale = Math.min(1, 1280 / w);
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    await upload({ image: c.toDataURL('image/jpeg', 0.5), kind, note, source: 'screen' });
  }

  // ---------- screen integrity check ----------
  // For a moment the page covers the whole screen with one colour and looks at the shared screen.
  // Anything else visible was drawn on top of the browser by another program (AI answer overlays
  // that are never clicked fire no browser event, but they do show up here).
  function scheduleScreenCheck(ms) {
    setTimeout(async () => {
      if (finished) return;
      await checkScreen().catch(() => {});
      scheduleScreenCheck(15000 + Math.random() * 20000);
    }, ms);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  async function grabScreen(maxW) {
    const track = screenStream && screenStream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') return null;
    let src = null;
    try { if ('ImageCapture' in window) src = await new window.ImageCapture(track).grabFrame(); } catch {}
    const v = $('#screenVideo');
    if (!src && v.videoWidth) src = v;
    if (!src) return null;
    const w = src.width || src.videoWidth, h = src.height || src.videoHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, maxW / w);
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext('2d', { willReadFrequently: true }).drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    return c;
  }
  let screenChecking = false, overlaySeen = 0, mismatchSeen = 0;
  async function checkScreen() {
    if (screenChecking || finished || blocked || !screenLive() || document.hidden || blurAt || !document.fullscreenElement) return;
    screenChecking = true;
    const canary = $('#canary');
    let result = null, evidence = null;
    try {
      canary.classList.remove('hidden');
      await nextFrame();
      // The capture runs a little behind the page: wait until the colour shows up in it.
      for (let i = 0; i < 12 && !finished; i++) {
        await sleep(i ? 120 : 60);
        const c = await grabScreen(1280);
        if (!c) break;
        const small = document.createElement('canvas');
        small.width = 320; small.height = Math.max(1, Math.round(320 * c.height / c.width));
        const sctx = small.getContext('2d', { willReadFrequently: true });
        sctx.drawImage(c, 0, 0, small.width, small.height);
        const r = ScreenCheck.analyze(sctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height);
        result = r; evidence = c;
        if (r.match >= ScreenCheck.COVER_READY) break;
      }
    } finally {
      canary.classList.add('hidden');
      screenChecking = false;
    }
    if (!result || finished || document.hidden || blurAt) return;
    if (result.match < ScreenCheck.COVER_READY) {
      // The shared screen never showed the exam: another monitor or a frozen capture.
      if (++mismatchSeen >= 2) {
        report('screen_mismatch', `Only ${Math.round(result.match * 100)}% of the shared screen showed the exam`, 60000);
        if (evidence) upload({ image: evidence.toDataURL('image/jpeg', 0.5), kind: 'event', note: 'shared screen does not show the exam', source: 'screen' });
        mismatchSeen = 0;
      }
      return;
    }
    mismatchSeen = 0;
    if (result.foreign >= ScreenCheck.FOREIGN_FLAG) {
      // Check again shortly so a passing notification is not flagged.
      if (++overlaySeen === 1) { setTimeout(() => checkScreen().catch(() => {}), 8000); return; }
      report('screen_overlay', `${Math.round(result.foreign * 100)}% of the screen covered by another window (${result.where})`, 30000);
      if (evidence) upload({ image: evidence.toDataURL('image/jpeg', 0.6), kind: 'event', note: 'something drawn over the exam (screen check)', source: 'screen' });
    }
    overlaySeen = 0;
  }

  function startNoiseMonitor() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ac = new AC();
      const src = ac.createMediaStreamSource(camStream);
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

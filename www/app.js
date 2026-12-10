const CDN = 'https://justadudewhohacks.github.io/face-api.js/models';
const $ = id => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
const SECURE_KEYS = ['fa_students', 'fa_attendance'];
let vaultKey = null, unlocked = false, writeQ = Promise.resolve(), hiddenAt = 0;
function save(k, v) {
  if (!SECURE_KEYS.includes(k)) { localStorage.setItem(k, JSON.stringify(v)); return; }
  writeQ = writeQ.then(async () => { if (vaultKey) localStorage.setItem(k + '_enc', await seal(v)); }).catch(() => {});
}
const normalize = s => s.descriptors ? s : { id: s.id, name: s.name, roll: s.roll, descriptors: [s.descriptor] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const today = () => new Date().toLocaleDateString('en-CA');
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NEON = '#2bff88', RED = '#ff5d7a';

let students = [], attendance = [];
let settings = Object.assign({ light: false, live: true, sound: true, voice: true, facing: 'user', lockAfter: 60, secure: true, blink: 0.82 }, load('fa_settings', {}));
let modelsReady = false, scanning = true, enrolling = false, activeTab = 'scan';
let matcher = null, pending = null, cooldownUntil = 0, editId = null, delArmed = false, actx = null;

const video = $('video'), overlay = $('overlay'), statusEl = $('status'), banner = $('scanBanner');
const detectFast = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.3 });
const detectLive = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.3 });
const detectBig = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 });

window.addEventListener('DOMContentLoaded', async () => {
  $('dateFilter').value = today();
  applySettings();
  showLock();
  try {
    const nets = [faceapi.nets.tinyFaceDetector, faceapi.nets.faceLandmark68Net, faceapi.nets.faceRecognitionNet];
    try { await Promise.all(nets.map(n => n.loadFromUri('models'))); } // bundled copy (offline)
    catch (e) { await Promise.all(nets.map(n => n.loadFromUri(CDN))); } // online fallback
    modelsReady = true;
    setReadyStatus();
    renderLists();
    scanLoop();
  } catch (e) { statusEl.textContent = 'Could not load face models. Check your internet connection.'; }
});

/* ---------- camera ---------- */
async function startCamera() {
  try {
    if (video.srcObject) video.srcObject.getTracks().forEach(t => t.stop());
    video.srcObject = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: settings.facing }, width: { ideal: 480 }, height: { ideal: 640 } }, audio: false });
    video.classList.toggle('rear', settings.facing === 'environment');
    $('flipBtn').textContent = settings.facing === 'user' ? 'Use back camera' : 'Use front camera';
  } catch (e) { statusEl.textContent = 'Camera blocked. Allow camera permission and restart the app.'; }
}
async function flipCamera() {
  settings.facing = settings.facing === 'user' ? 'environment' : 'user';
  save('fa_settings', settings); pending = null; await startCamera();
}

/* ---------- settings, sound, voice ---------- */
function applySettings() {
  document.documentElement.dataset.theme = settings.light ? 'light' : 'dark';
  $('setLight').checked = settings.light; $('setLive').checked = settings.live;
  $('setSound').checked = settings.sound; $('setVoice').checked = settings.voice;
  $('setBlink').value = String(settings.blink); $('setSecure').checked = settings.secure; $('setLock').value = String(settings.lockAfter);
  if (window.AndroidExport && window.AndroidExport.setSecure) window.AndroidExport.setSecure(!!settings.secure);
}
function saveSettings() {
  settings.light = $('setLight').checked; settings.live = $('setLive').checked;
  settings.sound = $('setSound').checked; settings.voice = $('setVoice').checked;
  settings.blink = +$('setBlink').value; settings.secure = $('setSecure').checked; settings.lockAfter = +$('setLock').value;
  save('fa_settings', settings); applySettings();
  if (settings.sound) chime(); 
}
function chime(force) {
  if (!settings.sound && !force) return 'off';
  let note = 'ok';
  if (window.AndroidExport && window.AndroidExport.notifySound) {
    note = window.AndroidExport.notifySound();
    if (note === 'ok') return note;
  }
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume();
    [[880, 0], [1318.5, 0.15]].forEach(([f, t]) => {
      const o = actx.createOscillator(), g = actx.createGain(), s = actx.currentTime + t;
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(0.35, s + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, s + 0.55); o.start(s); o.stop(s + 0.6);
    });
    return note === 'ok' ? 'ok (browser)' : note + ', used browser chime';
  } catch (e) { return 'failed: ' + e.message; }
}
function speak(text, force) {
  if (!settings.voice && !force) return 'off';
  try {
    if (window.AndroidExport && window.AndroidExport.speak) return window.AndroidExport.speak(text);
    if (window.speechSynthesis) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); return 'ok (browser)'; }
    return 'not supported';
  } catch (e) { return 'failed: ' + e.message; }
}
function testSound() {
  const r1 = chime(true);
  setTimeout(() => { statusEl.textContent = `Sound: ${r1}. Voice: ${speak('Welcome, test', true)}`; }, 900);
}

document.addEventListener('touchstart', () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch (e) {} }, { once: true });

/* ---------- tabs ---------- */
function showTab(tab) {
  activeTab = tab; pending = null;
  document.querySelectorAll('.tab').forEach((t, i) => t.classList.toggle('active', ['scan', 'add', 'records', 'settings'][i] === tab));
  $('camCard').classList.toggle('hidden', tab === 'records' || tab === 'settings');
  $('scanSection').classList.toggle('hidden', tab !== 'scan');
  $('addSection').classList.toggle('hidden', tab !== 'add');
  $('recordsSection').classList.toggle('hidden', tab !== 'records');
  $('settingsSection').classList.toggle('hidden', tab !== 'settings');
  if (tab === 'records') renderLists();
  updateLens();
}
function updateLens() { $('camWrap').classList.toggle('idle', !(scanning && activeTab === 'scan')); }
function toggleScan() {
  scanning = !scanning; pending = null;
  $('scanToggleBtn').textContent = scanning ? 'Pause scanner' : 'Resume scanner'; updateLens();
}

/* ---------- drawing ---------- */
function drawFace(box, color) {
  const ctx = overlay.getContext('2d');
  overlay.width = video.videoWidth; overlay.height = video.videoHeight;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!box) return;
  const x = settings.facing === 'user' ? overlay.width - box.x - box.width : box.x;
  ctx.strokeStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 14; ctx.lineWidth = 3;
  ctx.strokeRect(x, box.y, box.width, box.height);
}
function setBanner(text, color) { banner.textContent = text; banner.style.color = color || ''; }
function showPrompt(t) { const p = $('prompt'); p.textContent = t || ''; p.classList.toggle('hidden', !t); }

/* ---------- enrollment (5 angles) ---------- */
const STEPS = ['Look straight at the camera', 'Turn slightly left', 'Turn slightly right', 'Tilt your chin up a little', 'Smile'];
async function enrollStudent() {
  if (enrolling) return;
  if (!modelsReady) { statusEl.textContent = 'Face models are still loading. Try again in a moment.'; return; }
  const name = $('stuName').value.trim(), roll = $('stuRoll').value.trim();
  if (!name || !roll) { statusEl.textContent = 'Enter both a name and a roll number.'; return; }
  if (students.some(s => s.roll.toLowerCase() === roll.toLowerCase())) { statusEl.textContent = 'That roll number is already enrolled.'; return; }
  enrolling = true; const descriptors = [];
  for (let i = 0; i < STEPS.length; i++) {
    showPrompt(`${i + 1}/${STEPS.length}  ${STEPS[i]}`); await sleep(1300);
    let d = null;
    for (let t = 0; t < 8 && !d; t++) {
      d = await faceapi.detectSingleFace(video, detectBig()).withFaceLandmarks().withFaceDescriptor();
      if (d) drawFace(d.detection.box, NEON); else await sleep(250);
    }
    if (!d) { enrolling = false; showPrompt(''); drawFace(null);
      statusEl.textContent = 'Lost the face. Move closer, add light and try again.'; return; }
    descriptors.push(Array.from(d.descriptor)); chime();
  }
  enrolling = false; showPrompt(''); drawFace(null);
  students.push({ id: Date.now().toString(), name, roll, descriptors }); save('fa_students', students);
  $('stuName').value = ''; $('stuRoll').value = '';
  statusEl.textContent = `Saved ${name} (${roll})`; renderLists();
}

/* ---------- scanning with blink check ---------- */
function rebuildMatcher() {
  matcher = students.length ? new faceapi.FaceMatcher(
    students.map(s => new faceapi.LabeledFaceDescriptors(s.id, s.descriptors.map(d => new Float32Array(d)))), 0.55) : null;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const eyeOpen = p => (dist(p[1], p[5]) + dist(p[2], p[4])) / (2 * dist(p[0], p[3]));
const openness = l => (eyeOpen(l.getLeftEye()) + eyeOpen(l.getRightEye())) / 2;
const alreadyIn = (id, date) => attendance.some(a => a.studentId === id && a.date === date);

async function scanLoop() {
  if (unlocked && modelsReady && video.readyState === 4 && !enrolling) {
    try {
      if (activeTab === 'add' || (activeTab === 'scan' && scanning && !matcher)) {
        const det = await faceapi.detectSingleFace(video, detectFast());
        drawFace(det ? det.box : null, NEON);
        if (activeTab === 'scan') setBanner('Add a student first, then scan faces here');
      } else if (activeTab === 'scan' && scanning && pending) {
        const p = pending;
        const d = await faceapi.detectSingleFace(video, detectLive()).withFaceLandmarks();
        if (d) {
          drawFace(d.detection.box, NEON);
          const o = openness(d.landmarks);
          if (p.hist.length < 4) { p.hist.push(o); setBanner('Hold still and look at the camera', NEON); }
          else {
            const ratio = o / Math.max(...p.hist), thr = settings.blink;
            if (!p.closed) {
              p.hist.push(o); if (p.hist.length > 10) p.hist.shift();
              if (ratio < thr) { p.closed = true; p.closedAt = Date.now(); }
              setBanner(`Blink once, slowly (eyes ${Math.round(ratio * 100)}%)`, NEON);
            } else if (ratio >= thr + 0.06) {
              pending = null; checkIn(p.stu); cooldownUntil = Date.now() + 2000;   // blink confirmed
            } else if (Date.now() - p.closedAt > 1500) { p.closed = false; p.hist = []; } // eyes stayed low: probably looking down
          }
        } else drawFace(null);
        if (pending && Date.now() > pending.until) { pending = null; setBanner('Blink not detected. Try again.', RED); cooldownUntil = Date.now() + 1500; }
      } else if (activeTab === 'scan' && scanning && Date.now() >= cooldownUntil) {
        const d = await faceapi.detectSingleFace(video, detectFast()).withFaceLandmarks().withFaceDescriptor();
        if (!d) { drawFace(null); setBanner('Looking for a face...'); }
        else {
          const m = matcher.findBestMatch(d.descriptor), stu = students.find(s => s.id === m.label);
          drawFace(d.detection.box, stu ? NEON : RED);
          if (!stu) { setBanner('Face not recognized', RED); cooldownUntil = Date.now() + 800; }
          else if (alreadyIn(stu.id, today())) { setBanner(`Already marked today: ${stu.name}`, NEON); cooldownUntil = Date.now() + 2000; }
          else if (settings.live) { pending = { stu, until: Date.now() + 9000, hist: [], closed: false, closedAt: 0 }; setBanner(`Hi ${stu.name.split(' ')[0]}, blink once to confirm`, NEON); }
          else { checkIn(stu); cooldownUntil = Date.now() + 2000; }
        }
      }
    } catch (e) { /* skip frame */ }
  }
  setTimeout(scanLoop, pending ? 0 : 100);
}

function checkIn(stu) {
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  attendance.unshift({ studentId: stu.id, name: stu.name, roll: stu.roll, date: today(), time, status: 'Present', method: 'face' });
  save('fa_attendance', attendance);
  setBanner(`Marked present: ${stu.name} at ${time}`, NEON); chime(); setTimeout(() => speak(`Welcome, ${stu.name}`), 900);
}

/* ---------- manual override ---------- */
function markPresent(id) {
  const s = students.find(x => x.id === id), date = $('dateFilter').value || today();
  if (!s || alreadyIn(id, date)) return;
  const time = date === today() ? new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '-';
  attendance.unshift({ studentId: id, name: s.name, roll: s.roll, date, time, status: 'Present', method: 'manual' });
  save('fa_attendance', attendance); renderLists();
}
function markAbsent(id) {
  const date = $('dateFilter').value || today();
  attendance = attendance.filter(a => !(a.studentId === id && a.date === date));
  save('fa_attendance', attendance); renderLists();
}

/* ---------- lists ---------- */
function renderLists() {
  rebuildMatcher();
  const date = $('dateFilter').value || today();
  const logs = attendance.filter(a => a.date === date);
  const inIds = new Set(logs.map(a => a.studentId));
  const absent = students.filter(s => !inIds.has(s.id));
  const ini = n => esc((n || '?').trim().charAt(0).toUpperCase());
  const row = (n, sub, btn, off) => `<div class="item"><div class="avatar${off ? ' off' : ''}">${ini(n)}</div><div class="info"><strong>${esc(n)}</strong><small>${esc(sub)}</small></div>${btn}</div>`;

  $('presentCount').textContent = logs.length; $('absentCount').textContent = absent.length;
  $('attendanceList').innerHTML = logs.length ? logs.map(a =>
    row(a.name, `${a.roll} • ${a.time}${a.method === 'manual' ? ' • manual' : ''}`,
      `<button class="btn sm bad" onclick="markAbsent('${a.studentId}')">Mark absent</button>`)).join('')
    : '<p class="empty">No one is marked present on this date.</p>';
  $('absentList').innerHTML = absent.length ? absent.map(s =>
    row(s.name, s.roll, `<button class="btn sm" onclick="markPresent('${s.id}')">Mark present</button>`, true)).join('')
    : `<p class="empty">${students.length ? 'Everyone is present.' : 'No students enrolled yet.'}</p>`;

  const q = ($('stuSearch').value || '').trim().toLowerCase();
  const list = students.filter(s => !q || s.name.toLowerCase().includes(q) || s.roll.toLowerCase().includes(q));
  $('stuCount').textContent = students.length;
  $('studentList').innerHTML = list.length ? list.map(s =>
    row(s.name, s.roll, `<button class="btn sm sec" onclick="openEdit('${s.id}')">Edit</button>`)).join('')
    : `<p class="empty">${students.length ? 'No match.' : 'No students yet. Use the Add tab to enroll one.'}</p>`;
}

/* ---------- edit student ---------- */
function openEdit(id) {
  const s = students.find(x => x.id === id); if (!s) return;
  editId = id; delArmed = false; $('delBtn').textContent = 'Delete';
  $('editName').value = s.name; $('editRoll').value = s.roll; $('editModal').classList.remove('hidden');
}
function closeEdit() { $('editModal').classList.add('hidden'); editId = null; }
function saveEdit() {
  const name = $('editName').value.trim(), roll = $('editRoll').value.trim();
  if (!name || !roll) return;
  if (students.some(s => s.id !== editId && s.roll.toLowerCase() === roll.toLowerCase())) { statusEl.textContent = 'That roll number is already used.'; return; }
  const s = students.find(x => x.id === editId); s.name = name; s.roll = roll;
  attendance.forEach(a => { if (a.studentId === editId) { a.name = name; a.roll = roll; } });
  save('fa_students', students); save('fa_attendance', attendance); closeEdit(); renderLists();
}
function deleteFromModal() {
  if (!delArmed) { delArmed = true; $('delBtn').textContent = 'Tap again to delete'; return; }
  students = students.filter(s => s.id !== editId); save('fa_students', students); closeEdit(); renderLists();
}

/* ---------- export ---------- */
function exportCSV(all) {
  const date = $('dateFilter').value || today();
  const rows = [all ? ['Name', 'Roll Number', 'Date', 'Time', 'Status'] : ['Name', 'Roll Number', 'Date', 'Time', 'Status']];
  if (all) attendance.forEach(a => rows.push([a.name, a.roll, a.date, a.time, 'Present']));
  else students.forEach(s => { const a = attendance.find(x => x.studentId === s.id && x.date === date);
    rows.push([s.name, s.roll, date, a ? a.time : '', a ? 'Present' : 'Absent']); });
  if (rows.length < 2) { statusEl.textContent = 'Nothing to export yet.'; return; }
  const q = v => `"${String(v).replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + rows.map(r => r.map(q).join(',')).join('\n');
  const fileName = all ? `attendance_all_${today()}.csv` : `attendance_${date}.csv`;
  if (window.AndroidExport) { statusEl.textContent = window.AndroidExport.saveCsv(fileName, csv); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
}

/* ---------- security: password lock + AES-256-GCM encryption ---------- */
const te = new TextEncoder(), td = new TextDecoder();
const toB64 = u8 => { let t = ''; for (let i = 0; i < u8.length; i += 8192) t += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(t); };
const fromB64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
async function deriveKey(pw, salt) {
  const m = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, m,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey, te.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return toB64(out);
}
async function open(text) {
  const b = fromB64(text);
  return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, vaultKey, b.slice(12))));
}
function setReadyStatus() {
  if (modelsReady) statusEl.textContent = unlocked ? `Ready, ${students.length} student(s) enrolled` : 'Locked';
}
function showLock() {
  const setup = !localStorage.getItem('fa_vault');
  $('lock').classList.remove('hidden');
  $('lockTitle').textContent = setup ? 'Create a password' : 'App locked';
  $('lockHint').textContent = setup ? 'This password encrypts all student data on this phone. If you forget it, the data cannot be recovered.' : 'Enter your password to continue.';
  $('lockPw2').classList.toggle('hidden', !setup); $('resetBtn').classList.toggle('hidden', setup);
  $('lockBtn').textContent = setup ? 'Create password' : 'Unlock';
  $('lockPw').value = ''; $('lockPw2').value = ''; $('lockErr').textContent = '';
  $('resetBtn').dataset.arm = ''; $('resetBtn').textContent = 'Forgot password? Erase all app data';
}
async function persistAll() {
  await writeQ;
  localStorage.setItem('fa_students_enc', await seal(students));
  localStorage.setItem('fa_attendance_enc', await seal(attendance));
}
async function submitLock() {
  if (!window.crypto || !crypto.subtle) { $('lockErr').textContent = 'Encryption is not available on this device.'; return; }
  const pw = $('lockPw').value, setup = !localStorage.getItem('fa_vault'), btn = $('lockBtn');
  $('lockErr').textContent = ''; btn.disabled = true;
  try {
    if (setup) {
      if (pw.length < 6) throw new Error('Use at least 6 characters.');
      if (pw !== $('lockPw2').value) throw new Error('Passwords do not match.');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      vaultKey = await deriveKey(pw, salt);
      students = load('fa_students', []).map(normalize); attendance = load('fa_attendance', []); // migrate old plain data
      localStorage.setItem('fa_vault', JSON.stringify({ salt: toB64(salt), check: await seal('ok') }));
      await persistAll();
      localStorage.removeItem('fa_students'); localStorage.removeItem('fa_attendance');
    } else {
      const f = load('fa_fail', { n: 0, until: 0 }), wait = f.until - Date.now();
      if (wait > 0) throw new Error(`Too many attempts. Try again in ${Math.ceil(wait / 1000)}s.`);
      const v = load('fa_vault', null);
      vaultKey = await deriveKey(pw, fromB64(v.salt));
      try { await open(v.check); }
      catch (e) {
        vaultKey = null; f.n++; f.until = f.n >= 5 ? Date.now() + Math.min(30000 * 2 ** (f.n - 5), 900000) : 0;
        save('fa_fail', f); throw new Error('Wrong password.');
      }
      save('fa_fail', { n: 0, until: 0 });
      const rs = localStorage.getItem('fa_students_enc'), ra = localStorage.getItem('fa_attendance_enc');
      students = rs ? (await open(rs)).map(normalize) : []; attendance = ra ? await open(ra) : [];
    }
    unlocked = true; $('lock').classList.add('hidden'); setReadyStatus(); renderLists(); startCamera();
  } catch (e) { $('lockErr').textContent = e.message; }
  btn.disabled = false;
}
async function lockNow() {
  if (!unlocked) return;
  unlocked = false; pending = null; await writeQ;
  vaultKey = null; students = []; attendance = [];
  if (video.srcObject) { video.srcObject.getTracks().forEach(t => t.stop()); video.srcObject = null; }
  closeEdit(); $('editName').value = ''; $('editRoll').value = ''; $('pwModal').classList.add('hidden');
  showTab('scan'); renderLists(); setReadyStatus(); showLock();
}
function resetApp() {
  const b = $('resetBtn');
  if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.textContent = 'Tap again to erase ALL data'; return; }
  Object.keys(localStorage).filter(k => k.startsWith('fa_')).forEach(k => localStorage.removeItem(k));
  location.reload();
}
function openPw() { ['pwCur', 'pwNew', 'pwNew2'].forEach(i => $(i).value = ''); $('pwErr').textContent = ''; $('pwModal').classList.remove('hidden'); }
async function changePassword() {
  const cur = $('pwCur').value, nw = $('pwNew').value, err = $('pwErr'), old = vaultKey;
  err.textContent = '';
  if (nw.length < 6) { err.textContent = 'Use at least 6 characters.'; return; }
  if (nw !== $('pwNew2').value) { err.textContent = 'New passwords do not match.'; return; }
  try {
    await writeQ;
    const v = load('fa_vault', null);
    vaultKey = await deriveKey(cur, fromB64(v.salt));
    try { await open(v.check); } catch (e) { vaultKey = old; err.textContent = 'Current password is wrong.'; return; }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    vaultKey = await deriveKey(nw, salt);
    const check = await seal('ok'), s = await seal(students), a = await seal(attendance);
    localStorage.setItem('fa_vault', JSON.stringify({ salt: toB64(salt), check }));
    localStorage.setItem('fa_students_enc', s); localStorage.setItem('fa_attendance_enc', a);
    $('pwModal').classList.add('hidden'); statusEl.textContent = 'Password changed.';
  } catch (e) { vaultKey = old; err.textContent = 'Could not change the password.'; }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); if (settings.lockAfter === 0) lockNow(); }
  else if (unlocked && settings.lockAfter > 0 && Date.now() - hiddenAt >= settings.lockAfter * 1000) lockNow();
});
['lockPw', 'lockPw2'].forEach(i => $(i).addEventListener('keydown', e => { if (e.key === 'Enter') submitLock(); }));

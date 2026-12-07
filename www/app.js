const CDN = 'https://justadudewhohacks.github.io/face-api.js/models';
const $ = id => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const today = () => new Date().toLocaleDateString('en-CA');
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NEON = '#2bff88', RED = '#ff5d7a';

let students = load('fa_students', []).map(s => s.descriptors ? s : { id: s.id, name: s.name, roll: s.roll, descriptors: [s.descriptor] });
let attendance = load('fa_attendance', []);
let settings = Object.assign({ light: false, live: true, sound: true, voice: true, facing: 'user' }, load('fa_settings', {}));
let modelsReady = false, scanning = true, enrolling = false, activeTab = 'scan';
let matcher = null, pending = null, cooldownUntil = 0, editId = null, delArmed = false, actx = null;

const video = $('video'), overlay = $('overlay'), statusEl = $('status'), banner = $('scanBanner');
const detectFast = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.3 });
const detectBig = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 });

window.addEventListener('DOMContentLoaded', async () => {
  $('dateFilter').value = today();
  applySettings();
  await startCamera();
  try {
    const nets = [faceapi.nets.tinyFaceDetector, faceapi.nets.faceLandmark68Net, faceapi.nets.faceRecognitionNet];
    try { await Promise.all(nets.map(n => n.loadFromUri('models'))); } // bundled copy (offline)
    catch (e) { await Promise.all(nets.map(n => n.loadFromUri(CDN))); } // online fallback
    modelsReady = true;
    statusEl.textContent = `Ready, ${students.length} student(s) enrolled`;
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
}
function saveSettings() {
  settings.light = $('setLight').checked; settings.live = $('setLive').checked;
  settings.sound = $('setSound').checked; settings.voice = $('setVoice').checked;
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
  if (modelsReady && video.readyState === 4 && !enrolling) {
    try {
      if (activeTab === 'add' || (activeTab === 'scan' && scanning && !matcher)) {
        const det = await faceapi.detectSingleFace(video, detectFast());
        drawFace(det ? det.box : null, NEON);
        if (activeTab === 'scan') setBanner('Add a student first, then scan faces here');
      } else if (activeTab === 'scan' && scanning && pending) {
        const d = await faceapi.detectSingleFace(video, detectFast()).withFaceLandmarks();
        if (d) {
          drawFace(d.detection.box, NEON);
          const o = openness(d.landmarks);
          pending.max = Math.max(pending.max, o);
          if (o < pending.max * 0.78) pending.closed = true;
          else if (pending.closed) { const s = pending.stu; pending = null; checkIn(s); cooldownUntil = Date.now() + 2000; }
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
          else if (settings.live) { pending = { stu, until: Date.now() + 6000, max: 0, closed: false }; setBanner(`Hi ${stu.name.split(' ')[0]}, blink once to confirm`, NEON); }
          else { checkIn(stu); cooldownUntil = Date.now() + 2000; }
        }
      }
    } catch (e) { /* skip frame */ }
  }
  setTimeout(scanLoop, 100);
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

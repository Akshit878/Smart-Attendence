const MODEL_URL = 'https://justadudewhohacks.github.io/face-api.js/models';
let students = JSON.parse(localStorage.getItem('fa_students') || '[]');
let attendance = JSON.parse(localStorage.getItem('fa_attendance') || '[]');
let modelsReady = false;
let scanning = true;
let activeTab = 'scan';

const video = document.getElementById('video');
const overlay = document.getElementById('overlay');
const statusEl = document.getElementById('status');
const scanBanner = document.getElementById('scanBanner');

window.addEventListener('DOMContentLoaded', async () => {
  await startCamera();
  try {
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
    ]);
    modelsReady = true;
    statusEl.textContent = `Ready, ${students.length} student(s) enrolled`;
    renderLists();
    scanLoop();
  } catch (err) {
    statusEl.textContent = 'Could not load face models. Check your internet connection.';
  }
});

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 640 } },
      audio: false
    });
    video.srcObject = stream;
  } catch (e) {
    statusEl.textContent = 'Camera blocked. Allow camera permission and restart app.';
  }
}

function showTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab').forEach((t, i) => {
    t.classList.toggle('active', ['scan', 'add', 'records'][i] === tab);
  });
  document.getElementById('camCard').classList.toggle('hidden', tab === 'records');
  document.getElementById('scanSection').classList.toggle('hidden', tab !== 'scan');
  document.getElementById('addSection').classList.toggle('hidden', tab !== 'add');
  document.getElementById('recordsSection').classList.toggle('hidden', tab !== 'records');
  if (tab === 'records') renderLists();
  updateLens();
}

function updateLens() {
  document.getElementById('camWrap').classList.toggle('idle', !(scanning && activeTab === 'scan'));
}

function toggleScan() {
  scanning = !scanning;
  document.getElementById('scanToggleBtn').textContent = scanning ? 'Pause scanner' : 'Resume scanner';
  updateLens();
}

const NEON = '#2bff88';
const RED = '#ff5d7a';
const detectFast = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.3 });
const detectEnroll = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let matcher = null;
let enrolling = false;
let cooldownUntil = 0;

function rebuildMatcher() {
  matcher = students.length
    ? new faceapi.FaceMatcher(
        students.map(s => new faceapi.LabeledFaceDescriptors(s.id, [new Float32Array(s.descriptor)])),
        0.55
      )
    : null;
}

function drawFace(box, color) {
  const ctx = overlay.getContext('2d');
  overlay.width = video.videoWidth;
  overlay.height = video.videoHeight;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!box) return;
  const x = overlay.width - box.x - box.width; // video is mirrored
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  ctx.lineWidth = 3;
  ctx.strokeRect(x, box.y, box.width, box.height);
}

function setBanner(text, color) {
  scanBanner.textContent = text;
  scanBanner.style.color = color || '';
}

async function enrollStudent() {
  if (enrolling) return;
  if (!modelsReady) { statusEl.textContent = 'Face models are still loading. Try again in a moment.'; return; }
  const name = document.getElementById('stuName').value.trim();
  const roll = document.getElementById('stuRoll').value.trim();
  if (!name || !roll) { statusEl.textContent = 'Enter both a name and a roll number.'; return; }

  enrolling = true;
  let detection = null;
  for (let i = 1; i <= 8 && !detection; i++) {
    statusEl.textContent = `Looking for your face... hold still (${i}/8)`;
    detection = await faceapi
      .detectSingleFace(video, detectEnroll())
      .withFaceLandmarks()
      .withFaceDescriptor();
    if (!detection) await sleep(250);
  }
  enrolling = false;

  if (!detection) {
    statusEl.textContent = 'No face found. Face the camera, move closer, add light and try again.';
    return;
  }

  students.push({ id: Date.now().toString(), name, roll, descriptor: Array.from(detection.descriptor) });
  localStorage.setItem('fa_students', JSON.stringify(students));
  document.getElementById('stuName').value = '';
  document.getElementById('stuRoll').value = '';
  statusEl.textContent = `Saved ${name} (${roll})`;
  renderLists();
}

async function scanLoop() {
  if (modelsReady && video.readyState === 4) {
    try {
      if (activeTab === 'add' || (activeTab === 'scan' && scanning && !matcher)) {
        // Quick preview: only find the face, so the box follows you smoothly
        const det = await faceapi.detectSingleFace(video, detectFast());
        drawFace(det ? det.box : null, NEON);
        if (activeTab === 'scan') setBanner('Add a student first, then scan faces here');
      } else if (activeTab === 'scan' && scanning && Date.now() >= cooldownUntil) {
        const det = await faceapi
          .detectSingleFace(video, detectFast())
          .withFaceLandmarks()
          .withFaceDescriptor();
        if (!det) {
          drawFace(null);
          setBanner('Looking for a face...');
        } else {
          const match = matcher.findBestMatch(det.descriptor);
          const known = match.label !== 'unknown';
          drawFace(det.detection.box, known ? NEON : RED);
          if (known) {
            const stu = students.find(s => s.id === match.label);
            if (stu) markAttendance(stu);
            cooldownUntil = Date.now() + 1500;
          } else {
            setBanner('Face not recognized', RED);
            cooldownUntil = Date.now() + 800;
          }
        }
      }
    } catch (e) { /* skip this frame */ }
  }
  setTimeout(scanLoop, 120);
}

function markAttendance(stu) {
  const today = new Date().toISOString().split('T')[0];
  const exists = attendance.some(a => a.studentId === stu.id && a.date === today);
  scanBanner.style.color = NEON;

  if (!exists) {
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    attendance.unshift({
      studentId: stu.id,
      name: stu.name,
      roll: stu.roll,
      date: today,
      time,
      status: 'Present'
    });
    localStorage.setItem('fa_attendance', JSON.stringify(attendance));
    scanBanner.textContent = `Marked Present: ${stu.name} (${stu.roll}) at ${time}`;
  } else {
    scanBanner.textContent = `Already Marked Today: ${stu.name} (${stu.roll})`;
  }
}

function esc(v) {
  return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderLists() {
  rebuildMatcher();
  const today = new Date().toISOString().split('T')[0];
  const todayLogs = attendance.filter(a => a.date === today);
  const initial = n => esc((n || '?').trim().charAt(0).toUpperCase());

  document.getElementById('presentCount').textContent = todayLogs.length;
  document.getElementById('stuTotal').textContent = students.length;
  document.getElementById('attendanceList').innerHTML = todayLogs.length
    ? todayLogs.map(a => `
        <div class="item">
          <div class="avatar">${initial(a.name)}</div>
          <div class="info"><strong>${esc(a.name)}</strong><small>${esc(a.roll)} • ${esc(a.time)}</small></div>
          <span class="badge">${esc(a.status)}</span>
        </div>`).join('')
    : '<p class="empty">No one has checked in yet. Open the Scan tab to start.</p>';

  document.getElementById('stuCount').textContent = students.length;
  document.getElementById('studentList').innerHTML = students.length
    ? students.map(s => `
        <div class="item">
          <div class="avatar">${initial(s.name)}</div>
          <div class="info"><strong>${esc(s.name)}</strong><small>${esc(s.roll)}</small></div>
          <button class="btn danger" onclick="deleteStudent('${s.id}')">Delete</button>
        </div>`).join('')
    : '<p class="empty">No students yet. Use Add student to enroll the first one.</p>';
}

function deleteStudent(id) {
  students = students.filter(s => s.id !== id);
  localStorage.setItem('fa_students', JSON.stringify(students));
  renderLists();
}

function exportCSV() {
  if (!attendance.length) {
    statusEl.textContent = 'No attendance records to export.';
    return;
  }
  const esc = v => `"${String(v).replace(/"/g, '""')}"`;
  const rows = [['Name', 'Roll Number', 'Date', 'Time', 'Status']];
  attendance.forEach(a => rows.push([a.name, a.roll, a.date, a.time, a.status]));
  const csv = '\uFEFF' + rows.map(r => r.map(esc).join(',')).join('\n');
  const fileName = `attendance_${new Date().toISOString().split('T')[0]}.csv`;

  // Inside the Android app: call the native bridge defined in MainActivity.java
  if (window.AndroidExport) {
    const result = window.AndroidExport.saveCsv(fileName, csv);
    statusEl.textContent = result;
    return;
  }

  // Normal browser fallback
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

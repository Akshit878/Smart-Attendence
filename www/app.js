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

async function enrollStudent() {
  if (!modelsReady) return alert('Wait for AI models to finish loading.');
  const name = document.getElementById('stuName').value.trim();
  const roll = document.getElementById('stuRoll').value.trim();
  if (!name || !roll) return alert('Enter both Name and Roll Number.');

  statusEl.textContent = 'Scanning face... hold still';
  const detection = await faceapi
    .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions())
    .withFaceLandmarks()
    .withFaceDescriptor();

  if (!detection) {
    statusEl.textContent = 'No face detected. Ensure good lighting and center your face.';
    return;
  }

  students.push({
    id: Date.now().toString(),
    name,
    roll,
    descriptor: Array.from(detection.descriptor)
  });
  localStorage.setItem('fa_students', JSON.stringify(students));

  document.getElementById('stuName').value = '';
  document.getElementById('stuRoll').value = '';
  statusEl.textContent = `Saved ${name} (${roll})!`;
  renderLists();
}

async function scanLoop() {
  if (modelsReady && scanning && activeTab === 'scan' && video.readyState === 4 && students.length > 0) {
    const detection = await faceapi
      .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions())
      .withFaceLandmarks()
      .withFaceDescriptor();

    const ctx = overlay.getContext('2d');
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
    ctx.clearRect(0, 0, overlay.width, overlay.height);

    if (detection) {
      const labeledDescriptors = students.map(
        s => new faceapi.LabeledFaceDescriptors(s.id, [new Float32Array(s.descriptor)])
      );
      const matcher = new faceapi.FaceMatcher(labeledDescriptors, 0.5);
      const match = matcher.findBestMatch(detection.descriptor);

      const box = detection.detection.box;
      const mirroredX = overlay.width - box.x - box.width;
      ctx.strokeStyle = match.label !== 'unknown' ? '#3fb950' : '#f85149';
      ctx.lineWidth = 4;
      ctx.strokeRect(mirroredX, box.y, box.width, box.height);

      if (match.label !== 'unknown') {
        const stu = students.find(s => s.id === match.label);
        if (stu) markAttendance(stu);
      } else {
        scanBanner.textContent = 'Unknown face detected';
        scanBanner.style.color = '#f85149';
      }
    }
  }
  setTimeout(scanLoop, 700);
}

function markAttendance(stu) {
  const today = new Date().toISOString().split('T')[0];
  const exists = attendance.some(a => a.studentId === stu.id && a.date === today);
  scanBanner.style.color = '#7ee787';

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

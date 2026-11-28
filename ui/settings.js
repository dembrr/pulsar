const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const METRICS = [
  { id: 'cpu', name: 'CPU', hint: 'загрузка процессора', c: '--cpu' },
  { id: 'temp', name: 'TEMP', hint: 'температура', c: '--temp' },
  { id: 'ram', name: 'RAM', hint: 'занятая память', c: '--ram' },
  { id: 'disk', name: 'DISK', hint: 'чтение и запись', c: '--disk' },
  { id: 'net', name: 'NET', hint: 'сеть ↓ ↑', c: '--net' },
];

let prefs = null;
let last = null; // последний замер — для предпросмотра строки меню

const $ = (id) => document.getElementById(id);

$('mini-opts').innerHTML = METRICS.map((m) => `
  <label class="row" style="--c: var(${m.c})">
    <span class="dot"></span><span class="name">${m.name}</span><span class="hint">${m.hint}</span>
    <input type="checkbox" name="mini" value="${m.id}"><span class="switch"></span>
  </label>`).join('');
$('tray-opts').innerHTML = METRICS.map((m) =>
  `<button data-m="${m.id}" style="--c: var(${m.c})">${m.name}</button>`).join('');

// Тот же текст, что в строке меню (см. tray_text в main.rs)
function rate(b) {
  if (b < 1024) return `${Math.round(b)}B`;
  if (b < 1024 ** 2) return `${Math.round(b / 1024)}K`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)}M`;
  return `${(b / 1024 ** 3).toFixed(1)}G`;
}
function trayText(m, s) {
  switch (m) {
    case 'temp': return s.temp != null ? `${Math.round(s.temp)}°` : '—°';
    case 'ram': return `${Math.round((s.mem_used / s.mem_total) * 100)}%`;
    case 'net': return `↓${rate(s.net_rx)} ↑${rate(s.net_tx)}`;
    case 'disk': return `R${rate(s.disk_r)} W${rate(s.disk_w)}`;
    default: return `${Math.round(s.cpu)}%`;
  }
}
function updatePreview() {
  if (prefs && last) $('preview').textContent = trayText(prefs.tray_metric, last);
}

function show(p) {
  prefs = p;
  const mini = document.querySelectorAll('input[name=mini]');
  mini.forEach((i) => { i.checked = p.mini_metrics.includes(i.value); });
  // последний оставшийся график выключить нельзя — окно не должно быть пустым
  mini.forEach((i) => {
    i.disabled = i.checked && p.mini_metrics.length === 1;
    i.closest('.row').classList.toggle('locked', i.disabled);
  });
  $('glass').checked = !!p.glass;
  $('float').checked = p.float !== false;
  document.querySelectorAll('#tray-opts button').forEach((b) => b.classList.toggle('on', b.dataset.m === p.tray_metric));
  updatePreview();
}

async function save(next) { show(await invoke('set_prefs', { prefs: next })); }

document.addEventListener('change', (e) => {
  if (e.target.id === 'glass') { save({ ...prefs, glass: e.target.checked }); return; }
  if (e.target.id === 'float') { save({ ...prefs, float: e.target.checked }); return; }
  if (e.target.name !== 'mini') return;
  const picked = [...document.querySelectorAll('input[name=mini]:checked')].map((x) => x.value);
  save({ ...prefs, mini_metrics: picked });
});
$('tray-opts').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) save({ ...prefs, tray_metric: b.dataset.m });
});

// ---------- тихое звёздное небо на фоне ----------
const TINTS = ['#ffffff', '#ffffff', '#cfe3ff', '#ffe9c4', '#d9d2ff'];
let stars = [];
let visible = false, raf = 0, lastT = 0;

function seed(w, h) {
  stars = Array.from({ length: Math.round((w * h) / 1400) }, () => {
    const bright = Math.random() < 0.08;
    return {
      x: Math.random() * w, y: Math.random() * h,
      r: bright ? 0.9 + Math.random() * 0.4 : 0.35 + Math.random() * 0.45,
      a: bright ? 0.6 + Math.random() * 0.3 : 0.15 + Math.random() * 0.3,
      f: 0.2 + Math.random() * 0.8, p: Math.random() * 6.3,
      vx: (Math.random() - 0.5) * 1.2, vy: (Math.random() - 0.5) * 1.2,
      c: TINTS[Math.floor(Math.random() * TINTS.length)],
    };
  });
}

function frame(now) {
  if (!visible) { raf = 0; return; }
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  const cv = $('sky');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    seed(w, h);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const t = now / 1000;
  for (const s of stars) {
    s.x = (s.x + s.vx * dt + w) % w; s.y = (s.y + s.vy * dt + h) % h;
    ctx.globalAlpha = s.a * (0.55 + 0.45 * Math.sin(t * s.f + s.p));
    ctx.fillStyle = s.c;
    ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
  }
  raf = requestAnimationFrame(frame);
}
function setVisible(v) {
  visible = v;
  if (v && !raf) { lastT = performance.now(); raf = requestAnimationFrame(frame); }
}

// ---------- запуск при входе (Объекты входа macOS) ----------
function showLogin(state) {
  $('login').checked = state === 'on' || state === 'approve';
  $('login').disabled = state === 'unavailable';
  $('login-row').classList.toggle('locked', state === 'unavailable');
  $('login-hint').innerHTML = state === 'approve' ? '<a href="#" id="login-open">разрешить</a>'
    : state === 'unavailable' ? 'нужна macOS 13+' : 'после включения мака';
  $('login-open')?.addEventListener('click', (e) => { e.preventDefault(); invoke('open_login_settings'); });
}
$('login').addEventListener('change', async () => {
  try { showLogin(await invoke('set_login', { on: $('login').checked })); }
  catch (e) { showLogin(await invoke('login_status')); $('login-hint').textContent = 'ошибка'; console.error(e); }
});

(async () => {
  show(await invoke('get_prefs'));
  showLogin(await invoke('login_status'));
  const hist = await invoke('history');
  last = hist[hist.length - 1] || null;
  updatePreview();
  await listen('prefs', (e) => show(e.payload));
  await listen('stats', (e) => { last = e.payload; if (visible) updatePreview(); });
  await listen('visible', async (e) => {
    setVisible(e.payload);
    if (e.payload) showLogin(await invoke('login_status')); // могли поменять в Системных настройках
  });
  setVisible(await invoke('window_visible'));
})();

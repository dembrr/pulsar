const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const WINDOW_MS = 60000; // сколько времени помещается в график
// Рисуем «чуть в прошлом»: тогда между двумя реальными замерами всегда есть
// данные для интерполяции, и график едет непрерывно
const DELAY_MS = 650;
const FADE = 0.22; // доля ширины, на которой линия растворяется слева
const KEEP_MS = WINDOW_MS + 5000;
const HEAD_INSET = 12; // отступ справа, чтобы звезда на конце линии не обрезалась краем

const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const C = {
  cpu: css('--cpu'), temp: css('--temp'), disk: css('--disk'), disk2: css('--disk2'),
  net: css('--net'), net2: css('--net2'), ram: css('--ram'),
};
const $ = (id) => document.getElementById(id);
const MONO = css('--mono');

let hist = [];

// ---------- форматирование ----------
function fmtBytes(b) {
  const u = ['Б/с', 'КБ/с', 'МБ/с', 'ГБ/с'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return [b < 10 && i > 0 ? b.toFixed(1) : Math.round(b).toString(), u[i]];
}
const fmtB = (b) => fmtBytes(b).join(' ');
const fmtGB = (b) => (b / 1024 ** 3).toFixed(1);
const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };

// ---------- плавность ----------
const ease = (f) => f * f * (3 - 2 * f); // мягкий разгон и торможение между замерами

// Значение в момент rt — интерполяция между соседними замерами
function valueAt(get, rt) {
  const n = hist.length;
  if (!n) return null;
  if (rt <= hist[0].t) return get(hist[0]);
  for (let i = n - 1; i >= 0; i--) {
    if (hist[i].t <= rt) {
      const a = get(hist[i]);
      const nb = hist[i + 1];
      if (!nb) return a;
      const b = get(nb);
      if (a == null || b == null) return b ?? a;
      return a + (b - a) * ease((rt - hist[i].t) / (nb.t - hist[i].t));
    }
  }
  return null;
}

// Экспоненциальное «догоняние»: при большом скачке значение несётся быстро,
// у цели — замедляется. k — жёсткость (больше = быстрее)
const disp = {};
function follow(key, target, dt, k = 7) {
  if (target == null) { disp[key] = null; return null; }
  if (disp[key] == null) disp[key] = target;
  disp[key] += (target - disp[key]) * (1 - Math.exp(-dt * k));
  return disp[key];
}

// ---------- неоновый график ----------
function niceMax(v, floor) {
  v = Math.max(v, floor);
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return v;
}

// fade — где линия гаснет слева: от `to` (полная яркость) до `from` (яркость dim), дальше к краю — в ноль
function drawChart(id, series, { rt, dt, max, minMax = 1, grid = true, label, fade = { from: 0, to: 48, dim: 0 }, instrument = false } = {}) {
  const cv = $(id);
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const xe = w - HEAD_INSET;
  const X = (t) => xe - ((rt - t) / WINDOW_MS) * xe;
  const from = rt - WINDOW_MS - 3000; // одна-две точки за левым краем — линия уходит за край

  // Точки каждой серии: реальные замеры + «голова» с плавным значением
  const lines = series.map((s) => {
    const pts = [];
    for (const smp of hist) {
      if (smp.t < from) continue;
      if (smp.t > rt) break;
      pts.push([X(smp.t), s.get(smp)]);
    }
    pts.push([xe, s.head]);
    return pts;
  });

  // Масштаб тоже меняется плавно, без прыжков
  if (max == null) {
    let m = 0;
    for (const pts of lines) for (const [x, v] of pts) if (x >= 0 && v != null && v > m) m = v;
    const target = niceMax(m * 1.15, minMax);
    max = follow('max:' + id, target, dt, 3);
  }
  const pad = 8;
  const Y = (v) => h - pad - (Math.min(v, max) / max) * (h - pad * 2);

  let firstX = w;
  lines.forEach((pts, si) => {
    const s = series[si];
    // разбиваем на куски без пропусков (null = нет данных)
    const segs = [];
    let cur = [];
    for (const [x, v] of pts) {
      if (v == null) { if (cur.length) segs.push(cur); cur = []; }
      else cur.push([x, Y(v)]);
    }
    if (cur.length) segs.push(cur);

    for (const p of segs) {
      if (p.length < 2) continue;
      firstX = Math.min(firstX, p[0][0]);
      const path = new Path2D();
      path.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) {
        const [x0, y0] = p[i - 1], [x1, y1] = p[i];
        path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      }
      const last = p[p.length - 1];
      path.lineTo(last[0], last[1]);

      if (s.fill !== false) {
        const area = new Path2D(path);
        area.lineTo(w, last[1]); // заливка доходит до края панели, без обрыва под звездой
        area.lineTo(w, h); area.lineTo(p[0][0], h); area.closePath();
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, s.color + '2a'); g.addColorStop(1, s.color + '00');
        ctx.fillStyle = g; ctx.fill(area);
      }
      ctx.save();
      ctx.strokeStyle = s.color; ctx.lineWidth = s.width || 2;
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (s.dash) { ctx.setLineDash([5, 4]); ctx.lineDashOffset = (p[0][0] - X(0)) % 9; } // пунктир привязан ко времени и едет вместе с графиком
      ctx.shadowColor = s.color; ctx.shadowBlur = 4; // лёгкий ореол, без неона
      ctx.stroke(path);
      ctx.restore();
    }
  });

  // Затухание слева — зона фиксирована (в мини-окне — под числами)
  const mask = ctx.createLinearGradient(0, 0, w, 0);
  const at = (x) => Math.min(1, Math.max(0, x / w));
  mask.addColorStop(0, 'rgba(0,0,0,0)');
  mask.addColorStop(at(fade.from), `rgba(0,0,0,${fade.dim})`);
  mask.addColorStop(at(fade.to), 'rgba(0,0,0,1)');
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, w, h);
  // Пока данных мало (сразу после запуска) — линия мягко проявляется от первой точки
  if (firstX > 0) {
    const ramp = ctx.createLinearGradient(firstX, 0, firstX + 40, 0);
    ramp.addColorStop(0, 'rgba(0,0,0,0)');
    ramp.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = ramp;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();

  // Приборная разметка (как на панели корабля): риски шкалы справа
  // и тонкая пунктирная опорная линия на половине шкалы — под графиком
  if (instrument) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.strokeStyle = 'rgba(225, 225, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    const ym = Math.round(Y(max / 2)) + 0.5;
    ctx.beginPath(); ctx.moveTo(fade.to, ym); ctx.lineTo(xe - 6, ym); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(225, 225, 255, 0.22)';
    for (let k = 0; k <= 4; k++) {
      const y = Math.round(Y((max * k) / 4)) + 0.5;
      const len = k % 2 === 0 ? 4 : 2.5;
      ctx.beginPath(); ctx.moveTo(w - 1, y); ctx.lineTo(w - 1 - len, y); ctx.stroke();
    }
    ctx.restore();
  }

  // Сетка — под графиком; вертикали привязаны ко времени и едут вместе с ним
  if (grid) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.strokeStyle = 'rgba(160,140,255,0.08)';
    ctx.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      const y = Math.round((h / 4) * k) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    for (let t = Math.floor(rt / 10000) * 10000; t > rt - WINDOW_MS; t -= 10000) {
      const x = Math.round(X(t)) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    ctx.restore();
    if (label) {
      // подпись шкалы на тёмной плашке — линия уходит под неё и не сливается с цифрами
      const text = label(max);
      ctx.font = '10px ' + MONO;
      const tw = ctx.measureText(text).width;
      ctx.save();
      ctx.fillStyle = 'rgba(10, 8, 24, 0.82)';
      ctx.shadowColor = 'rgba(10, 8, 24, 0.9)'; ctx.shadowBlur = 8;
      ctx.beginPath(); ctx.roundRect(0, 0, tw + 10, 17, 4); ctx.fill();
      ctx.restore();
      ctx.fillStyle = 'rgba(200,190,255,0.6)';
      ctx.fillText(text, 5, 12);
    }
  }

  // Маркер слежения на конце линии
  series.forEach((s, i) => {
    if (s.head == null) return;
    drawBeacon(ctx, xe, Y(s.head), s.color, rt / 1000 + i * 1.3 + id.length * 0.7);
  });
}

// Маркер слежения (как отметка на радаре): точка в тонком кольце,
// раз в несколько секунд от неё расходится «пинг»
function drawBeacon(ctx, x, y, color, t) {
  const PERIOD = 3.2, PING = 1.4;
  const ph = ((t % PERIOD) + PERIOD) % PERIOD;
  ctx.save();
  if (ph < PING) {
    const k = ph / PING;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55 * (1 - k) * (1 - k);
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(x, y, 4 + 9 * (1 - (1 - k) * (1 - k)), 0, Math.PI * 2); ctx.stroke();
  }
  ctx.globalAlpha = 0.7;
  ctx.strokeStyle = color; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#fff';
  ctx.shadowColor = color; ctx.shadowBlur = 3;
  ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

// Маленькая звезда (искорки на звёздном фоне): ореол цвета линии, четыре тонких луча, белое ядро. Лучи мягко мерцают
function drawStar(ctx, x, y, color, k, t) {
  const tw = 0.82 + 0.18 * Math.sin(t * 2.3) * Math.sin(t * 0.9 + 1);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const halo = ctx.createRadialGradient(x, y, 0, x, y, 10 * k);
  halo.addColorStop(0, color + '66');
  halo.addColorStop(0.35, color + '1c');
  halo.addColorStop(1, color + '00');
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(x, y, 10 * k, 0, Math.PI * 2); ctx.fill();

  // лучи: длинные по вертикали/горизонтали, короткие по диагонали
  const ray = (len, wid, ang) => {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(ang);
    const g = ctx.createLinearGradient(-len, 0, len, 0);
    g.addColorStop(0, color + '00'); g.addColorStop(0.5, '#ffffff'); g.addColorStop(1, color + '00');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-len, 0); ctx.quadraticCurveTo(0, -wid, len, 0); ctx.quadraticCurveTo(0, wid, -len, 0);
    ctx.fill();
    ctx.restore();
  };
  ray(6.5 * k * tw, 1.3 * k, 0);
  ray(6.5 * k * tw, 1.3 * k, Math.PI / 2);
  ray(3 * k * tw, 0.9 * k, Math.PI / 4);
  ray(3 * k * tw, 0.9 * k, -Math.PI / 4);

  ctx.shadowColor = color; ctx.shadowBlur = 3;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(x, y, 1.7 * k, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

// Серия: getter + плавное значение головы
function S(key, get, rt, dt, extra = {}) {
  return { get, head: follow(key, valueAt(get, rt), dt), ...extra };
}

// ---------- кадры ----------
// Где в мини-окне кончаются числа (в координатах графика) — до сюда линия идёт полной яркостью
let miniFade = null;
function measureMini() {
  const row = document.querySelector('.mini-row:not([hidden])');
  if (!row) return;
  const info = row.querySelector('.mini-info');
  const cv = row.querySelector('canvas');
  const edge = info.offsetLeft + info.offsetWidth - cv.offsetLeft;
  miniFade = { from: edge - 14, to: edge + 14, dim: 0.07 };
}

// Какие графики показаны — приходит из настроек
let shown = new Set();
function applyPrefs(p) {
  shown = new Set(p.mini_metrics);
  document.querySelectorAll('.mini-row').forEach((r) => { r.hidden = !shown.has(r.dataset.metric); });
  miniFade = null; // раскладка поменялась — перемеряем
  panels = null; stars = [];
  if (!!p.glass !== glassMode) setGlass(!!p.glass);
  const on = p.float === false ? 0 : 1;
  if (!prefsSeen) swayAmp = on; // при запуске — сразу в нужном состоянии
  swayOn = on; prefsSeen = true;
}

// ---------- Liquid Glass: под панелями — системное стекло macOS (NSGlassEffectView) ----------
let glassMode = false;
let prefsSeen = false;
// Без своей подкраски — как у системных меню: прозрачность и тонировку стекла macOS берёт из своих настроек
// (Оформление → Liquid Glass, «Уменьшить прозрачность») и меняет на лету
const r2 = (v) => Math.round(v * 100) / 100;
let glassSent = '';
function syncGlass() {
  if (!glassMode || !panels) return;
  const panes = panels.map((p) => {
    const w = p.w * p.s, h = p.h * p.s;
    return { x: r2(p.x + (p.w - w) / 2), y: r2(p.y + (p.h - h) / 2), w: r2(w), h: r2(h), r: r2(18 * p.s), tint: null };
  });
  // высота окна тоже в ключе: стёкла AppKit считаются от низа окна, после fit их надо переставить
  const key = JSON.stringify(panes) + innerHeight;
  if (key === glassSent) return; // ничего не сдвинулось — не дёргаем AppKit
  glassSent = key;
  invoke('glass_layout', { panes });
}
async function setGlass(on) {
  glassMode = on && (await invoke('glass_available'));
  document.documentElement.classList.toggle('glass', glassMode);
  swayRot = glassMode ? 0 : 1;
  glassSent = '';
  if (!glassMode) invoke('glass_layout', { panes: [] });
}

function render(rt, dt) {
  if (!hist.length) return;
  const s = hist[hist.length - 1];
  if (!miniFade) measureMini();
  const o = { rt, dt, grid: false, fade: miniFade || undefined, instrument: true };
  const w = { width: 1.5 };

  if (shown.has('cpu')) {
    const cpu = S('cpu', (x) => x.cpu, rt, dt, { color: C.cpu, ...w });
    drawChart('m-cpu-chart', [cpu], { ...o, max: 100 });
    setText($('m-cpu'), cpu.head.toFixed(0) + '%');
  }
  if (shown.has('temp')) {
    const temp = S('temp', (x) => x.temp, rt, dt, { color: C.temp, ...w });
    drawChart('m-temp-chart', [temp], { ...o, minMax: 50 });
    setText($('m-temp'), temp.head != null ? temp.head.toFixed(0) + '°C' : '—');
  }
  if (shown.has('ram')) {
    const ram = S('ram', (x) => (x.mem_used / x.mem_total) * 100, rt, dt, { color: C.ram, ...w });
    drawChart('m-ram-chart', [ram], { ...o, max: 100 });
    setText($('m-ram'), `${fmtGB(s.mem_used)} ГБ`);
  }
  if (shown.has('disk')) {
    const dr = S('disk_r', (x) => x.disk_r, rt, dt, { color: C.disk, ...w });
    const dw = S('disk_w', (x) => x.disk_w, rt, dt, { color: C.disk2, fill: false, ...w });
    drawChart('m-disk-chart', [dr, dw], { ...o, minMax: 1024 * 1024 });
    setText($('m-disk'), fmtB(dr.head + dw.head));
  }
  if (shown.has('net')) {
    const nr = S('net_rx', (x) => x.net_rx, rt, dt, { color: C.net, ...w });
    const nt = S('net_tx', (x) => x.net_tx, rt, dt, { color: C.net2, fill: false, ...w });
    drawChart('m-net-chart', [nr, nt], { ...o, minMax: 64 * 1024 });
    setText($('m-net'), fmtB(nr.head + nt.head));
  }
}

// ---------- звёздное небо ----------
// Звёзды живут вокруг панелей: под панелями их не видно (стекло их не пропускает),
// к краям окна всё плавно тает, так что границ окна не видно
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const STAR_TINTS = ['#ffffff', '#ffffff', '#ffffff', '#cfe3ff', '#ffe9c4', '#ffd6ec', '#d9d2ff'];
const EDGE = 22; // ширина зоны, где всё тает у краёв окна

let stars = [];
let skyW = 0, skyH = 0;
let panels = null; // прямоугольники видимых панелей

function measurePanels() {
  // offset* не учитывают transform — это «покоящееся» положение панели
  panels = [...document.querySelectorAll('.mini-row:not([hidden])')].map((el, i) => ({
    el, i, bx: el.offsetLeft, by: el.offsetTop,
    x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight, rot: 0, s: 1, dx: 0, dy: 0,
  }));
}

// Невесомость: панели плавно покачиваются, по стопке бежит волна.
// Правило: в промежутке над нижней панелью всегда должно хватать места планете.
// Зазор между соседями = GAP + (dy_нижней − dy_верхней) − вклад наклона. Разница двух
// одинаковых синусов со сдвигом фазы Δφ не больше 2·A·sin(Δφ/2) — отсюда считаем Δφ
// z — «подлёт» к нам и обратно (масштаб ±1.8%)
const SWAY = { ax: 3, ay: 5, rot: 0.4, z: 0.018, fx: 0.45, fy: 0.55, fr: 0.35, fz: 0.3 };
const PANEL_GAP = 20; // как gap в style.css
// Орбита прикреплена к нижней панели: верхняя точка — на 8 px над ней, планета ⌀10.
// Над планетой нужно ещё 2 px до верхней панели → зазор не меньше 8 + 5 + 2
const ORBIT_LIFT = 8; // как PLANET_GAP в bodies.js
const NEED_GAP = ORBIT_LIFT + 5 + 2;
const ROT_SLACK =
  2 * Math.sin((SWAY.rot * Math.PI) / 180) * 60 + // наклон двух панелей в точке пролёта (~50 px от центра)
  62 * SWAY.z; // подлёт: каждая панель вырастает на h·z/2 с каждой стороны
const PHASE_STEP = 2 * Math.asin(Math.min(1, Math.max(0, (PANEL_GAP - NEED_GAP - ROT_SLACK) / (2 * SWAY.ay))));

// У покачивания свои часы: идут только пока окно видно — после открытия панели
// продолжают движение с того же места, без рывка. При первом показе размах плавно нарастает
let swayT = 0;
let swayOn = 1;   // тумблер «Плавающие панели»: 1 — плавают, 0 — стоят
let swayAmp = 1;  // текущий размах: плавно догоняет swayOn, чтобы при переключении не было рывка
let swayRot = 1; // 0 в режиме Liquid Glass: системное стекло наклонять нельзя
function swayPanels(dt) {
  swayT += dt;
  const t = swayT;
  const e = Math.min(1, swayT / 1.5);
  swayAmp += (swayOn - swayAmp) * (1 - Math.exp(-dt * 2.5));
  const env = e * e * (3 - 2 * e) * swayAmp;
  for (const p of panels) {
    const ph = p.i * PHASE_STEP;
    p.dx = env * SWAY.ax * Math.sin(t * SWAY.fx + ph * 0.7 + 1.3);
    p.dy = env * SWAY.ay * Math.sin(t * SWAY.fy + ph);
    p.rot = swayRot * env * SWAY.rot * Math.sin(t * SWAY.fr + ph + 0.5); // градусы
    p.s = 1 + env * SWAY.z * Math.sin(t * SWAY.fz + ph * 1.3 + 2);
  }
  // Страховка: если всё же тесно — верхняя панель отходит вверх ровно на недостающее
  for (let i = panels.length - 1; i > 0; i--) {
    const a = panels[i - 1], b = panels[i];
    const gap = b.by + b.dy - (a.by + a.h + a.dy) - ROT_SLACK / 2;
    if (gap < NEED_GAP) a.dy -= NEED_GAP - gap;
  }
  for (const p of panels) {
    p.x = p.bx + p.dx; p.y = p.by + p.dy;
    p.el.style.transform = `translate(${p.dx.toFixed(2)}px, ${p.dy.toFixed(2)}px) rotate(${p.rot.toFixed(3)}deg) scale(${p.s.toFixed(4)})`;
  }
}

const underPanel = (x, y, m = 4) =>
  panels.some((p) => x > p.x - m && x < p.x + p.w + m && y > p.y - m && y < p.y + p.h + m);

// Точка в свободном месте (не под панелью)
function freePoint(w, h) {
  for (let i = 0; i < 30; i++) {
    const x = Math.random() * w, y = Math.random() * h;
    if (!underPanel(x, y)) return [x, y];
  }
  return [Math.random() * w, Math.random() * h];
}

function makeStar(w, h) {
  const kind = Math.random();
  const [x, y] = freePoint(w, h);
  // Невесомость: медленный дрейф в своём направлении + плавное покачивание по маленькой петле
  const dir = rnd(0, Math.PI * 2), v = rnd(0.25, 1.0);
  const base = {
    x, y, f: rnd(0.2, 1.0), p: rnd(0, Math.PI * 2), c: pick(STAR_TINTS),
    vx: Math.cos(dir) * v, vy: Math.sin(dir) * v,
    ax: rnd(1, 3.5), ay: rnd(1, 3.5), fx: rnd(0.25, 0.6), fy: rnd(0.25, 0.6), px: rnd(0, 6.3), py: rnd(0, 6.3),
    // редкая пульсация: звезда гаснет и снова проявляется (иногда — наоборот, вспыхивает)
    nb: rnd(3, 35), bt: -1, bd: 0, flare: false,
  };
  if (kind < 0.03) return { ...base, big: true, a: rnd(0.7, 0.9), r: 1.3 };         // редкая искорка с лучами
  if (kind < 0.10) return { ...base, a: rnd(0.55, 0.8), r: rnd(0.9, 1.3) };          // немного заметных
  return { ...base, a: rnd(0.16, 0.42), r: rnd(0.35, 0.75) };                         // много еле видимых
}

function drawSky(dt) {
  const cv = $('sky');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  if (!panels) measurePanels();
  swayPanels(dt);
  if (w !== skyW || h !== skyH || !stars.length) {
    skyW = w; skyH = h;
    stars = Array.from({ length: Math.round((w * h) / 850) }, () => makeStar(w, h));
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const t = performance.now() / 1000;
  for (let i = 0; i < stars.length; i++) {
    const s = stars[i];
    s.x += s.vx * dt; s.y += s.vy * dt;
    // ушла за край — появляется с противоположной стороны (у краёв всё скрыто маской)
    if (s.x < -6) s.x += w + 12; else if (s.x > w + 6) s.x -= w + 12;
    if (s.y < -6) s.y += h + 12; else if (s.y > h + 6) s.y -= h + 12;
    const x = s.x + s.ax * Math.sin(t * s.fx + s.px);
    const y = s.y + s.ay * Math.cos(t * s.fy + s.py);
    let blink = 1;
    if (s.bt < 0 && (s.nb -= dt) <= 0) { s.bt = 0; s.bd = rnd(1.8, 3.5); s.flare = Math.random() < 0.25; }
    if (s.bt >= 0) {
      s.bt += dt;
      const k = s.bt / s.bd;
      if (k >= 1) { s.bt = -1; s.nb = rnd(12, 45); }
      else {
        const e = Math.sin(Math.PI * k);
        blink = s.flare ? 1 + 1.3 * e * e : 1 - 0.92 * e * e;
      }
    }
    const alpha = Math.min(1, s.a * (0.55 + 0.45 * Math.sin(t * s.f + s.p)) * blink);
    ctx.globalAlpha = alpha;
    if (s.big) {
      drawStar(ctx, x, y, s.c, 0.45, t + s.p);
    } else {
      if (s.r > 0.85) { // у заметных — мягкий ореол
        ctx.globalAlpha = alpha * 0.3;
        ctx.fillStyle = s.c;
        ctx.beginPath(); ctx.arc(x, y, s.r * 2.6, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = alpha;
      }
      ctx.fillStyle = s.c;
      ctx.beginPath(); ctx.arc(x, y, s.r, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  drawMeteors(ctx, w, h, dt);
  drawBack(ctx, w, h, dt, panels);

  // Под панелями — пусто
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  for (const p of panels) {
    ctx.save();
    ctx.translate(p.x + p.w / 2, p.y + p.h / 2);
    ctx.rotate((p.rot * Math.PI) / 180);
    ctx.scale(p.s, p.s);
    ctx.beginPath(); ctx.roundRect(-p.w / 2 + 1, -p.h / 2 + 1, p.w - 2, p.h - 2, 17); ctx.fill();
    ctx.restore();
  }
  // Края окна: всё нарисованное плавно тает (одна маска на всё — хвосты не обрываются)
  ctx.globalCompositeOperation = 'destination-in';
  const e = (len) => Math.min(0.49, EDGE / len);
  const gx = ctx.createLinearGradient(0, 0, w, 0);
  gx.addColorStop(0, 'rgba(0,0,0,0)'); gx.addColorStop(e(w), '#000');
  gx.addColorStop(1 - e(w), '#000'); gx.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gx; ctx.fillRect(0, 0, w, h);
  const gy = ctx.createLinearGradient(0, 0, 0, h);
  gy.addColorStop(0, 'rgba(0,0,0,0)'); gy.addColorStop(e(h), '#000');
  gy.addColorStop(1 - e(h), '#000'); gy.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gy; ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

// ---------- падающие звёзды и кометы ----------
let meteors = [];
let comets = [];
let dust = [];
let nextMeteor = rnd(1.5, 3.5); // первая — вскоре после открытия
let nextComet = rnd(6, 12);

function spawnMeteor(w, h) {
  const [x, y] = freePoint(w, h);
  const ang = rnd(0.35, 0.8) + (Math.random() < 0.5 ? 0 : Math.PI - 1.15); // вниз-вправо или вниз-влево
  const speed = rnd(170, 250);
  meteors.push({ x, y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, len: rnd(22, 38), life: 0, dur: rnd(0.45, 0.75) });
}

// Комета пересекает окно по пологой траектории; за панелями её скрывает стекло
function spawnComet(w, h) {
  const sp = rnd(16, 24);
  const fromRight = Math.random() < 0.5;
  const y0 = rnd(h * 0.05, h * 0.95), y1 = rnd(h * 0.05, h * 0.95);
  const x0 = fromRight ? w + 30 : -30, x1 = fromRight ? -30 : w + 30;
  const d = Math.hypot(x1 - x0, y1 - y0);
  comets.push({
    x: x0, y: y0, vx: ((x1 - x0) / d) * sp, vy: ((y1 - y0) / d) * sp,
    c: pick(['#bfe6ff', '#c9f7ff', '#ffe3c2', '#e3d4ff']), len: rnd(26, 40), t: rnd(0, 10), dustAcc: 0,
  });
}

const hexA = (a) => Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');

function drawMeteors(ctx, w, h, dt) {
  // таймеры идут только пока окно открыто (dt), так что сюрпризы не копятся
  if ((nextMeteor -= dt) <= 0) { spawnMeteor(w, h); nextMeteor = rnd(6, 14); }
  if ((nextComet -= dt) <= 0) { if (!comets.length) spawnComet(w, h); nextComet = rnd(16, 30); }

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  // Падающая звезда: короткий тонкий росчерк, вспыхивает и гаснет
  meteors = meteors.filter((m) => {
    m.life += dt;
    const k = m.life / m.dur;
    if (k >= 1) return false;
    m.x += m.vx * dt; m.y += m.vy * dt;
    const env = Math.sin(Math.PI * k);
    const sp = Math.hypot(m.vx, m.vy);
    const tx = m.x - (m.vx / sp) * m.len * env, ty = m.y - (m.vy / sp) * m.len * env;
    const g = ctx.createLinearGradient(m.x, m.y, tx, ty);
    g.addColorStop(0, `rgba(255,255,255,${0.8 * env})`);
    g.addColorStop(0.3, `rgba(200,225,255,${0.3 * env})`);
    g.addColorStop(1, 'rgba(200,225,255,0)');
    ctx.strokeStyle = g; ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(tx, ty); ctx.stroke();
    return true;
  });

  // Комета: светящаяся голова, короткий мягкий хвост, немного пыли
  comets = comets.filter((c) => {
    c.t += dt;
    c.x += c.vx * dt; c.y += c.vy * dt;
    if (c.x < -60 || c.x > w + 60 || c.y < -60 || c.y > h + 60) return false;
    const sp = Math.hypot(c.vx, c.vy);
    const ux = c.vx / sp, uy = c.vy / sp, nx = -uy, ny = ux;

    c.dustAcc += dt;
    while (c.dustAcc > 0.12) {
      c.dustAcc -= 0.12;
      dust.push({
        x: c.x - ux * rnd(3, 10) + nx * rnd(-2, 2), y: c.y - uy * rnd(3, 10) + ny * rnd(-2, 2),
        vx: -ux * rnd(1, 4) + nx * rnd(-1.5, 1.5), vy: -uy * rnd(1, 4) + ny * rnd(-1.5, 1.5),
        life: 0, dur: rnd(1, 2), r: rnd(0.3, 0.7), c: c.c,
      });
    }

    const tx = c.x - ux * c.len, ty = c.y - uy * c.len;
    const wob = Math.sin(c.t * 1.3) * 1;
    const tail = ctx.createLinearGradient(c.x, c.y, tx, ty);
    tail.addColorStop(0, c.c + hexA(0.32));
    tail.addColorStop(0.45, c.c + hexA(0.1));
    tail.addColorStop(1, c.c + '00');
    ctx.fillStyle = tail;
    ctx.beginPath();
    ctx.moveTo(c.x + nx * 1.6, c.y + ny * 1.6);
    ctx.quadraticCurveTo(c.x - ux * c.len * 0.5 + nx * (3 + wob), c.y - uy * c.len * 0.5 + ny * (3 + wob), tx + nx * (5 + wob), ty + ny * (5 + wob));
    ctx.lineTo(tx - nx * (4 - wob), ty - ny * (4 - wob));
    ctx.quadraticCurveTo(c.x - ux * c.len * 0.5 - nx * (2.5 - wob), c.y - uy * c.len * 0.5 - ny * (2.5 - wob), c.x - nx * 1.6, c.y - ny * 1.6);
    ctx.closePath();
    ctx.fill();

    const halo = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, 6);
    halo.addColorStop(0, c.c + hexA(0.6));
    halo.addColorStop(1, c.c + '00');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(c.x, c.y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(c.x, c.y, 1.2, 0, Math.PI * 2); ctx.fill();
    return true;
  });

  dust = dust.filter((d) => {
    d.life += dt;
    if (d.life >= d.dur) return false;
    d.x += d.vx * dt; d.y += d.vy * dt;
    ctx.globalAlpha = (1 - d.life / d.dur) * 0.5;
    ctx.fillStyle = d.c;
    ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
    return true;
  });
  ctx.globalAlpha = 1;
  ctx.restore();
}

// Рисуем только пока окно видно: скрытое окно не тратит CPU на анимацию
let lastFrame = performance.now();
let visible = false;
let rafId = 0;
function frame(now) {
  if (!visible || document.hidden) { rafId = 0; return; }
  // dt ограничиваем, чтобы после паузы значения просто «встали» на место
  const dt = Math.min(0.25, (now - lastFrame) / 1000);
  lastFrame = now;
  drawSky(dt);
  syncGlass();
  drawFront(dt, panels);
  render(Date.now() - DELAY_MS, dt);
  rafId = requestAnimationFrame(frame);
}
function setVisible(v) {
  visible = v;
  if (v && !rafId) {
    for (const k in disp) delete disp[k]; // после паузы — сразу актуальные значения, без «догоняния»
    lastFrame = performance.now();
    rafId = requestAnimationFrame(frame);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) setVisible(visible); });

// ---------- старт ----------
async function start() {
  initBodies();
  hist = await invoke('history');
  applyPrefs(await invoke('get_prefs'));

  await listen('stats', (e) => {
    hist.push(e.payload);
    const cutoff = Date.now() - KEEP_MS;
    while (hist.length > 2 && hist[1].t < cutoff) hist.shift();
  });
  await listen('prefs', (e) => applyPrefs(e.payload));
  await listen('visible', (e) => setVisible(e.payload));
  setVisible(await invoke('window_visible'));
}
start();

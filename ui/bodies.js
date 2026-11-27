// ---------- космические тела: вращающиеся шары с текстурой ----------
// Текстура — развёртка поверхности (equirectangular), натягивается на сферу.
// Свет падает сверху-слева-спереди: видна дневная сторона, мягкий терминатор и ночная сторона.

const LIGHT = (() => {
  const v = [-0.55, -0.45, 0.7];
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
})();

function loadTexture(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      resolve({ w: img.width, h: img.height, data: g.getImageData(0, 0, img.width, img.height).data });
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Шар фиксированного размера (в пикселях экрана). Геометрия и освещение считаются один раз,
// в каждом кадре меняется только поворот — это лишь выборка из текстуры
class Sphere {
  constructor(tex, size, { tilt = 0.25, ambient = 0.05, tint = [1, 1, 1], atmo = null, contrast = 1, saturation = 1 } = {}) {
    const dpr = window.devicePixelRatio || 1;
    const S = Math.ceil(size * dpr);
    this.size = size; this.S = S; this.tex = tex; this.tint = tint;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = S;
    this.ctx = this.canvas.getContext('2d');
    this.img = this.ctx.createImageData(S, S);
    this.rot = Math.random();
    this.atmo = atmo;
    // Контраст текстуры: поверхность плотнее и насыщеннее, не сливается с обоями
    // и насыщенность — чтобы тело не выбивалось из сцены
    if (contrast !== 1 || saturation !== 1) {
      const d = new Uint8ClampedArray(tex.data);
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
        for (let c = 0; c < 3; c++) {
          const v = l + (d[i + c] - l) * saturation;
          d[i + c] = (v - 128) * contrast + 118;
        }
      }
      this.tex = tex = { ...tex, data: d };
    }

    const n = S * S;
    this.idx = []; // индексы пикселей внутри диска
    this.v = []; // строка текстуры
    this.u = []; // долгота (0..1) до поворота
    this.shade = [];
    this.alpha = [];
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    for (let i = 0; i < n; i++) {
      const px = i % S, py = (i / S) | 0;
      const x = ((px + 0.5) / S) * 2 - 1, y = ((py + 0.5) / S) * 2 - 1;
      const r2 = x * x + y * y;
      if (r2 > 1.0 + 2 / S) continue;
      const z = Math.sqrt(Math.max(0, 1 - r2));
      // наклон оси вращения
      const xr = x * ct - y * st, yr = x * st + y * ct;
      const lat = Math.asin(Math.max(-1, Math.min(1, yr)));
      const lon = Math.atan2(xr, z);
      const lambert = x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2];
      const day = Math.max(0, Math.min(1, (lambert + 0.45) / 1.1)); // широкий мягкий терминатор
      const limb = 0.9 + 0.1 * z; // края диска совсем чуть темнее
      this.idx.push(i);
      this.v.push(Math.min(tex.h - 1, (((lat / Math.PI) + 0.5) * tex.h) | 0));
      this.u.push(lon / (Math.PI * 2) + 0.5);
      this.shade.push((ambient + (1 - ambient) * day * day * (3 - 2 * day)) * limb);
      // сглаженный край
      const edge = (1 - Math.sqrt(r2)) * S * 0.5;
      this.alpha.push(Math.max(0, Math.min(1, edge + 0.5)) * 255);
    }
  }

  // speed — оборотов в секунду
  update(dt, speed) {
    this.rot = (this.rot + dt * speed) % 1;
    const { tex, img, tint } = this;
    const d = img.data, td = tex.data, tw = tex.w;
    for (let k = 0; k < this.idx.length; k++) {
      let u = this.u[k] + this.rot;
      u -= Math.floor(u);
      const ti = (this.v[k] * tw + ((u * tw) | 0)) * 4;
      const s = this.shade[k];
      const o = this.idx[k] * 4;
      d[o] = td[ti] * s * tint[0];
      d[o + 1] = td[ti + 1] * s * tint[1];
      d[o + 2] = td[ti + 2] * s * tint[2];
      d[o + 3] = this.alpha[k];
    }
    this.ctx.putImageData(img, 0, 0);
  }

  // Рисует шар с центром в (x, y); scale — для перспективы на орбите
  draw(ctx, x, y, scale = 1) {
    const r = (this.size / 2) * scale;
    if (this.atmo) {
      // тонкая подсвеченная атмосфера по краю со стороны света
      const g = ctx.createRadialGradient(x, y, r * 0.96, x, y, r * 1.12);
      g.addColorStop(0, this.atmo + '00');
      g.addColorStop(0.3, this.atmo + '22');
      g.addColorStop(1, this.atmo + '00');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r * 1.12, 0, Math.PI * 2); ctx.fill();
    }
    ctx.drawImage(this.canvas, x - r, y - r, r * 2, r * 2);
  }
}

// ---------- спутник ----------
// Рисуется кодом: корпус в золотистой фольге, две солнечные панели, антенна,
// навигационные огни (красный слева, зелёный справа). Медленно вращается вокруг
// вертикальной оси — панели сужаются и расширяются, грани корпуса меняют освещение.
class Satellite {
  constructor() {
    this.size = 24; // габарит по ширине (для стирания орбиты под ним)
    this.spin = Math.random() * Math.PI * 2;
    this.t = Math.random() * 10;
  }
  update(dt, speed) {
    this.spin += dt * speed * Math.PI * 2;
    this.t += dt;
  }
  draw(ctx, x, y, scale = 1) {
    const c = Math.cos(this.spin), sn = Math.sin(this.spin);
    const L = LIGHT;
    const BW = 6, BD = 5, BH = 7; // корпус
    const GAP = 1.2, PL = 8, PH = 5; // штанга и панель
    const shade = (nx, nz) => 0.42 + 0.58 * Math.max(0, nx * L[0] + nz * L[2]);
    const rgb = (r, g, b, s) => `rgb(${Math.round(r * s)},${Math.round(g * s)},${Math.round(b * s)})`;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.rotate(Math.sin(this.t * 0.4) * 0.08); // лёгкое покачивание

    // Солнечная панель с одной стороны (side = ±1)
    const panel = (side) => {
      const x0 = side * (BW / 2 + GAP), x1 = side * (BW / 2 + GAP + PL);
      const X0 = x0 * c, X1 = x1 * c;
      // штанга
      ctx.strokeStyle = 'rgba(190, 195, 210, 0.9)'; ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(side * (BW / 2) * c, 0); ctx.lineTo(X0, 0); ctx.stroke();
      const front = c > 0; // к нам лицевой стороной (ячейки) или изнанкой
      const s = front ? shade(sn, c) : shade(-sn, -c);
      const left = Math.min(X0, X1), wid = Math.max(0.5, Math.abs(X1 - X0));
      ctx.fillStyle = front ? rgb(48, 78, 150, s) : rgb(150, 150, 160, s);
      ctx.fillRect(left, -PH / 2, wid, PH);
      if (front && wid > 2) {
        // сетка ячеек
        ctx.strokeStyle = `rgba(150, 185, 255, ${0.35 * s})`; ctx.lineWidth = 0.35;
        ctx.beginPath();
        for (let k = 1; k < 4; k++) { const xx = left + (wid * k) / 4; ctx.moveTo(xx, -PH / 2); ctx.lineTo(xx, PH / 2); }
        ctx.moveTo(left, 0); ctx.lineTo(left + wid, 0);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(200, 205, 220, 0.7)'; ctx.lineWidth = 0.4;
      ctx.strokeRect(left, -PH / 2, wid, PH);
    };

    // Корпус: видимые грани (нормаль смотрит на нас), освещение по нормали
    const body = () => {
      const faces = [
        { a: [BW / 2, -BD / 2], b: [BW / 2, BD / 2], n: [c, -sn] },
        { a: [-BW / 2, -BD / 2], b: [-BW / 2, BD / 2], n: [-c, sn] },
        { a: [-BW / 2, BD / 2], b: [BW / 2, BD / 2], n: [sn, c] },
        { a: [-BW / 2, -BD / 2], b: [BW / 2, -BD / 2], n: [-sn, -c] },
      ];
      for (const f of faces) {
        if (f.n[1] <= 0) continue;
        const Xa = f.a[0] * c + f.a[1] * sn, Xb = f.b[0] * c + f.b[1] * sn;
        const left = Math.min(Xa, Xb), wid = Math.abs(Xb - Xa);
        const s = shade(f.n[0], f.n[1]);
        const g = ctx.createLinearGradient(0, -BH / 2, 0, BH / 2);
        g.addColorStop(0, rgb(235, 200, 120, s));
        g.addColorStop(0.5, rgb(200, 160, 80, s));
        g.addColorStop(1, rgb(150, 115, 55, s));
        ctx.fillStyle = g;
        ctx.fillRect(left, -BH / 2, wid, BH);
        // складки фольги
        ctx.strokeStyle = `rgba(255, 235, 180, ${0.25 * s})`; ctx.lineWidth = 0.35;
        ctx.beginPath(); ctx.moveTo(left, -1); ctx.lineTo(left + wid, -0.4); ctx.stroke();
      }
      // антенна с тарелкой
      ctx.strokeStyle = 'rgba(210, 215, 230, 0.9)'; ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(0, -BH / 2); ctx.lineTo(0, -BH / 2 - 2.2); ctx.stroke();
      ctx.fillStyle = 'rgba(225, 228, 240, 0.95)';
      ctx.beginPath(); ctx.ellipse(0, -BH / 2 - 2.4, 1.3 * Math.max(0.3, Math.abs(c)), 0.6, 0, 0, Math.PI * 2); ctx.fill();
    };

    // Порядок: дальняя панель, корпус, ближняя (Z панели +x = −x·sin)
    const farSide = sn > 0 ? 1 : -1;
    panel(farSide);
    body();
    panel(-farSide);

    // Навигационные огни на концах панелей: короткие вспышки
    const tip = BW / 2 + GAP + PL;
    const blink = (off) => { const p = (this.t + off) % 1.6; return p < 0.14 ? 1 - p / 0.14 : 0; };
    for (const [side, col, off] of [[-1, '255, 90, 80', 0], [1, '110, 255, 140', 0.8]]) {
      const a = blink(off);
      if (a <= 0) continue;
      const X = side * tip * c;
      const g = ctx.createRadialGradient(X, 0, 0, X, 0, 3.5);
      g.addColorStop(0, `rgba(${col}, ${a})`);
      g.addColorStop(1, `rgba(${col}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(X, 0, 3.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
}

// ---------- сцена ----------
let moon = null;
let planet = null;

async function initBodies() {
  planet = new Satellite(); // на малой орбите вокруг нижней панели — спутник
  const tex = await loadTexture('space/moon.png');
  if (tex) moon = new Sphere(tex, 64, { tilt: 0.3, ambient: 0.24, contrast: 1.35, tint: [1.12, 1.12, 1.16], atmo: '#cfe0ff' });
}

// Луна — 3D-объект на круговой орбите вокруг панелей-«ядра».
// Камера (наш взгляд) стоит перед ядром; орбита горизонтальная. Перспектива: чем дальше
// луна от нас, тем она меньше и ближе к линии горизонта. Ближняя половина орбиты
// проходит «за нами» (за пределами экрана) и не рисуется.
const MOON_PERIOD = 40; // секунд на оборот по орбите
const MOON_SPIN = 0.04; // оборотов вокруг своей оси в секунду (~25 с)
const CAM = 1.1; // расстояние от камеры до центра орбиты, в радиусах орбиты
let moonAngle = 0.3 * Math.PI; // старт — уже на видимой дуге

// Планета на узкой вертикальной орбите вокруг нижней панели (по схеме):
// вниз идёт перед панелью (правая дуга, чуть крупнее), вверх — за ней (левая дуга)
const PLANET_PERIOD = 16;
const PLANET_SPIN = 0.07; // спутник: оборот вокруг оси ~14 с
let planetAngle = 0.6;

// Орбита жёстко прикреплена к нижней панели: двигается и наклоняется вместе с ней.
// Верх — на 8 px над панелью (в промежутке), низ — на том же расстоянии под ней
const PLANET_GAP = 8; // как ORBIT_LIFT в app.js
function planetOrbit(panels) {
  const p = panels[panels.length - 1];
  const r = ((p.rot || 0) * Math.PI) / 180;
  const k = p.s || 1; // подлёт панели: орбита масштабируется вместе с ней
  return {
    px: p.x + p.w / 2, py: p.y + p.h / 2, // центр панели — точка поворота
    ox: -p.w * 0.17 * k, rx: 16 * k, ry: (p.h / 2 + PLANET_GAP) * k, // орбита в координатах панели
    cos: Math.cos(r), sin: Math.sin(r), k,
  };
}
function orbitPoint(o, a) {
  const lx = o.ox + o.rx * Math.sin(a), ly = -o.ry * Math.cos(a);
  return [o.px + lx * o.cos - ly * o.sin, o.py + lx * o.sin + ly * o.cos];
}

function planetPos(panels) {
  const o = planetOrbit(panels);
  const depth = Math.sin(planetAngle); // >0 — перед панелью (ближе к нам)
  const [x, y] = orbitPoint(o, planetAngle);
  return { x, y, scale: (1 + 0.15 * depth) * o.k, front: depth > 0 };
}

// Еле заметная линия орбиты + короткий светлый шлейф за планетой.
// front=true — передняя половина (поверх стекла), false — задняя (за панелью)
function drawOrbit(ctx, panels, front) {
  const o = planetOrbit(panels);
  const N = 48;
  const from = front ? 0 : Math.PI;
  ctx.save();
  ctx.lineWidth = 0.8;
  ctx.lineCap = 'round';
  for (let i = 0; i < N; i++) {
    const a0 = from + (Math.PI * i) / N, a1 = from + (Math.PI * (i + 1)) / N;
    // насколько этот кусок позади планеты (0 — у планеты, растёт назад по орбите)
    let behind = planetAngle - a1;
    behind -= Math.floor(behind / (Math.PI * 2)) * Math.PI * 2;
    const trail = Math.max(0, 1 - behind / 1.4);
    const alpha = 0.13 + 0.3 * trail * trail;
    const [x0, y0] = orbitPoint(o, a0), [x1, y1] = orbitPoint(o, a1);
    ctx.strokeStyle = `rgba(200, 215, 255, ${alpha})`;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }
  ctx.restore();
}

// Рисуется в слой неба (под панелями, с мягкими краями окна)
function drawBack(ctx, w, h, dt, panels) {
  if (!panels || !panels.length) return;
  planetAngle = (planetAngle + (dt / PLANET_PERIOD) * Math.PI * 2) % (Math.PI * 2);
  if (planet) {
    planet.update(dt, PLANET_SPIN);
    drawOrbit(ctx, panels, false);
    const pp = planetPos(panels);
    if (!pp.front) planet.draw(ctx, pp.x, pp.y, pp.scale);
  }
  if (!moon) return;
  moonAngle = (moonAngle + (dt / MOON_PERIOD) * Math.PI * 2) % (Math.PI * 2);
  moon.update(dt, MOON_SPIN);

  // мировые координаты на орбите радиуса 1: X — вправо, Z — от нас вглубь
  const X = -Math.cos(moonAngle), Z = Math.sin(moonAngle);
  if (Z <= 0.02) return; // ближняя половина — «за нами»
  const p = CAM / (CAM + Z); // перспектива: у краёв окна ~1, в дальней точке ~0.5

  // Линия орбиты проходит на уровне промежутка между первой и второй панелями
  const top = panels[0];
  const lane = panels.length > 1 ? (top.y + top.h + panels[1].y) / 2 : top.y + top.h - 8;
  const k = w / 2 + 24; // в боковой точке орбиты луна — за краем окна
  const x = w / 2 + X * p * k;
  const horizon = lane - 4; // дальние точки стягиваются к горизонту
  const y = horizon + 12 * p - 8 * (x / w - 0.5); // лёгкий подъём вправо, как на схеме
  moon.draw(ctx, x, y, p);
}

// Слой поверх панелей: тела, пролетающие перед стеклом
function drawFront(dt, panels) {
  const cv = document.getElementById('front');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if (planet && panels && panels.length) {
    drawOrbit(ctx, panels, true);
    const pp = planetPos(panels);
    if (!pp.front) {
      // планета сейчас на заднем слое — убираем линию орбиты над ней, чтобы не перечёркивала
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath(); ctx.ellipse(pp.x, pp.y, (planet.size / 2) * pp.scale + 1.5, 6 * pp.scale, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    } else {
      // та же мягкость у краёв окна, что и у фонового слоя
      const d = Math.min(pp.x, w - pp.x, pp.y, h - pp.y) / 22;
      const e = Math.max(0, Math.min(1, d));
      ctx.globalAlpha = e * e * (3 - 2 * e);
      planet.draw(ctx, pp.x, pp.y, pp.scale);
      ctx.globalAlpha = 1;
    }
  }
}

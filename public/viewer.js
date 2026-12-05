// Visor de portafolio.
// - PDF.js renderiza cada página como vector: al hacer zoom se vuelve a dibujar
//   solo la zona visible a la resolución real de pantalla (nitidez a cualquier aumento).
// - Zoom con la rueda anclado al cursor, pan arrastrando, pellizco en pantallas táctiles.
// - Con zoom 1 se pasa de página con volteo 3D (flechas, arrastre o clic en los bordes).

// pdf.js se carga con import() dinámico para poder mostrar un mensaje claro si el
// navegador no lo soporta (antes la pantalla se quedaba en "Abriendo…" sin explicación).
let pdfjsLib = null;

const $ = (s, r = document) => r.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ZMAX = 64;

// Capacidades del equipo: límites de memoria de lienzo (canvas) más prudentes en móviles y equipos justos.
const DEV = (() => {
  const ua = navigator.userAgent || '';
  const mobile = /iPhone|iPad|iPod|Android/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  const mem = navigator.deviceMemory || 0; // GB; Chrome/Edge lo informan, Safari y Firefox no
  const low = !!mem && mem <= 4;
  return {
    mobile, low,
    cacheBudget: (mobile ? 150 : low ? 200 : 360) * 1024 * 1024,
    tileMax: mobile ? 14e6 : 48e6,                    // píxeles máximos por tesela (iOS admite ~16.7 M)
    hiPx: mobile ? 8e6 : low ? 12e6 : 28e6,           // píxeles de la página completa en "resolución máxima"
  };
})();
const HQ = {
  px: DEV.hiPx,
  side: 8192,
  maxMult: 8,
  off: false,
  budget: () => HQ.px * 16,                           // bytes: unas 3 páginas con sus niveles
};
{
  const q = new URLSearchParams(location.search).get('hq');
  if (q === '0') HQ.off = true;                        // ?hq=0 apaga la resolución máxima en este equipo
}
const id = location.pathname.split('/').filter(Boolean)[1] || '';

const el = {
  vp: $('#viewport'), stage: $('#stage'), book: $('#book'), title: $('#title'),
  loader: $('#loader'), loaderBar: $('#loaderBar'), loaderMsg: $('#loaderMsg'), loaderName: $('#loaderName'),
  pageInput: $('#pageInput'), total: $('#total'), zoomLbl: $('#zoomLbl'),
  prev: $('#prev'), next: $('#next'), btnPrev: $('#btnPrev'), btnNext: $('#btnNext'),
  btnMode: $('#btnMode'), btnDl: $('#btnDl'), index: $('#index'), grid: $('#grid'), busy: $('#busy'),
  loaderDiag: $('#loaderDiag'), loaderRetry: $('#loaderRetry'),
};

const ICON_SHEET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="5" y="4" width="14" height="16" rx="1.5"/></svg>';
const ICON_BOOK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5v13"/></svg>';

const S = {
  pdf: null, n: 0, meta: null,
  mode: 'single', views: [], v: 0,
  z: 1, zT: 1, px: 0, py: 0, ax: 0, ay: 0,
  ref: { w: 1, h: 1 },
};
let L = null;          // medidas de la maqueta actual
let flip = null;       // volteo en curso
const zoomWaiters = [];

// ---------- carga de PDF ----------
function setLoader(msg, pct) {
  if (msg != null) el.loaderMsg.textContent = msg;
  if (pct != null) el.loaderBar.style.width = Math.round(pct * 100) + '%';
}
let settled = false;
function fatal(msg, err) {
  settled = true;
  el.loader.classList.add('err');
  el.loader.classList.remove('done');
  el.loaderMsg.textContent = msg;
  const d = err ? String(err && err.message ? err.message : err).slice(0, 180) : '';
  el.loaderDiag.textContent = d;
  el.loaderRetry.hidden = false;
}
// si nada ha terminado en 25 s, se avisa (red lenta o sitio bloqueado) y se ofrece reintentar
setTimeout(() => {
  if (settled) return;
  el.loaderMsg.textContent = 'This is taking longer than usual. If it does not move, try another network or retry.';
  el.loaderRetry.hidden = false;
}, 25000);
el.loaderRetry.onclick = () => location.reload();
window.addEventListener('error', (e) => {
  if (settled || !e.error) return;
  fatal('The viewer could not start in this browser.', e.error);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  if (settled || !r || r.name === 'RenderingCancelledException' || r.name === 'AbortException') return;
  fatal('The viewer could not start in this browser.', r);
});

async function load() {
  let meta;
  try {
    const r = await fetch(`/api/meta/${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error('404');
    meta = await r.json();
  } catch {
    return fatal('This portfolio does not exist or is no longer available.');
  }
  S.meta = meta;
  document.title = meta.title;
  el.title.textContent = meta.title;
  el.loaderName.textContent = meta.title;
  if (meta.allowDownload) {
    el.btnDl.hidden = false;
    el.btnDl.href = `/api/pdf/${id}`;
    el.btnDl.setAttribute('download', meta.title.replace(/[\\/:*?"<>|]+/g, '') + '.pdf');
  }

  try {
    pdfjsLib = await import('/vendor/pdfjs/build/pdf.min.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.mjs';
  } catch (e) {
    console.error(e);
    return fatal('This browser cannot open the viewer. Update it or try a recent version of Chrome, Edge or Firefox.', e);
  }

  setLoader('Opening the PDF…', 0.05);
  const task = pdfjsLib.getDocument({
    url: `/api/pdf/${id}`,
    rangeChunkSize: 1 << 21,
    disableAutoFetch: true,
    disableStream: false,
    cMapUrl: '/vendor/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
    wasmUrl: '/vendor/pdfjs/wasm/',
    iccUrl: '/vendor/pdfjs/iccs/',
    enableXfa: false,
  });
  task.onProgress = ({ loaded, total }) => {
    if (total) setLoader(null, 0.05 + 0.5 * Math.min(1, loaded / total));
  };
  try {
    S.pdf = await task.promise;
  } catch (e) {
    console.error(e);
    return fatal('The PDF could not be opened.', e);
  }
  S.n = S.pdf.numPages;

  const first = await S.pdf.getPage(1);
  const vp = first.getViewport({ scale: 1 });
  S.ref = { w: vp.width, h: vp.height };

  let saved = null;
  try { saved = localStorage.getItem('portafolio.mode'); } catch {}
  S.mode = saved === 'spread' || saved === 'single' ? saved : S.ref.w >= S.ref.h ? 'single' : 'spread';
  if (S.n < 2) S.mode = 'single';

  buildViews();
  layout();
  const m = /[#&]p=(\d+)/.exec(location.hash);
  S.v = viewOfPage(m ? clamp(parseInt(m[1], 10), 1, S.n) : 1);
  setLoader('Preparing the first page…', 0.7);
  try {
    await paintView(S.v);
  } catch (e) {
    console.error(e);
    return fatal('The first page could not be drawn.', e);
  }
  settled = true;
  el.loaderRetry.hidden = true;
  setLoader(null, 1);
  updateUI();
  el.loader.classList.add('done');
  preload();
  pokeUI();
}

// ---------- vistas (hoja o libro) ----------
function buildViews() {
  const v = [];
  if (S.mode === 'spread') {
    v.push([null, 1]);
    for (let k = 1; 2 * k <= S.n; k++) v.push([2 * k, 2 * k + 1 <= S.n ? 2 * k + 1 : null]);
  } else {
    for (let p = 1; p <= S.n; p++) v.push([null, p]);
  }
  S.views = v;
}
const viewOfPage = (p) => (S.mode === 'spread' ? (p === 1 ? 0 : Math.floor(p / 2)) : p - 1);
const firstPageOf = (v) => S.views[v][0] ?? S.views[v][1];

// ---------- maqueta ----------
const slotL = mkSlot('l');
const slotR = mkSlot('r');
el.book.append(slotL.el, slotR.el);
const slots = [slotL, slotR];

function mkSlot(side) {
  const e = document.createElement('div');
  e.className = 'slot ' + side;
  e.innerHTML = '<canvas class="base"></canvas><div class="gutter"></div><div class="cast"></div>';
  return { side, el: e, base: e.querySelector('canvas.base'), cast: e.querySelector('.cast'), tile: null, hi: null, pageNum: null, x: 0, gen: 0, task: null, info: null };
}

function layout() {
  const vw = el.vp.clientWidth, vh = el.vp.clientHeight;
  const ns = S.mode === 'spread' ? 2 : 1;
  const aspect = S.ref.w / S.ref.h;
  const small = vw < 720;
  const padX = small ? 10 : 64, padT = small ? 40 : 52, padB = small ? 74 : 88;
  const availH = Math.max(120, vh - padT - padB);
  const H = Math.max(80, Math.min(availH, (vw - 2 * padX) / (ns * aspect)));
  const W = H * aspect;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  L = { vw, vh, ns, W, H, bookW: W * ns, padT, padB, availH, dpr, dprB: Math.min(dpr, 2.5) };
  el.book.style.width = L.bookW + 'px';
  el.book.style.height = H + 'px';
  el.book.className = ns === 1 ? 'single' : 'spread';
  slotL.x = 0;
  slotR.x = ns === 2 ? W : 0;
  for (const s of slots) {
    s.el.style.width = W + 'px';
    s.el.style.height = H + 'px';
    s.el.style.left = s.x + 'px';
    s.base.style.width = W + 'px';
    s.base.style.height = H + 'px';
  }
  slotL.el.style.display = ns === 2 ? 'block' : 'none';
  el.btnMode.innerHTML = S.mode === 'spread' ? ICON_BOOK : ICON_SHEET;
  el.btnMode.title = S.mode === 'spread' ? 'Single pages (B)' : 'Book view (B)';
  el.btnMode.disabled = S.n < 2;
  S.z = S.zT = 1;
  centerBook();
  applyTransform();
}

function centerBook() {
  S.px = (L.vw - L.bookW) / 2;
  S.py = L.padT + (L.availH - L.H) / 2;
}

function applyTransform() {
  el.stage.style.transform = `translate(${S.px}px, ${S.py}px) scale(${S.z})`;
  el.vp.classList.toggle('zoomed', S.z > 1.001);
  el.zoomLbl.textContent = Math.round(S.z * 100) + '%';
  updateHiVisibility();
}

function clampPan() {
  const bw = L.bookW * S.z, bh = L.H * S.z;
  const mx = 0.3 * L.vw, my = 0.3 * L.vh; // cuánto "escritorio" se puede ver al arrastrar
  S.px = clamp(S.px, L.vw - bw - mx, mx);
  S.py = clamp(S.py, L.vh - bh - my, my);
}

// ---------- caché de páginas a tamaño de ajuste ----------
const cache = new Map(); // clave -> canvas
const inflight = new Map();
let cacheBytes = 0;
const CACHE_BUDGET = DEV.cacheBudget;
let fgActive = 0;

const keyOf = (n) => `${n}|${Math.round(L.W)}x${Math.round(L.H)}|${L.dprB}`;
function trimCache() {
  for (const [k, c] of cache) {
    if (cacheBytes <= CACHE_BUDGET) break;
    cache.delete(k);
    cacheBytes -= c.width * c.height * 4;
  }
}
const peek = (n) => cache.get(keyOf(n)) || null;

function fitInSlot(vp1) {
  const fs = Math.min(L.W / vp1.width, L.H / vp1.height);
  const cw = vp1.width * fs, ch = vp1.height * fs;
  return { fs, cw, ch, ox: (L.W - cw) / 2, oy: (L.H - ch) / 2 };
}

function getBitmap(n, background = false) {
  const key = keyOf(n);
  if (cache.has(key)) {
    const c = cache.get(key);
    cache.delete(key); cache.set(key, c);
    return Promise.resolve(c);
  }
  // Si ya hay un trabajo en curso se reutiliza. Excepción: una petición en primer plano NO debe esperar a una
  // precarga de baja prioridad que aún no empezó (esa cola espera a que termine el volteo, y el volteo
  // esperaba a esa página: se bloqueaban mutuamente y el cambio de página se quedaba sin responder).
  const cur = inflight.get(key);
  if (cur && (background || cur.started || !cur.bg)) return cur.promise;
  const rec = { bg: background, started: !background, promise: null };
  const dprB = L.dprB, W = L.W, H = L.H;
  const run = async () => {
    rec.started = true;
    const hit = cache.get(key);
    if (hit) return hit;
    const other = inflight.get(key);
    if (other && other !== rec) return other.promise; // otro trabajo tomó el relevo
    if (!background) { fgActive++; busy(true); }
    try {
      const page = await S.pdf.getPage(n);
      const vp1 = page.getViewport({ scale: 1 });
      const f = fitInSlot(vp1);
      const c = document.createElement('canvas');
      c.width = Math.round(W * dprB);
      c.height = Math.round(H * dprB);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      const viewport = page.getViewport({ scale: f.fs * dprB });
      await page.render({ canvasContext: ctx, viewport, transform: [1, 0, 0, 1, f.ox * dprB, f.oy * dprB] }).promise;
      if (key === keyOf(n)) {
        cache.set(key, c);
        cacheBytes += c.width * c.height * 4;
        trimCache();
      }
      return c;
    } finally {
      if (!background) { fgActive--; busy(false); }
      if (inflight.get(key) === rec) inflight.delete(key);
    }
  };
  inflight.set(key, rec); // antes de arrancar: run() comprueba que sigue siendo el trabajo vigente
  rec.promise = background ? lowQueue(run) : run();
  return rec.promise;
}

// cola de baja prioridad: espera a que no haya trabajo en primer plano
let lowChain = Promise.resolve();
function lowQueue(fn) {
  const next = lowChain.then(async () => {
    while (fgActive > 0 || flip) await new Promise((r) => setTimeout(r, 80));
    return fn();
  });
  lowChain = next.catch(() => {});
  return next;
}

let busyCount = 0, busyTimer = 0;
function busy(on) {
  busyCount += on ? 1 : -1;
  clearTimeout(busyTimer);
  if (busyCount > 0) busyTimer = setTimeout(() => el.busy.classList.add('on'), 250);
  else el.busy.classList.remove('on');
}

function preload() {
  wantHi();
  const want = [];
  for (const dv of [1, -1, 2]) {
    const v = S.views[S.v + dv];
    if (v) for (const p of v) if (p != null) want.push(p);
  }
  for (const p of want) if (!peek(p)) getBitmap(p, true).catch(() => {});
}

// ---------- dibujar en las ranuras ----------
function setSlotBitmap(slot, n, bmp) {
  cancelTile(slot);
  removeTile(slot);
  detachHi(slot);
  slot.pageNum = n;
  slot.el.classList.toggle('empty', n == null);
  const b = slot.base;
  if (n == null || !bmp) {
    b.width = b.height = 1;
    return;
  }
  b.width = bmp.width;
  b.height = bmp.height;
  b.getContext('2d').drawImage(bmp, 0, 0);
  attachHi(slot);
}

async function paintView(v) {
  const [l, r] = S.views[v];
  const [bl, br] = await Promise.all([
    L.ns === 2 && l != null ? getBitmap(l) : null,
    r != null ? getBitmap(r) : null,
  ]);
  setSlotBitmap(slotL, L.ns === 2 ? l : null, bl);
  setSlotBitmap(slotR, r, br);
  paintStack();
}

function paintStack() {
  const [l, r] = S.views[S.v];
  const done = Math.max(0, (l ?? r) - 1);
  const left = Math.max(0, S.n - (r ?? l));
  const lines = (count, dir) => {
    const out = [];
    const c = Math.min(7, Math.round((count / Math.max(1, S.n)) * 12));
    for (let i = 1; i <= c; i++) out.push(`${dir * i}px 0 0 ${i % 2 ? '#e9e6df' : '#d3d0c8'}`);
    return out;
  };
  const ground = ['0 22px 50px rgba(0,0,0,.45)', '0 4px 10px rgba(0,0,0,.35)'];
  if (L.ns === 2) {
    slotL.el.style.boxShadow = [...lines(done, -1), ...ground].join(',');
    slotR.el.style.boxShadow = [...lines(left, 1), ...ground].join(',');
  } else {
    slotR.el.style.boxShadow = [...lines(left, 1), ...lines(done, -1), ...ground].join(',');
  }
}

// ---------- resolución máxima ----------
// Si el documento se subió con "resolución máxima siempre", cada página se prepara de antemano en un
// lienzo grande (hasta HQ.px píxeles, unos 300 ppp en una hoja A3). Con eso el zoom se ve nítido al
// instante, sin esperar a que se redibuje. Encima, la tesela vectorial exacta sigue llegando y reemplaza
// al lienzo grande (que al reducirlo un poco queda algo más blando y puede dar moiré en tramas finas).
// m = píxeles de lienzo por píxel de pantalla con zoom 1.
const hiCache = new Map(); // clave -> { n, levels: [{ c, m }] (de menor a mayor), bytes }
const hiJobs = new Map();  // clave -> { promise, task }
let hiBytes = 0;
let hiWanted = new Set();  // páginas que se quieren preparar
let hiKeep = new Set();    // páginas a la vista: no se descartan de la memoria
const hiOn = () => !!(S.meta && S.meta.hires) && !HQ.off;
const hiKey = (n) => `${n}|${Math.round(L.W)}x${Math.round(L.H)}|${L.dpr}`;

function freeLevels(levels) {
  for (const lv of levels) { lv.c.remove(); lv.c.width = lv.c.height = 0; } // libera la memoria ya, sobre todo en Safari
}
function trimHi() {
  for (const [k, e] of hiCache) {
    if (hiBytes <= HQ.budget()) break;
    if (hiKeep.has(e.n)) continue;
    hiCache.delete(k); hiBytes -= e.bytes;
    for (const s of slots) if (s.hi === e) detachHi(s);
    freeLevels(e.levels);
  }
}
function clearHi() {
  for (const j of hiJobs.values()) { try { j.task && j.task.cancel(); } catch {} }
  hiJobs.clear();
  for (const s of slots) detachHi(s);
  for (const e of hiCache.values()) freeLevels(e.levels);
  hiCache.clear(); hiBytes = 0; hiWanted = new Set(); hiKeep = new Set();
}

function wantHi() {
  if (!hiOn() || !S.pdf || !L) return;
  const cur = (S.views[S.v] || []).filter((p) => p != null);
  const list = [...cur];
  for (const dv of [1, -1]) for (const p of S.views[S.v + dv] || []) if (p != null) list.push(p);
  const maxPages = Math.max(cur.length, Math.floor(HQ.budget() / (HQ.px * 5)));
  hiWanted = new Set(list.slice(0, maxPages));
  hiKeep = new Set(cur);
  for (const [k, j] of hiJobs) if (j.task && !hiWanted.has(parseInt(k, 10))) { try { j.task.cancel(); } catch {} }
  for (const p of hiWanted) ensureHi(p).catch(() => {});
}

function ensureHi(n) {
  const key = hiKey(n);
  const hit = hiCache.get(key);
  if (hit) { hiCache.delete(key); hiCache.set(key, hit); return Promise.resolve(hit); }
  if (hiJobs.has(key)) return hiJobs.get(key).promise;
  const W = L.W, H = L.H, dpr = L.dpr;
  const job = { task: null, promise: null };
  job.promise = lowQueue(async () => {
    if (!hiOn() || !hiWanted.has(n) || key !== hiKey(n)) return null;
    try {
      const page = await S.pdf.getPage(n);
      const vp1 = page.getViewport({ scale: 1 });
      const fs = Math.min(W / vp1.width, H / vp1.height);
      const hs = Math.min(Math.sqrt(HQ.px / (W * H)), HQ.side / Math.max(W, H), HQ.maxMult * dpr); // px de lienzo por px CSS
      if (hs < dpr * 1.5) return null; // no mejora lo bastante frente al lienzo normal
      const c = document.createElement('canvas');
      c.width = Math.round(W * hs); c.height = Math.round(H * hs);
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('lienzo grande no disponible');
      const ox = (W - vp1.width * fs) / 2, oy = (H - vp1.height * fs) / 2;
      const task = page.render({
        canvasContext: ctx,
        viewport: page.getViewport({ scale: fs * hs }),
        transform: [1, 0, 0, 1, ox * hs, oy * hs],
        background: '#ffffff',
      });
      job.task = task;
      await task.promise;
      job.task = null;
      // niveles intermedios, reducidos con suavizado de calidad: así un zoom pequeño nunca
      // comprime de golpe un lienzo enorme (se vería con dientes en las líneas finas)
      const levels = [{ c, m: hs / dpr }];
      let prev = c, m = hs / dpr;
      while (m / 2 >= 1.9) {
        m /= 2;
        const d = document.createElement('canvas');
        d.width = Math.round(W * dpr * m); d.height = Math.round(H * dpr * m);
        const dx = d.getContext('2d');
        dx.imageSmoothingEnabled = true; dx.imageSmoothingQuality = 'high';
        dx.drawImage(prev, 0, 0, d.width, d.height);
        levels.unshift({ c: d, m });
        prev = d;
      }
      const bytes = levels.reduce((a, lv) => a + lv.c.width * lv.c.height * 4, 0);
      if (!hiOn() || key !== hiKey(n)) { freeLevels(levels); return null; }
      const entry = { n, levels, bytes };
      hiCache.set(key, entry); hiBytes += bytes;
      trimHi();
      for (const s of slots) if (s.pageNum === n) attachHi(s);
      scheduleTiles(0);
      return entry;
    } catch (e) {
      job.task = null;
      if (e && e.name === 'RenderingCancelledException') return null;
      // sin memoria o lienzo demasiado grande para este equipo: se baja la calidad y se reintenta
      console.warn('full resolution', e);
      HQ.px = Math.floor(HQ.px * 0.5);
      if (HQ.px < 6e6) HQ.off = true;
      setTimeout(wantHi, 0);
      return null;
    }
  }).finally(() => hiJobs.delete(key));
  hiJobs.set(key, job);
  return job.promise;
}

function attachHi(slot) {
  detachHi(slot);
  if (slot.pageNum == null) return;
  const e = hiCache.get(hiKey(slot.pageNum));
  if (!e) return;
  slot.hi = e;
  const before = slot.tile || slot.el.querySelector('.gutter');
  for (const lv of e.levels) {
    lv.c.className = 'hi';
    lv.c.style.width = L.W + 'px';
    lv.c.style.height = L.H + 'px';
    lv.c.style.display = 'none';
    slot.el.insertBefore(lv.c, before);
  }
  updateHiVisibility();
}
function detachHi(slot) {
  if (!slot.hi) return;
  for (const lv of slot.hi.levels) lv.c.remove();
  slot.hi = null;
}
function updateHiVisibility() {
  for (const s of slots) {
    if (!s.hi) continue;
    let on = null;
    if (S.z > 1.001) {
      on = s.hi.levels[s.hi.levels.length - 1];
      for (const lv of s.hi.levels) if (lv.m >= S.z * 0.98) { on = lv; break; }
    }
    for (const lv of s.hi.levels) {
      const d = lv === on ? 'block' : 'none';
      if (lv.c.style.display !== d) lv.c.style.display = d;
    }
  }
}
// ---------- teselas vectoriales para zoom ----------
let tileTimer = 0;
function scheduleTiles(delay = 130) {
  clearTimeout(tileTimer);
  tileTimer = setTimeout(updateTiles, delay);
}
function cancelTile(slot) {
  slot.gen++;
  if (slot.task) { try { slot.task.cancel(); } catch {} slot.task = null; }
}
function removeTile(slot) {
  if (slot.tile) { slot.tile.remove(); slot.tile = null; }
  slot.info = null;
}
function visibleRect(slot) {
  const x0 = (0 - S.px) / S.z - slot.x, y0 = (0 - S.py) / S.z;
  const x1 = (L.vw - S.px) / S.z - slot.x, y1 = (L.vh - S.py) / S.z;
  return { x0: Math.max(0, x0), y0: Math.max(0, y0), x1: Math.min(L.W, x1), y1: Math.min(L.H, y1) };
}
function updateTiles() {
  if (flip) return;
  if (S.z <= 1.001) {
    for (const s of slots) { cancelTile(s); removeTile(s); }
    return;
  }
  for (const s of slots) if (s.pageNum != null && (s !== slotL || L.ns === 2)) renderTile(s);
}
function needsTile(s) {
  const vr = visibleRect(s);
  if (vr.x1 - vr.x0 < 1 || vr.y1 - vr.y0 < 1) return false;
  const i = s.info;
  if (!i) return true;
  if (Math.abs(i.z - S.z) / S.z > 0.002) return true;
  const t = 1.5;
  return vr.x0 < i.x0 - t || vr.y0 < i.y0 - t || vr.x1 > i.x1 + t || vr.y1 > i.y1 + t;
}
async function renderTile(s) {
  if (!needsTile(s)) {
    const vr = visibleRect(s);
    if (vr.x1 - vr.x0 < 1 || vr.y1 - vr.y0 < 1) removeTile(s);
    return;
  }
  cancelTile(s);
  const gen = s.gen;
  const n = s.pageNum;
  const z = S.z, dpr = L.dpr;
  const vr = visibleRect(s);
  // alinear el origen a la rejilla de píxeles físicos para que 1 px de lienzo = 1 px de pantalla
  const snap = (rel, origin, slotOff) => {
    const abs = origin + (slotOff + rel) * z;
    return (Math.round(abs * dpr) / dpr - origin) / z - slotOff;
  };
  let x0, y0, x1, y1, cw, ch;
  // margen alrededor de lo visible; si la tesela no cabe en la memoria del equipo, se reduce
  for (const mf of [0.22, 0.1, 0.03, 0]) {
    const mx = (mf * L.vw) / z, my = (mf * L.vh) / z;
    x0 = Math.max(0, vr.x0 - mx); y0 = Math.max(0, vr.y0 - my);
    x1 = Math.min(L.W, vr.x1 + mx); y1 = Math.min(L.H, vr.y1 + my);
    x0 = Math.max(0, snap(x0, S.px, s.x));
    y0 = Math.max(0, snap(y0, S.py, 0));
    cw = Math.ceil((x1 - x0) * z * dpr); ch = Math.ceil((y1 - y0) * z * dpr);
    if (cw * ch <= DEV.tileMax) break;
  }
  if (cw < 2 || ch < 2 || cw * ch > DEV.tileMax) return;
  try {
    const page = await S.pdf.getPage(n);
    if (gen !== s.gen) return;
    const vp1 = page.getViewport({ scale: 1 });
    const f = fitInSlot(vp1);
    const sc = f.fs * z * dpr;
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    c.className = 'tile';
    const ctx = c.getContext('2d');
    const tx = -((x0 - f.ox) * z * dpr), ty = -((y0 - f.oy) * z * dpr);
    const task = page.render({
      canvasContext: ctx,
      viewport: page.getViewport({ scale: sc }),
      transform: [1, 0, 0, 1, tx, ty],
      background: '#ffffff',
    });
    s.task = task;
    await task.promise;
    if (gen !== s.gen) return;
    s.task = null;
    c.style.left = x0 + 'px';
    c.style.top = y0 + 'px';
    c.style.width = cw / (z * dpr) + 'px';
    c.style.height = ch / (z * dpr) + 'px';
    const old = s.tile;
    s.el.insertBefore(c, s.el.querySelector('.gutter'));
    if (old) old.remove();
    s.tile = c;
    s.info = { z, x0, y0, x1: x0 + cw / (z * dpr), y1: y0 + ch / (z * dpr) };
  } catch (e) {
    if (e && e.name === 'RenderingCancelledException') return;
    console.warn('tile', e);
  }
}

// ---------- zoom y pan ----------
function zoomAt(nz, ax, ay) {
  nz = clamp(nz, 1, ZMAX);
  const k = nz / S.z;
  S.px = ax - (ax - S.px) * k;
  S.py = ay - (ay - S.py) * k;
  S.z = nz;
  if (nz <= 1.0005) { S.z = 1; centerBook(); } else clampPan();
}

let zoomRaf = 0;
function animateZoom() {
  if (zoomRaf) return;
  const step = () => {
    zoomRaf = 0;
    const dz = S.zT - S.z;
    if (Math.abs(dz) < 0.0015 * S.z) {
      zoomAt(S.zT, S.ax, S.ay);
      snapPan();
      applyTransform();
      scheduleTiles(40);
      while (zoomWaiters.length) zoomWaiters.pop()();
      return;
    }
    zoomAt(S.z + dz * 0.24, S.ax, S.ay);
    if (S.zT <= 1.0005) {
      // al alejar hasta el ajuste, la hoja vuelve suavemente al centro
      const cx = (L.vw - L.bookW * S.z) / 2, cy = L.padT + (L.availH - L.H * S.z) / 2;
      S.px += (cx - S.px) * 0.18; S.py += (cy - S.py) * 0.18;
      clampPan();
    }
    applyTransform();
    // una tesela de otra escala se ve como parche: se oculta hasta que llegue la nueva
    for (const sl of slots) {
      if (sl.tile && sl.info) {
        const ratio = S.z / sl.info.z;
        sl.tile.style.visibility = ratio > 0.7 && ratio < 1.5 ? '' : 'hidden';
      }
    }
    zoomRaf = requestAnimationFrame(step);
  };
  zoomRaf = requestAnimationFrame(step);
}
function snapPan() {
  if (S.z > 1.001) {
    S.px = Math.round(S.px * L.dpr) / L.dpr;
    S.py = Math.round(S.py * L.dpr) / L.dpr;
  }
}
function zoomTo(z, ax = L.vw / 2, ay = L.vh / 2) {
  S.zT = clamp(z, 1, ZMAX);
  S.ax = ax; S.ay = ay;
  animateZoom();
}
function resetZoom() {
  if (S.z <= 1.001 && S.zT <= 1.001) return Promise.resolve();
  return new Promise((res) => { zoomWaiters.push(res); zoomTo(1); });
}

el.vp.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (flip || !S.pdf) return;
  let d = e.deltaY;
  if (e.deltaMode === 1) d *= 33; else if (e.deltaMode === 2) d *= 400;
  const rate = e.ctrlKey ? 0.011 : 0.0021;
  const r = el.vp.getBoundingClientRect();
  S.zT = clamp(S.zT * Math.exp(-clamp(d, -240, 240) * rate), 1, ZMAX);
  S.ax = e.clientX - r.left; S.ay = e.clientY - r.top;
  animateZoom();
  pokeUI();
}, { passive: false });

// ---------- punteros: pan, pellizco, volteo por arrastre ----------
const ptrs = new Map();
let drag = null;

el.vp.addEventListener('pointerdown', (e) => {
  if (!S.pdf || e.button > 0) return;
  el.vp.setPointerCapture(e.pointerId);
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    drag = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: S.z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    cancelAnimationFrame(zoomRaf); zoomRaf = 0; S.zT = S.z;
    return;
  }
  drag = { kind: 'press', x0: e.clientX, y0: e.clientY, lx: e.clientX, ly: e.clientY, t0: performance.now(), moved: false, dir: 0, started: false, vx: 0 };
});

el.vp.addEventListener('pointermove', (e) => {
  const p = ptrs.get(e.pointerId);
  if (!p) { hoverEdge(e); return; }
  p.x = e.clientX; p.y = e.clientY;
  if (!drag) return;
  pokeUI();

  if (drag.kind === 'pinch' && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    zoomAt(drag.z0 * (d / drag.d0), mx, my);
    S.px += mx - drag.mx; S.py += my - drag.my;
    drag.mx = mx; drag.my = my;
    clampPan();
    S.zT = S.z;
    applyTransform();
    return;
  }
  if (drag.kind !== 'press') return;

  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  if (!drag.moved && Math.hypot(dx, dy) > 10) drag.moved = true;
  const mvx = e.clientX - drag.lx, mvy = e.clientY - drag.ly;
  drag.vx = mvx; drag.lx = e.clientX; drag.ly = e.clientY;

  if (S.z > 1.001) {
    // pan
    el.vp.classList.add('dragging');
    S.px += mvx; S.py += mvy;
    clampPan(); snapPan(); applyTransform();
    scheduleTilesIfNeeded();
    return;
  }
  // volteo por arrastre
  if (flip && drag.started) {
    setFlipP(clamp((flip.dir === 1 ? -dx : dx) / (L.W * (L.ns === 2 ? 1.1 : 0.8)), 0, 1));
    return;
  }
  if (!drag.started && !drag.pending && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
    const dir = dx < 0 ? 1 : -1;
    if (S.v + dir < 0 || S.v + dir >= S.views.length) return;
    const d = drag;
    d.pending = true;
    startFlip(dir).then((f) => {
      d.pending = false;
      if (!f) return;
      d.started = true;
      if (drag !== d) { finishFlip(true, 450); return; }
      const dxn = d.lx - d.x0;
      setFlipP(clamp((f.dir === 1 ? -dxn : dxn) / (L.W * (L.ns === 2 ? 1.1 : 0.8)), 0, 1));
    });
  }
});

function endPointer(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  el.vp.classList.remove('dragging');
  const d = drag;
  if (d && d.kind === 'pinch') {
    if (ptrs.size < 2) { drag = null; snapPan(); applyTransform(); scheduleTiles(60); }
    return;
  }
  drag = null;
  if (!d) return;
  if (S.z > 1.001) { scheduleTiles(30); return; }
  if (d.started && flip) {
    const fast = d.vx * (flip.dir === 1 ? -1 : 1) > 5;
    finishFlip(flip.p > 0.22 || fast);
    return;
  }
  if (d.pending) { return; }
  if (!d.moved && performance.now() - d.t0 < 450 && e.type === 'pointerup') clickAt(e);
}
el.vp.addEventListener('pointerup', endPointer);
el.vp.addEventListener('pointercancel', endPointer);

function zoneOf(e) {
  if (S.z > 1.001) return 0; // durante un volteo los clics en el borde se encolan en go()
  const r = el.vp.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  const bx0 = S.px, bx1 = S.px + L.bookW;
  if (y < S.py || y > S.py + L.H) return 0;
  const edge = Math.min(0.22 * L.bookW, 220);
  if (x >= bx0 && x < bx0 + edge && S.v > 0) return -1;
  if (x <= bx1 && x > bx1 - edge && S.v < S.views.length - 1) return 1;
  return 0;
}
function hoverEdge(e) {
  pokeUI();
  el.vp.classList.toggle('edge', zoneOf(e) !== 0);
}
function clickAt(e) {
  const z = zoneOf(e);
  if (z) go(z);
}

el.vp.addEventListener('dblclick', (e) => {
  if (!S.pdf || flip) return;
  const r = el.vp.getBoundingClientRect();
  if (S.z > 1.05) zoomTo(1);
  else zoomTo(3, e.clientX - r.left, e.clientY - r.top);
});

let tileRaf = 0;
function scheduleTilesIfNeeded() {
  if (tileRaf) return;
  tileRaf = requestAnimationFrame(() => {
    tileRaf = 0;
    for (const s of slots) if (s.pageNum != null && (s !== slotL || L.ns === 2) && needsTile(s)) { scheduleTiles(60); return; }
  });
}

// ---------- volteo de página ----------
function faceEl(kind, bmp) {
  const f = document.createElement('div');
  f.className = 'face ' + kind;
  if (bmp) {
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    f.append(c);
  }
  const sh = document.createElement('div');
  sh.className = 'shade';
  f.append(sh);
  return f;
}

async function startFlip(dir) {
  if (flip || !S.pdf) return null;
  const to = S.v + dir;
  if (to < 0 || to >= S.views.length) return null;
  if (S.z > 1.001 || S.zT > 1.001) await resetZoom();
  if (flip) return null;
  flip = { pending: true };
  const from = S.views[S.v], tv = S.views[to];
  const two = L.ns === 2;
  const frontN = dir === 1 ? from[1] : tv[1];
  const backN = !two ? null : dir === 1 ? tv[0] : from[0];
  const underR = dir === 1 ? tv[1] : null;
  const underL = two && dir === -1 ? tv[0] : null;
  let bm;
  try {
    bm = await Promise.all([frontN, backN, underR, underL].map((n) => (n != null ? getBitmap(n) : null)));
  } catch (e) { flip = null; console.error(e); return null; }
  const [fb, bb, ur, ul] = bm;

  const leaf = document.createElement('div');
  leaf.className = 'leaf';
  leaf.style.left = (two ? L.W : 0) + 'px';
  leaf.style.width = L.W + 'px';
  leaf.style.height = L.H + 'px';
  const front = faceEl('front', fb), back = faceEl('back', bb);
  leaf.append(front, back);
  el.book.append(leaf);
  if (dir === 1) setSlotBitmap(slotR, tv[1], ur);
  else if (two) setSlotBitmap(slotL, tv[0], ul);
  paintStackFor(to);

  flip = { dir, from: S.v, to, leaf, front, back, p: 0, ur, ul };
  setFlipP(0);
  return flip;
}

function paintStackFor(v) {
  const keep = S.v;
  S.v = v; paintStack(); S.v = keep;
}

function setFlipP(p) {
  if (!flip) return;
  flip.p = p;
  const th = flip.dir === 1 ? -180 * p : -180 * (1 - p);
  const a = Math.abs(th) * Math.PI / 180;
  const sh = Math.sin(a);
  flip.leaf.style.transform = `rotateY(${th}deg)`;
  flip.front.lastChild.style.opacity = (sh * 0.5).toFixed(3);
  flip.back.lastChild.style.opacity = (sh * 0.5).toFixed(3);
  if (L.ns === 1) {
    const t = Math.abs(th);
    flip.leaf.style.opacity = t <= 62 ? 1 : clamp(1 - (t - 62) / 58, 0, 1).toFixed(3);
  }
  slotR.cast.style.opacity = (sh * 0.55).toFixed(3);
  slotL.cast.style.opacity = L.ns === 2 ? (sh * 0.55).toFixed(3) : 0;
}

function animateP(from, to, ms) {
  return new Promise((res) => {
    const t0 = performance.now();
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = (now) => {
      const k = clamp((now - t0) / ms, 0, 1);
      setFlipP(from + (to - from) * ease(k));
      k < 1 ? requestAnimationFrame(step) : res();
    };
    requestAnimationFrame(step);
  });
}

async function finishFlip(commit, ms) {
  const f = flip;
  if (!f || f.done) return;
  f.done = true;
  try {
    const target = commit ? 1 : 0;
    const dist = Math.abs(target - f.p);
    await animateP(f.p, target, ms ?? Math.max(160, 760 * dist));
    const v = commit ? f.to : f.from;
    const [l, r] = S.views[v];
    const two = L.ns === 2;
    // dejar las ranuras exactamente como quedan tras el volteo
    const [bl, br] = await Promise.all([two && l != null ? getBitmap(l) : null, r != null ? getBitmap(r) : null]);
    setSlotBitmap(slotL, two ? l : null, bl);
    setSlotBitmap(slotR, r, br);
    S.v = v;
  } catch (e) {
    console.error(e);
    paintView(S.v).catch(() => {});
  } finally {
    // pase lo que pase, la hoja se quita y el visor queda libre para el siguiente cambio
    f.leaf.remove();
    slotL.cast.style.opacity = slotR.cast.style.opacity = 0;
    flip = null;
    paintStack();
    updateUI();
    preload();
    if (resizeAfterFlip) { resizeAfterFlip = false; rebuild(firstPageOf(S.v)); }
  }
}

// Las órdenes de cambio de página se encolan: antes, una tecla o un clic que llegaba
// mientras otra hoja estaba girando se perdía y parecía que la página "no respondía".
let navPending = 0, navBusy = false;
async function go(dir) {
  navPending = clamp(navPending + dir, -8, 8);
  if (navBusy) return;
  navBusy = true;
  try {
    while (navPending !== 0) {
      const d = Math.sign(navPending);
      navPending -= d;
      if (S.v + d < 0 || S.v + d >= S.views.length) { navPending = 0; break; }
      const f = await startFlip(d);
      if (!f) { navPending = 0; break; }                  // p. ej. hay un arrastre en curso
      await finishFlip(true, navPending !== 0 ? 200 : undefined); // con órdenes en cola, giros más rápidos
    }
  } catch (e) {
    console.error(e);
    navPending = 0;
  } finally {
    navBusy = false;
  }
}

async function gotoPage(p) {
  p = clamp(Math.round(p) || 1, 1, S.n);
  const v = viewOfPage(p);
  if (flip || v === S.v) { updateUI(); return; }
  if (Math.abs(v - S.v) === 1) return go(v - S.v);
  await resetZoom();
  S.v = v;
  await paintView(v);
  updateUI();
  preload();
}

// ---------- interfaz ----------
function updateUI() {
  const [l, r] = S.views[S.v];
  const a = l ?? r, b = r ?? l;
  el.pageInput.value = L.ns === 2 && l != null && r != null ? `${l}–${r}` : String(a);
  el.total.textContent = `/ ${S.n}`;
  const atStart = S.v === 0, atEnd = S.v === S.views.length - 1;
  el.btnPrev.disabled = atStart; el.btnNext.disabled = atEnd;
  el.prev.disabled = atStart; el.next.disabled = atEnd;
  try { history.replaceState(null, '', `#p=${a}`); } catch {}
  for (const t of el.grid.children) t.classList.toggle('cur', +t.dataset.p === a || +t.dataset.p === b);
}

let uiTimer = 0;
function pokeUI() {
  document.body.classList.add('ui');
  el.title.style.opacity = 1;
  clearTimeout(uiTimer);
  uiTimer = setTimeout(() => {
    if (el.index.classList.contains('open') || document.activeElement === el.pageInput) return;
    document.body.classList.remove('ui');
    el.title.style.opacity = 0;
  }, 3200);
}
for (const t of ['mousemove', 'touchstart', 'keydown']) window.addEventListener(t, pokeUI, { passive: true });

el.prev.onclick = el.btnPrev.onclick = () => go(-1);
el.next.onclick = el.btnNext.onclick = () => go(1);
$('#btnZoomIn').onclick = () => zoomTo(S.zT * 1.6);
$('#btnZoomOut').onclick = () => zoomTo(S.zT / 1.6);
$('#btnFull').onclick = toggleFull;
el.btnMode.onclick = () => setMode(S.mode === 'spread' ? 'single' : 'spread');
$('#btnIndex').onclick = () => openIndex(true);
$('#closeIndex').onclick = () => openIndex(false);

function toggleFull() {
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  } catch {}
}

el.pageInput.addEventListener('focus', () => el.pageInput.select());
el.pageInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') { gotoPage(parseInt(el.pageInput.value, 10)); el.pageInput.blur(); }
  if (e.key === 'Escape') { updateUI(); el.pageInput.blur(); }
});
el.pageInput.addEventListener('blur', updateUI);

window.addEventListener('keydown', (e) => {
  if (!S.pdf || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (el.index.classList.contains('open')) { if (k === 'Escape' || k === 'g' || k === 'G') openIndex(false); return; }
  if (k === 'ArrowRight' || k === 'PageDown' || (k === ' ' && !e.shiftKey)) { e.preventDefault(); go(1); }
  else if (k === 'ArrowLeft' || k === 'PageUp' || (k === ' ' && e.shiftKey)) { e.preventDefault(); go(-1); }
  else if (k === 'Home') gotoPage(1);
  else if (k === 'End') gotoPage(S.n);
  else if (k === '+' || k === '=') zoomTo(S.zT * 1.5);
  else if (k === '-' || k === '_') zoomTo(S.zT / 1.5);
  else if (k === '0' || k === 'Escape') zoomTo(1);
  else if (k === 'f' || k === 'F') toggleFull();
  else if (k === 'g' || k === 'G') openIndex(true);
  else if (k === 'b' || k === 'B') { if (S.n > 1) setMode(S.mode === 'spread' ? 'single' : 'spread'); }
});

async function setMode(m) {
  if (flip || m === S.mode) return;
  const page = firstPageOf(S.v);
  S.mode = m;
  try { localStorage.setItem('portafolio.mode', m); } catch {}
  await rebuild(page);
}

async function rebuild(page) {
  cache.clear(); cacheBytes = 0; inflight.clear();
  clearHi();
  for (const s of slots) { cancelTile(s); removeTile(s); }
  buildViews();
  layout();
  S.v = viewOfPage(page);
  await paintView(S.v);
  updateUI();
  preload();
}

let resizeTimer = 0, resizeAfterFlip = false;
window.addEventListener('resize', () => {
  if (!S.pdf) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (flip) resizeAfterFlip = true; else rebuild(firstPageOf(S.v)); }, 180);
});

// ---------- índice de miniaturas ----------
let gridBuilt = false;
let thumbObs = null;
function buildGrid() {
  gridBuilt = true;
  const w = 190, h = Math.round((w * S.ref.h) / S.ref.w);
  const frag = document.createDocumentFragment();
  thumbObs = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      thumbObs.unobserve(en.target);
      drawThumb(en.target);
    }
  }, { root: el.index, rootMargin: '300px' });
  for (let p = 1; p <= S.n; p++) {
    const b = document.createElement('button');
    b.className = 'thumb';
    b.dataset.p = p;
    b.innerHTML = `<span class="box" style="aspect-ratio:${S.ref.w}/${S.ref.h}"></span><span class="n">${p}</span>`;
    b.onclick = () => { openIndex(false); gotoPage(p); };
    frag.append(b);
    thumbObs.observe(b);
  }
  el.grid.append(frag);
}
function drawThumb(btn) {
  const p = +btn.dataset.p;
  lowQueue(async () => {
    const page = await S.pdf.getPage(p);
    const vp1 = page.getViewport({ scale: 1 });
    const box = btn.querySelector('.box');
    const cssW = box.clientWidth || 190;
    const sc = (cssW / vp1.width) * Math.min(2, window.devicePixelRatio || 1);
    const vp = page.getViewport({ scale: sc });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp, background: '#fff' }).promise;
    box.append(c);
  }).catch(() => {});
}
function openIndex(open) {
  if (!gridBuilt && open) buildGrid();
  el.index.classList.toggle('open', open);
  el.index.setAttribute('aria-hidden', String(!open));
  if (open) {
    updateUI();
    const cur = el.grid.querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'center' });
  }
}

// teclado virtual / zoom del navegador no deben mover el visor
document.addEventListener('gesturestart', (e) => e.preventDefault());

window.__viewer = { dbg: () => ({ fgActive, flip: flip ? Object.keys(flip) : null, navPending, navBusy, inflight: [...inflight].map(([k, r]) => [k, r.bg, r.started]), cache: [...cache.keys()].map((k) => k.split('|')[0]) }), S, get L() { return L; }, go, gotoPage, zoomTo, setMode }; // útil para depurar
load();

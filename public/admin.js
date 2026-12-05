import * as pdfjsLib from '/vendor/pdfjs/build/pdf.min.mjs';
import qrcode from '/vendor/qr/qrcode.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.mjs';

const $ = (s) => document.querySelector(s);
const PART = 8 * 1024 * 1024; // R2 pide partes iguales (salvo la última) de al menos 5 MiB
const PARALLEL = 3;
let KEY = '';
try { KEY = localStorage.getItem('portafolio.key') || ''; } catch {}

// ---------- utilidades ----------
const fmtBytes = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const linkOf = (id) => `${location.origin}/v/${id}`;

class AuthError extends Error {}
async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const r = await fetch(path, { method, body, headers: { 'x-admin-key': KEY, ...headers } });
  if (r.status === 401) throw new AuthError('clave');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}
const jsonBody = (o) => ({ body: JSON.stringify(o), headers: { 'content-type': 'application/json' } });

// ---------- QR ----------
function qrMatrix(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return { n, dark: (r, c) => qr.isDark(r, c) };
}
function qrSvg(text, quiet = 3) {
  const { n, dark } = qrMatrix(text);
  let d = '';
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!dark(r, c)) { c++; continue; }
      let e = c;
      while (e < n && dark(r, e)) e++;
      d += `M${c + quiet} ${r + quiet}h${e - c}v1h${-(e - c)}z`;
      c = e;
    }
  }
  const s = n + quiet * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" shape-rendering="crispEdges"><rect width="${s}" height="${s}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
function qrPng(text, px = 1200) {
  const { n, dark } = qrMatrix(text);
  const quiet = 3, s = n + quiet * 2;
  const cell = Math.floor(px / s);
  const c = document.createElement('canvas');
  c.width = c.height = cell * s;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) if (dark(r, q)) x.fillRect((q + quiet) * cell, (r + quiet) * cell, cell, cell);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const slug = (t) => (t || 'portfolio').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'portfolio';
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch {
    const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  if (btn) { const o = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => (btn.textContent = o), 1400); }
}

// ---------- entrada ----------
async function enter(key) {
  KEY = key;
  try {
    await api('/api/list');
  } catch (e) {
    KEY = '';
    if (e instanceof AuthError) return false;
    throw e;
  }
  try { localStorage.setItem('portafolio.key', key); } catch {}
  $('#gate').hidden = true; $('#app').hidden = false; $('#logout').hidden = false;
  refresh();
  return true;
}
$('#enter').onclick = async () => {
  $('#gateErr').textContent = '';
  const ok = await enter($('#key').value.trim()).catch((e) => { $('#gateErr').textContent = e.message; return null; });
  if (ok === false) $('#gateErr').textContent = 'Wrong key.';
};
$('#key').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#enter').click(); });
$('#logout').onclick = () => {
  try { localStorage.removeItem('portafolio.key'); } catch {}
  KEY = ''; $('#app').hidden = true; $('#gate').hidden = false; $('#logout').hidden = true; $('#key').value = ''; $('#key').focus();
};

// ---------- selección del archivo ----------
let file = null;
const drop = $('#drop'), input = $('#file');
drop.onclick = () => input.click();
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
input.onchange = () => pick(input.files[0]);
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

function pick(f) {
  $('#upErr').hidden = true;
  if (!f) return;
  if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { showErr('The file has to be a PDF.'); return; }
  file = f;
  $('#fileName').textContent = f.name;
  $('#fileSize').textContent = fmtBytes(f.size);
  $('#title').value = f.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ');
  drop.hidden = true; $('#form').hidden = false;
}
$('#cancelPick').onclick = () => { file = null; input.value = ''; $('#form').hidden = true; drop.hidden = false; };
function showErr(m) { const e = $('#upErr'); e.textContent = m; e.hidden = false; }

// ---------- subida por partes ----------
let abortCtl = null;
$('#abort').onclick = () => abortCtl && abortCtl.abort();

function putPart(url, blob, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('x-admin-key', KEY);
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch {}
      if (x.status >= 200 && x.status < 300) resolve(data);
      else { const err = new Error(data.error || `Error ${x.status}`); err.status = x.status; reject(err); }
    };
    x.onerror = () => reject(new Error('Connection lost'));
    signal.addEventListener('abort', () => { x.abort(); reject(new DOMException('cancelado', 'AbortError')); }, { once: true });
    x.send(blob);
  });
}

async function uploadFile() {
  const title = $('#title').value.trim() || file.name.replace(/\.pdf$/i, '');
  const allowDownload = $('#allowDl').checked;
  const hires = $('#hires').checked;
  $('#form').hidden = true; $('#progress').hidden = false; $('#resultCard').hidden = true; $('#upErr').hidden = true;
  abortCtl = new AbortController();
  const { signal } = abortCtl;
  const total = file.size;
  const nParts = Math.max(1, Math.ceil(total / PART));
  const sent = new Array(nParts).fill(0);
  const t0 = performance.now();
  const setStage = (t) => ($('#stage').textContent = t);
  const paint = () => {
    const done = sent.reduce((a, b) => a + b, 0);
    const pct = Math.min(99, Math.floor((done / total) * 100));
    $('#bar').style.width = pct + '%';
    $('#pct').textContent = pct + '%';
    const sec = (performance.now() - t0) / 1000;
    $('#detail').textContent = `${fmtBytes(done)} of ${fmtBytes(total)} · ${fmtBytes(done / Math.max(sec, 0.5))}/s`;
  };
  let init = null;
  try {
    setStage('Uploading the original PDF…');
    init = await api('/api/upload/init', { method: 'POST', ...jsonBody({ title }) });
    const parts = new Array(nParts);
    let next = 0;
    const worker = async () => {
      while (next < nParts) {
        const i = next++;
        const blob = file.slice(i * PART, Math.min(total, (i + 1) * PART));
        let tries = 0;
        for (;;) {
          try {
            const url = `/api/upload/part?id=${init.id}&uploadId=${encodeURIComponent(init.uploadId)}&n=${i + 1}`;
            const r = await putPart(url, blob, (l) => { sent[i] = l; paint(); }, signal);
            parts[i] = { partNumber: r.partNumber, etag: r.etag };
            sent[i] = blob.size; paint();
            break;
          } catch (e) {
            if (e.name === 'AbortError' || (e.status && e.status < 500) || ++tries >= 4) throw e;
            sent[i] = 0;
            await new Promise((r) => setTimeout(r, 800 * tries));
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, nParts) }, worker));
    setStage('Finishing…');
    await api('/api/upload/complete', { method: 'POST', ...jsonBody({ id: init.id, uploadId: init.uploadId, parts, title, allowDownload, hires }) });
    $('#bar').style.width = '100%'; $('#pct').textContent = '100%';

    setStage('Generating cover…');
    $('#detail').textContent = 'Opening the uploaded PDF to check it';
    try {
      await finalize(init.id);
    } catch (e) {
      console.warn('portada', e); // el enlace funciona igual, solo faltaría la miniatura
    }

    $('#progress').hidden = true;
    showResult({ id: init.id, title });
    resetPicker();
    refresh();
  } catch (e) {
    if (init) api('/api/upload/abort', { method: 'POST', ...jsonBody({ id: init.id, uploadId: init.uploadId }) }).catch(() => {});
    $('#progress').hidden = true;
    $('#form').hidden = false;
    if (e instanceof AuthError) showErr('The key is no longer valid. Sign in again.');
    else if (e.name === 'AbortError') showErr('Upload cancelled.');
    else showErr('Upload failed: ' + e.message);
  } finally {
    abortCtl = null;
  }
}
$('#start').onclick = uploadFile;

function resetPicker() { file = null; input.value = ''; $('#form').hidden = true; drop.hidden = false; }

// abre el PDF ya subido, cuenta páginas y sube una portada para la vista previa del enlace
async function finalize(id) {
  const task = pdfjsLib.getDocument({
    url: `/api/pdf/${id}`,
    rangeChunkSize: 1 << 21, disableAutoFetch: true,
    cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', wasmUrl: '/vendor/pdfjs/wasm/', iccUrl: '/vendor/pdfjs/iccs/',
  });
  const doc = await task.promise;
  const page = await doc.getPage(1);
  const vp1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: 1200 / vp1.width });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp, background: '#fff' }).promise;
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.86));
  await api(`/api/doc/${id}`, { method: 'PATCH', ...jsonBody({ pages: doc.numPages }) });
  if (blob) await api(`/api/cover/${id}`, { method: 'PUT', body: blob, headers: { 'content-type': 'image/jpeg' } });
  task.destroy();
}

// ---------- result and QR ----------
const validUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
function flash(btn, text) {
  if (!btn) return;
  const o = btn.dataset.label || (btn.dataset.label = btn.textContent);
  btn.textContent = text;
  setTimeout(() => (btn.textContent = o), 1400);
}
// Redraws the QR from whatever is in the link field. Empty field: back to the address this page is open at.
function refreshQr(state, input, box, openLink, btn) {
  const u = input.value.trim() || linkOf(state.id);
  if (!validUrl(u)) { flash(btn, 'Invalid link'); return; }
  state.url = u;
  input.value = u;
  box.innerHTML = qrSvg(u);
  if (openLink) openLink.href = u;
  flash(btn, 'QR updated');
}

let current = null;
function showResult(item) {
  current = { id: item.id, url: linkOf(item.id), title: item.title };
  $('#resTitle').textContent = item.title;
  $('#resUrl').value = current.url;
  $('#openUrl').href = current.url;
  $('#qrBox').innerHTML = qrSvg(current.url);
  $('#resultCard').hidden = false;
  $('#resultCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
const doRefresh = (e) => refreshQr(current, $('#resUrl'), $('#qrBox'), $('#openUrl'), e && e.currentTarget);
$('#refreshQr').onclick = doRefresh;
$('#resUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') doRefresh(); });
$('#copyUrl').onclick = (e) => copy($('#resUrl').value.trim() || current.url, e.currentTarget);
$('#dlPng').onclick = async () => saveBlob(await qrPng(current.url), `qr-${slug(current.title)}.png`);
$('#dlSvg').onclick = () => saveBlob(new Blob([qrSvg(current.url)], { type: 'image/svg+xml' }), `qr-${slug(current.title)}.svg`);

const dlg = $('#qrDlg');
let dlgItem = null;
function openQr(item) {
  dlgItem = { id: item.id, url: linkOf(item.id), title: item.title };
  $('#dlgTitle').textContent = item.title;
  $('#dlgUrl').value = dlgItem.url;
  $('#dlgQr').innerHTML = qrSvg(dlgItem.url);
  dlg.showModal();
}
const doRefreshDlg = (e) => refreshQr(dlgItem, $('#dlgUrl'), $('#dlgQr'), null, e && e.currentTarget);
$('#dlgRefresh').onclick = doRefreshDlg;
$('#dlgUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') doRefreshDlg(); });
$('#dlgClose').onclick = () => dlg.close();
$('#dlgCopy').onclick = (e) => copy($('#dlgUrl').value.trim() || dlgItem.url, e.currentTarget);
$('#dlgPng').onclick = async () => saveBlob(await qrPng(dlgItem.url), `qr-${slug(dlgItem.title)}.png`);
$('#dlgSvg').onclick = () => saveBlob(new Blob([qrSvg(dlgItem.url)], { type: 'image/svg+xml' }), `qr-${slug(dlgItem.title)}.svg`);
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

// ---------- theme ----------
const themeBtn = $('#themeBtn');
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  themeBtn.textContent = t === 'dark' ? 'Light mode' : 'Dark mode';
  try { localStorage.setItem('portafolio.theme', t); } catch {}
}
themeBtn.onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

// ---------- lista ----------
let items = [];
async function refresh() {
  try { items = (await api('/api/list')).items; } catch (e) { if (e instanceof AuthError) $('#logout').click(); return; }
  const box = $('#list');
  $('#emptyMsg').hidden = items.length > 0;
  box.hidden = items.length === 0;
  box.innerHTML = items.map((it) => `
    <div class="item" data-id="${it.id}">
      ${it.hasCover ? `<img class="cov" alt="" loading="lazy" src="/api/cover/${it.id}">` : '<div class="cov"></div>'}
      <div>
        <div class="t">${esc(it.title)}</div>
        <div class="small">${it.pages ? it.pages + ' pages · ' : ''}${fmtBytes(it.size)} · ${fmtDate(it.createdAt)}${it.allowDownload ? ' · download on' : ''}${it.hires ? ' · full resolution' : ''}</div>
      </div>
      <div class="acts">
        <a href="/v/${it.id}" target="_blank" rel="noopener">Open</a>
        <button data-a="copy">Copy link</button>
        <button data-a="qr">QR</button>
        <button data-a="dl">${it.allowDownload ? 'Turn off download' : 'Allow download'}</button>
        <button data-a="hq">${it.hires ? 'Use standard resolution' : 'Use full resolution'}</button>
        <button data-a="rename">Rename</button>
        <button data-a="del" class="del">Delete</button>
      </div>
    </div>`).join('');
}
$('#list').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  const row = b.closest('.item');
  const it = items.find((x) => x.id === row.dataset.id);
  const a = b.dataset.a;
  try {
    if (a === 'copy') copy(linkOf(it.id), b);
    else if (a === 'qr') openQr(it);
    else if (a === 'dl') { await api(`/api/doc/${it.id}`, { method: 'PATCH', ...jsonBody({ allowDownload: !it.allowDownload }) }); refresh(); }
    else if (a === 'hq') { await api(`/api/doc/${it.id}`, { method: 'PATCH', ...jsonBody({ hires: !it.hires }) }); refresh(); }
    else if (a === 'rename') {
      const t = prompt('New title', it.title);
      if (t && t.trim()) { await api(`/api/doc/${it.id}`, { method: 'PATCH', ...jsonBody({ title: t.trim() }) }); refresh(); }
    } else if (a === 'del') {
      if (confirm(`Delete “${it.title}”?\n\nThe link and the QR will stop working and this cannot be undone.`)) {
        await api(`/api/doc/${it.id}`, { method: 'DELETE' }); refresh();
      }
    }
  } catch (err) { alert(err.message); }
});

// ---------- arranque ----------
(async () => {
  if (KEY) {
    const ok = await enter(KEY).catch(() => false);
    if (ok) return;
  }
  $('#gate').hidden = false;
  $('#key').focus();
})();

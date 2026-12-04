// Worker del portafolio: sirve el visor, entrega el PDF original desde R2
// con soporte de Range y recibe subidas por partes (PDFs pesados) del admin.

const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const ID_RE = /^[a-z0-9]{6,32}$/;
const MAX_PARTS = 600; // con partes de 8 MiB son unos 4.7 GB
const enc = new TextEncoder();

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

const newId = (n = 10) => {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(b, (x) => ID_ALPHABET[x % ID_ALPHABET.length]).join('');
};

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function sha256(s) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

async function isAdmin(request, env) {
  const key = request.headers.get('x-admin-key') || '';
  if (!env.ADMIN_KEY || !key) return false;
  const [a, b] = await Promise.all([sha256(key), sha256(env.ADMIN_KEY)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

const pdfKey = (id) => `pdf/${id}.pdf`;
const metaKey = (id) => `meta/${id}`;
const coverKey = (id) => `cover/${id}.jpg`;

function readMeta(obj) {
  const m = obj.customMetadata || {};
  return {
    id: obj.key.split('/').pop(),
    title: m.title || 'Portafolio',
    allowDownload: m.allowDownload === '1',
    createdAt: m.createdAt || null,
    size: Number(m.size) || 0,
    pages: Number(m.pages) || 0,
    hasCover: m.hasCover === '1',
    hires: m.hires === '1',
  };
}

async function writeMeta(env, id, meta) {
  await env.BUCKET.put(metaKey(id), new Uint8Array(0), {
    customMetadata: {
      title: String(meta.title || 'Portafolio').slice(0, 120),
      allowDownload: meta.allowDownload ? '1' : '0',
      createdAt: meta.createdAt || new Date().toISOString(),
      size: String(meta.size || 0),
      pages: String(meta.pages || 0),
      hasCover: meta.hasCover ? '1' : '0',
      hires: meta.hires ? '1' : '0',
    },
  });
}

async function getMeta(env, id) {
  const head = await env.BUCKET.head(metaKey(id));
  return head ? readMeta(head) : null;
}

// ---------- entrega del PDF con Range ----------
async function servePdf(request, env, id) {
  const key = pdfKey(id);
  const isHead = request.method === 'HEAD';
  const hasRange = request.headers.has('range');
  let obj;
  try {
    obj = isHead ? await env.BUCKET.head(key) : await env.BUCKET.get(key, hasRange ? { range: request.headers } : undefined);
  } catch {
    const head = await env.BUCKET.head(key);
    return new Response(null, {
      status: 416,
      headers: { 'content-range': `bytes */${head ? head.size : 0}` },
    });
  }
  if (!obj) return new Response('No encontrado', { status: 404 });
  if (hasRange && obj.range && !isHead && ((obj.range.offset ?? 0) >= obj.size || obj.range.length === 0)) {
    return new Response(null, { status: 416, headers: { 'content-range': `bytes */${obj.size}` } });
  }

  const headers = new Headers({
    'content-type': 'application/pdf',
    'accept-ranges': 'bytes',
    etag: obj.httpEtag,
    'cache-control': 'public, max-age=3600',
    'content-disposition': 'inline',
    'x-robots-tag': 'noindex, nofollow',
  });

  let status = 200;
  let length = obj.size;
  if (hasRange && obj.range && !isHead) {
    const { offset, length: len } = obj.range;
    const start = offset ?? 0;
    const l = len ?? obj.size - start;
    status = 206;
    length = l;
    headers.set('content-range', `bytes ${start}-${start + l - 1}/${obj.size}`);
  }
  headers.set('content-length', String(length));
  return new Response(isHead ? null : obj.body, { status, headers });
}

// ---------- API de administración ----------
async function admin(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/list' && method === 'GET') {
    const items = [];
    let cursor;
    do {
      const res = await env.BUCKET.list({ prefix: 'meta/', include: ['customMetadata'], cursor });
      for (const o of res.objects) items.push(readMeta(o));
      cursor = res.truncated ? res.cursor : undefined;
    } while (cursor);
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return json({ items });
  }

  if (path === '/api/upload/init' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const id = newId();
    const mp = await env.BUCKET.createMultipartUpload(pdfKey(id), {
      httpMetadata: { contentType: 'application/pdf' },
    });
    return json({ id, uploadId: mp.uploadId });
  }

  if (path === '/api/upload/part' && method === 'PUT') {
    const id = url.searchParams.get('id') || '';
    const uploadId = url.searchParams.get('uploadId') || '';
    const n = parseInt(url.searchParams.get('n') || '', 10);
    if (!ID_RE.test(id) || !uploadId || !(n >= 1 && n <= MAX_PARTS)) return json({ error: 'Parámetros inválidos' }, 400);
    const buf = await request.arrayBuffer();
    if (n === 1) {
      const head = new TextDecoder().decode(buf.slice(0, 5));
      if (head !== '%PDF-') return json({ error: 'El archivo no es un PDF' }, 415);
    }
    const mp = env.BUCKET.resumeMultipartUpload(pdfKey(id), uploadId);
    const part = await mp.uploadPart(n, buf);
    return json({ partNumber: part.partNumber, etag: part.etag });
  }

  if (path === '/api/upload/complete' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const { id, uploadId, parts } = body;
    if (!ID_RE.test(id || '') || !uploadId || !Array.isArray(parts) || !parts.length) return json({ error: 'Parámetros inválidos' }, 400);
    const mp = env.BUCKET.resumeMultipartUpload(pdfKey(id), uploadId);
    const obj = await mp.complete(parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })));
    await writeMeta(env, id, {
      title: body.title,
      allowDownload: !!body.allowDownload,
      hires: !!body.hires,
      size: obj.size,
    });
    return json({ id, size: obj.size });
  }

  if (path === '/api/upload/abort' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    if (ID_RE.test(body.id || '') && body.uploadId) {
      try {
        await env.BUCKET.resumeMultipartUpload(pdfKey(body.id), body.uploadId).abort();
      } catch {}
    }
    return json({ ok: true });
  }

  const doc = path.match(/^\/api\/doc\/([a-z0-9]+)$/);
  if (doc && ID_RE.test(doc[1])) {
    const id = doc[1];
    if (method === 'DELETE') {
      await env.BUCKET.delete([pdfKey(id), metaKey(id), coverKey(id)]);
      return json({ ok: true });
    }
    if (method === 'PATCH') {
      const cur = await getMeta(env, id);
      if (!cur) return json({ error: 'No existe' }, 404);
      const body = await request.json().catch(() => ({}));
      await writeMeta(env, id, {
        ...cur,
        title: body.title ?? cur.title,
        allowDownload: body.allowDownload ?? cur.allowDownload,
        pages: body.pages ?? cur.pages,
        hasCover: body.hasCover ?? cur.hasCover,
        hires: body.hires ?? cur.hires,
      });
      return json({ ok: true });
    }
  }

  const cover = path.match(/^\/api\/cover\/([a-z0-9]+)$/);
  if (cover && ID_RE.test(cover[1]) && method === 'PUT') {
    const id = cover[1];
    const cur = await getMeta(env, id);
    if (!cur) return json({ error: 'No existe' }, 404);
    const buf = await request.arrayBuffer();
    if (buf.byteLength > 3_000_000) return json({ error: 'Portada demasiado grande' }, 413);
    await env.BUCKET.put(coverKey(id), buf, { httpMetadata: { contentType: 'image/jpeg' } });
    await writeMeta(env, id, { ...cur, hasCover: true });
    return json({ ok: true });
  }

  return json({ error: 'Ruta desconocida' }, 404);
}

// ---------- rutas públicas (solo lectura) ----------
async function publicApi(request, env, url) {
  const m = url.pathname.match(/^\/api\/(pdf|meta|cover)\/([a-z0-9]+)$/);
  if (!m || !ID_RE.test(m[2]) || !['GET', 'HEAD'].includes(request.method)) return null;
  const [, kind, id] = m;

  if (kind === 'pdf') return servePdf(request, env, id);

  if (kind === 'meta') {
    const meta = await getMeta(env, id);
    if (!meta) return json({ error: 'No existe' }, 404);
    return json(meta, 200, { 'cache-control': 'public, max-age=60', 'x-robots-tag': 'noindex' });
  }

  const obj = await env.BUCKET.get(coverKey(id));
  if (!obj) return new Response('No encontrado', { status: 404 });
  return new Response(obj.body, {
    headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600', etag: obj.httpEtag },
  });
}

async function serveViewer(request, env, url, id) {
  const meta = ID_RE.test(id) ? await getMeta(env, id) : null;
  const res = await env.ASSETS.fetch(new Request(new URL('/viewer', url), { headers: request.headers }));
  const headers = new Headers(res.headers);
  headers.set('x-robots-tag', 'noindex, nofollow');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('cache-control', 'no-cache');
  const base = new Response(res.body, { status: meta ? 200 : 404, headers });
  if (!meta) return base;
  const title = esc(meta.title);
  const og =
    `<meta property="og:title" content="${title}">` +
    `<meta property="og:type" content="website">` +
    `<meta property="og:description" content="Portafolio en PDF · ${meta.pages ? meta.pages + ' páginas' : 'ver en línea'}">` +
    (meta.hasCover ? `<meta property="og:image" content="${url.origin}/api/cover/${id}">` : '') +
    `<meta name="twitter:card" content="summary_large_image">`;
  return new HTMLRewriter()
    .on('title', { element: (e) => e.setInnerContent(meta.title) })
    .on('head', { element: (e) => e.append(og, { html: true }) })
    .transform(base);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    try {
      if (p.startsWith('/v/')) {
        return serveViewer(request, env, url, p.slice(3).replace(/\/$/, ''));
      }

      if (p.startsWith('/api/')) {
        const pub = await publicApi(request, env, url);
        if (pub) return pub;
        if (!(await isAdmin(request, env))) return json({ error: 'Clave incorrecta' }, 401);
        return await admin(request, env, url);
      }
    } catch (err) {
      console.error(err);
      return json({ error: 'Error interno', detail: String(err && err.message ? err.message : err) }, 500);
    }

    return env.ASSETS.fetch(request);
  },
};

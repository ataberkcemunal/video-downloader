import { cat, zeros } from './bytes.js';
import { L, nativeFetch } from './env.js';
import { AbortedError, HttpError, isHttp, originOf, siteOf } from './util.js';

export const route = {}; // origin → son başarılı yöntem
const parseHeaders = (s) => { const o = {}; for (const l of (s || '').split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) o[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); } return o; };

async function viaPage(url, o, credentials) {
  let r;
  try { r = await nativeFetch(url, { credentials, signal: o.signal, headers: o.range ? { Range: `bytes=${o.range[0]}-${o.range[1]}` } : {} }); } catch { if (o.signal?.aborted) throw new AbortedError(); throw new HttpError(0); }
  if (!r.ok) { r.body?.cancel().catch(() => {}); throw new HttpError(r.status); }
  const headers = Object.fromEntries(r.headers);
  if (o.headOnly) { r.body?.cancel().catch(() => {}); return { status: r.status, headers }; }
  if (!r.body) return { status: r.status, headers, data: new Uint8Array(await r.arrayBuffer()) };
  const rd = r.body.getReader(), parts = [];
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      o.onBytes?.(value.length);
      if (o.onChunk) await o.onChunk(value); else parts.push(value);
    }
  } catch (e) { if (o.signal?.aborted) throw new AbortedError(); if (o.onChunk) throw e; throw new HttpError(0); }
  return { status: r.status, headers, data: parts.length === 1 ? parts[0] : cat(parts) };
}
function viaGM(url, o) {
  return new Promise((res, rej) => {
    const headers = { Referer: o.referer || location.href };
    if (o.range) headers.Range = `bytes=${o.range[0]}-${o.range[1]}`;
    let seen = 0, done = false, req = null;
    const finish = (fn, v) => { if (done) return; done = true; o.signal?.removeEventListener('abort', stop); fn(v); };
    const stop = () => { finish(rej, new AbortedError()); req?.abort?.(); };
    const early = (r) => {
      if (!o.headOnly || done || !(r.readyState >= 2) || !r.status) return;
      if (r.status >= 400) finish(rej, new HttpError(r.status)); else finish(res, { status: r.status, headers: parseHeaders(r.responseHeaders) });
      setTimeout(() => req?.abort?.(), 0);
    };
    if (o.signal?.aborted) return stop();
    o.signal?.addEventListener('abort', stop);
    let host = '';
    try { host = new URL(o.referer || location.href).hostname; } catch { /* boş kalsın */ }
    req = GM_xmlhttpRequest({
      method: 'GET', url, headers, responseType: 'arraybuffer', timeout: o.long ? 0 : 60000,
      // Kötü niyetli bir sayfa, listeye başka sitelerin adresini koyup oturumlu veriyi çektiremesin.
      anonymous: siteOf(new URL(url).hostname) !== siteOf(host),
      onreadystatechange: early,
      onprogress: (e) => { early(e); if (!done && e.loaded > seen) { o.onBytes?.(e.loaded - seen); seen = e.loaded; } },
      onload: (r) => {
        if (r.status >= 400 || !r.status) return finish(rej, new HttpError(r.status));
        const data = r.response ? new Uint8Array(r.response) : zeros(0);
        if (data.length > seen) o.onBytes?.(data.length - seen);
        finish(res, { status: r.status, headers: parseHeaders(r.responseHeaders), data });
      },
      onerror: () => finish(rej, new HttpError(0)), ontimeout: () => finish(rej, new HttpError(0)), onabort: () => finish(rej, new AbortedError()),
    });
  });
}
const METHODS = { page: (u, o) => viaPage(u, o, 'same-origin'), cred: (u, o) => viaPage(u, o, 'include'), gm: viaGM };
export async function request(url, o = {}) {
  if (!isHttp(url)) throw new Error(L('Geçersiz adres', 'Invalid address'));
  const org = originOf(url);
  let order = org === location.origin ? ['page', 'gm'] : ['page', 'cred', 'gm'];
  if (location.protocol === 'https:' && url.startsWith('http:')) order = ['gm'];
  if (o.prefer) order = [o.prefer, ...order.filter((m) => m !== o.prefer)];
  else if (route[org]) order = [route[org], ...order.filter((m) => m !== route[org])];
  let err;
  for (const m of order) {
    try {
      const r = await METHODS[m](url, o);
      if (!o.prefer) route[org] = m;
      return r;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      err = !err || e.status ? e : err;
      if ([404, 410, 416, 429].includes(e.status) || e.status >= 500) break;
    }
  }
  throw err;
}
export const getText = async (url, o) => new TextDecoder().decode((await request(url, o)).data);

export async function probe(url, referer, signal) {
  let best = null;
  for (const prefer of originOf(url) === location.origin ? ['page', 'gm'] : ['gm', 'page']) {
    try {
      const r = await request(url, { prefer, range: [0, 0], headOnly: true, referer, signal });
      const total = +(/\/(\d+)$/.exec(r.headers['content-range'] || '') || [])[1] || 0;
      const res = { ranged: r.status === 206 && total > 0, size: total || (r.status === 200 ? +r.headers['content-length'] || 0 : 0), type: (r.headers['content-type'] || '').split(';')[0] };
      if (res.ranged) return res;
      best = best && best.size ? best : res;
    } catch (e) { if (e instanceof AbortedError) throw e; }
  }
  return best || { ranged: false, size: 0, type: '' };
}

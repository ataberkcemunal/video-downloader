import { cat, zeros } from './bytes.js';
import { L, nativeFetch } from './env.js';
import { isPrivateHost, sameSite } from './site.js';
import { AbortedError, HttpError, hostOf, isHttp, originOf, sleep } from './util.js';

export const route = {}; // origin → son başarılı yöntem
const parseHeaders = (s) => {
  const o = {};
  for (const l of (s || '').split(/\r?\n/)) {
    const i = l.indexOf(':');
    if (i > 0) o[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
  }
  return o;
};

/** Yanıt gövdesini okur; `onChunk` varsa parçaları ona verir, yoksa biriktirip döndürür. */
async function pump(body, o) {
  const rd = body.getReader(),
    parts = [];
  let sinkFailed = false;
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      o.onBytes?.(value.length);
      if (!o.onChunk) parts.push(value);
      else
        try {
          await o.onChunk(value);
        } catch (e) {
          sinkFailed = true;
          throw e;
        }
    }
  } catch (e) {
    rd.cancel().catch(() => {});
    if (o.signal?.aborted) throw new AbortedError();
    if (o.onChunk && sinkFailed) throw e;
    throw o.onChunk ? new Error(L('Bağlantı koptu', 'The connection was lost')) : new HttpError(0);
  }
  return parts.length === 1 ? parts[0] : cat(parts);
}

async function viaPage(url, o, credentials) {
  let r;
  try {
    r = await nativeFetch(url, { credentials, signal: o.signal, headers: o.range ? { Range: `bytes=${o.range[0]}-${o.range[1]}` } : {} });
  } catch {
    if (o.signal?.aborted) throw new AbortedError();
    throw new HttpError(0);
  }
  if (!r.ok) {
    r.body?.cancel().catch(() => {});
    throw new HttpError(r.status, r.headers.get('retry-after') || '');
  }
  const headers = Object.fromEntries(r.headers);
  if (o.headOnly) {
    r.body?.cancel().catch(() => {});
    return { status: r.status, headers };
  }
  if (!r.body) return { status: r.status, headers, data: new Uint8Array(await r.arrayBuffer()) };
  return { status: r.status, headers, data: await pump(r.body, o) };
}
function viaGM(url, o) {
  const from = hostOf(o.referer || location.href),
    // Kötü niyetli bir sayfa, listeye başka sitelerin adresini koyup oturumlu veriyi çektiremesin.
    anonymous = !sameSite(hostOf(url), from);
  return new Promise((res, rej) => {
    const headers = { Referer: o.referer || location.href };
    if (o.range) headers.Range = `bytes=${o.range[0]}-${o.range[1]}`;
    let seen = 0,
      done = false,
      reading = false,
      req = null;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      o.signal?.removeEventListener('abort', stop);
      fn(v);
    };
    const stop = () => {
      finish(rej, new AbortedError());
      req?.abort?.();
    };
    /** Çerez ve yerel ağ kuralları yönlendirmeyle atlatılamasın: yanıt başka yerden geldiyse kullanılmaz. */
    const strayed = (r) => {
      const to = hostOf(r.finalUrl || '');
      if (done || !to) return done;
      if (isPrivateHost(to) && !isPrivateHost(location.hostname)) finish(rej, new HttpError(0));
      else if (!anonymous && !sameSite(to, from))
        finish(res, viaGM(r.finalUrl, o)); // aynı dosya, bu kez çerezsiz
      else return false;
      setTimeout(() => req?.abort?.(), 0);
      return true;
    };
    const early = (r) => {
      if (!o.headOnly || done || !(r.readyState >= 2) || !r.status) return;
      if (r.status >= 400) finish(rej, new HttpError(r.status));
      else finish(res, { status: r.status, headers: parseHeaders(r.responseHeaders) });
      setTimeout(() => req?.abort?.(), 0);
    };
    // Sonsuz yayında `onload` hiç gelmez; Tampermonkey gövdeyi akış olarak verir.
    const live = (r) => {
      if (!o.stream || reading || done || typeof r.response?.getReader !== 'function') return;
      if (r.status >= 400) {
        finish(rej, new HttpError(r.status));
        req?.abort?.();
        return;
      }
      reading = true;
      pump(r.response, o).then(
        (data) => finish(res, { status: r.status || 200, headers: parseHeaders(r.responseHeaders), data }),
        (e) => finish(rej, e),
      );
    };
    if (o.signal?.aborted) return stop();
    o.signal?.addEventListener('abort', stop);
    req = GM_xmlhttpRequest({
      method: 'GET',
      url,
      headers,
      responseType: o.stream ? 'stream' : 'arraybuffer',
      timeout: o.long ? 0 : 60000,
      anonymous,
      onloadstart: (r) => {
        if (!strayed(r)) live(r);
      },
      onreadystatechange: (r) => {
        if (strayed(r)) return;
        early(r);
        live(r);
      },
      onprogress: (e) => {
        if (strayed(e)) return;
        early(e);
        if (!done && !o.stream && e.loaded > seen) {
          o.onBytes?.(e.loaded - seen);
          seen = e.loaded;
        }
      },
      onload: (r) => {
        if (strayed(r)) return;
        live(r);
        if (reading) return;
        if (r.status >= 400 || !r.status) return finish(rej, new HttpError(r.status, parseHeaders(r.responseHeaders)['retry-after']));
        const data = r.response ? new Uint8Array(r.response) : zeros(0);
        if (data.length > seen) o.onBytes?.(data.length - seen);
        finish(res, { status: r.status, headers: parseHeaders(r.responseHeaders), data });
      },
      onerror: () => reading || finish(rej, new HttpError(0)),
      ontimeout: () => finish(rej, new HttpError(0)),
      onabort: () => finish(rej, new AbortedError()),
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
  // CORS'u aşan istek, sayfanın kendisinin ulaşamayacağı yerel ağ cihazlarına yönlendirilemesin.
  if (isPrivateHost(hostOf(url)) && !isPrivateHost(location.hostname)) order = order.filter((m) => m !== 'gm');
  let err = new HttpError(0);
  for (const m of order) {
    try {
      const r = await METHODS[m](url, o);
      if (!o.prefer) route[org] = m;
      return r;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      if (e.status) err = e;
      if ([404, 410, 416, 429].includes(e.status) || e.status >= 500) break;
    }
  }
  throw err;
}
/** Bu kadar süre hiç veri gelmeyen istek takılmış sayılır (ms). */
export const STALL = { ms: 30000 };
/** Açık kalıp veri getirmeyen isteği keser; ağ hatası gibi yeniden denenebilir. */
export async function unstuck(url, o = {}, ms = STALL.ms) {
  const ac = new AbortController(),
    stop = () => ac.abort();
  let stuck = false,
    timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stuck = true;
      stop();
    }, ms);
  };
  if (o.signal?.aborted) throw new AbortedError();
  o.signal?.addEventListener('abort', stop);
  arm();
  try {
    return await request(url, {
      ...o,
      signal: ac.signal,
      onBytes: (n) => {
        arm();
        o.onBytes?.(n);
      },
    });
  } catch (e) {
    throw stuck && !o.signal?.aborted ? new HttpError(0) : e;
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', stop);
  }
}
/** Kısa süreli ağ hatasında işi birkaç kez yineler. */
export async function retrying(run, signal, waits = [700, 2500]) {
  for (const ms of waits) {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof HttpError) || !e.passing || signal?.aborted) throw e;
      await sleep(Math.max(ms, Math.min(e.wait, 10000)));
      if (signal?.aborted) throw new AbortedError();
    }
  }
  return run();
}
export const getText = async (url, o = {}) => new TextDecoder().decode((await retrying(() => unstuck(url, o), o.signal, o.waits)).data);

/** Geçici hatada yineler: "parçalı iniyor mu?" sorusu cevapsız kalırsa kopan indirme sürdürülemez. */
export const firmProbe = (url, referer, signal) =>
  retrying(() => probe(url, referer, signal, true), signal).catch((e) => {
    if (e instanceof HttpError) return probe(url, referer, signal);
    throw e;
  });
export async function probe(url, referer, signal, strict = false) {
  let best = null,
    err = null;
  for (const prefer of originOf(url) === location.origin ? ['page', 'gm'] : ['gm', 'page']) {
    try {
      const r = await request(url, { prefer, range: [0, 0], headOnly: true, referer, signal });
      const total = +(/\/(\d+)$/.exec(r.headers['content-range'] || '') || [])[1] || 0;
      const res = {
        ranged: r.status === 206 && total > 0,
        size: total || (r.status === 200 ? +r.headers['content-length'] || 0 : 0),
        type: (r.headers['content-type'] || '').split(';')[0],
      };
      if (res.ranged) return res;
      best = best && best.size ? best : res;
    } catch (e) {
      if (e instanceof AbortedError) throw e;
      if (!err?.status) err = e;
    }
  }
  if (strict && !best && err) throw err;
  return best || { ranged: false, size: 0, type: '' };
}

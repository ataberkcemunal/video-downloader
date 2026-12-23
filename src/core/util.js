import { L } from './env.js';

export class DrmError extends Error {
  constructor() { super(L('Bu video DRM korumalı; indirilemez.', 'This video is DRM-protected and can’t be downloaded.')); }
}
export class AbortedError extends Error {
  constructor() { super(L('İptal edildi', 'Canceled')); }
}
export class HttpError extends Error {
  constructor(status) { super(status ? L(`Sunucu HTTP ${status} döndürdü`, `The server returned HTTP ${status}`) : L('Ağ hatası', 'Network error')); this.status = status; }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const absUrl = (u, base) => { try { return new URL(u, base || document.baseURI).href; } catch { return null; } };
export const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);
export const originOf = (u) => { try { return new URL(u).origin; } catch { return ''; } };
export const extOf = (u) => { try { return (/\.([a-z0-9]{2,5})$/i.exec(new URL(u).pathname) || [])[1]?.toLowerCase() || ''; } catch { return ''; } };
export const siteOf = (h) => h.split('.').slice(-2).join('.');
export const fmtSize = (n) => {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return `${n.toFixed(i && n < 100 ? 1 : 0)} ${u[i]}`;
};
export const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\\/:*?"<>|\u0000-\u001f\u200b-\u200f\u202a-\u202e]+/g;
export const safeName = (s) => {
  const clean = (s || '').replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '');
  return [...clean].slice(0, 120).join('').trim() || 'video';
};

/** Sayfa işlevini saydam biçimde sarar; `toString()` ve kimlik denetimleri bozulmaz. */
export const wrap = (obj, name, apply) => { const f = obj?.[name]; if (typeof f === 'function') { try { obj[name] = new Proxy(f, { apply }); } catch { /* salt okunur */ } } };

let lastId = 0;
export const nextId = () => ++lastId;

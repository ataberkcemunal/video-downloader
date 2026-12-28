import { L } from './env.js';

export class DrmError extends Error {
  constructor() {
    super(L('Bu video DRM korumalı; indirilemez.', 'This video is DRM-protected and can’t be downloaded.'));
  }
}
export class AbortedError extends Error {
  constructor() {
    super(L('İptal edildi', 'Canceled'));
  }
}
export class HttpError extends Error {
  /** @param {number} status 0: ağ hatası  @param {string} [retryAfter] Sunucunun istediği bekleme */
  constructor(status, retryAfter = '') {
    super(status ? L(`Sunucu HTTP ${status} döndürdü`, `The server returned HTTP ${status}`) : L('Ağ hatası', 'Network error'));
    this.status = status;
    const s = Number(retryAfter) || (Date.parse(retryAfter) - Date.now()) / 1000;
    /** Sunucunun istediği bekleme (ms); en çok bir dakika */
    this.wait = s > 0 ? Math.min(60, s) * 1000 : 0;
    /** Kendiliğinden düzelebilecek hata: kopukluk, yoğunluk, istek sınırı */
    this.passing = !status || [408, 425, 429].includes(status) || status >= 500;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const absUrl = (u, base) => {
  try {
    return new URL(u, base || document.baseURI).href;
  } catch {
    return null;
  }
};
export const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);
export const originOf = (u) => {
  try {
    return new URL(u).origin;
  } catch {
    return '';
  }
};
export const extOf = (u) => {
  try {
    return (/\.([a-z0-9]{2,5})$/i.exec(new URL(u).pathname) || [])[1]?.toLowerCase() || '';
  } catch {
    return '';
  }
};
export const hostOf = (u) => {
  try {
    return new URL(u).hostname;
  } catch {
    return '';
  }
};
export const fmtSize = (n) => {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < 3) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i && n < 100 ? 1 : 0)} ${u[i]}`;
};
export const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\\/:*?"<>|\u0000-\u001f\u200b-\u200f\u202a-\u202e]+/g;
export const safeName = (s) => {
  const clean = (s || '')
    .replace(UNSAFE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  // Dosya sistemleri adı bayt olarak sınırlar (255); kalite etiketi ve uzantıya yer bırak.
  const enc = new TextEncoder();
  let out = '',
    size = 0;
  for (const ch of [...clean].slice(0, 120)) {
    size += enc.encode(ch).length;
    if (size > 200) break;
    out += ch;
  }
  out = out.replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out.split('.')[0]) ? `_${out}` : out || 'video';
};

/** Sayfa işlevini saydam biçimde sarar; `toString()` ve kimlik denetimleri bozulmaz. */
export const wrap = (obj, name, apply) => {
  const f = obj?.[name];
  if (typeof f === 'function') {
    try {
      obj[name] = new Proxy(f, { apply });
    } catch {
      /* salt okunur */
    }
  }
};

/** Metin gövdesini en çok `limit` bayta kadar okur; aşarsa akışı bırakıp null döner. */
export async function readText(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return response.text();
  const dec = new TextDecoder();
  let out = '',
    size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + dec.decode();
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      return null;
    }
    out += dec.decode(value, { stream: true });
  }
}

let lastId = 0;
export const nextId = () => ++lastId;

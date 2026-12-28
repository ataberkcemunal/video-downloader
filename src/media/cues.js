import { tag4 } from '../core/bytes.js';
import { parseXml } from '../core/xml.js';
import { Mp4Demuxer, boxes } from './mp4-demuxer.js';

// Altyazı biçimlerini (WebVTT, SRT, TTML, MP4 içinde wvtt/stpp) ortak satırlara çevirir: { start, end, text }, saniye.

const TIME = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;
const seconds = (s) => {
  const m = TIME.exec(s);
  return m ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0') / 1000 : NaN;
};
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f' };
const decode = (s) =>
  s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, d, x, n) => {
    const code = d ? +d : x ? parseInt(x, 16) : 0;
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : (ENTITIES[n] ?? all);
  });
/** SRT'nin tanıdığı kalın, eğik ve altı çizili dışındaki etiketleri (konuşmacı, sınıf, zaman) atar. */
const plain = (s) =>
  decode(s.replace(/<(\/?)([biu])(?:\.[^>]*)?>/gi, '<$1$2>').replace(/<(?!\/?[biu]>)\/?[a-z\d][^>]*>|<\/>/gi, '')).trim();

/** WebVTT ya da SRT. `map`: HLS parçasının saatini yayın saatine bağlayan başlık. */
export function parseText(text) {
  const cues = [];
  let map = null;
  for (const block of text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)) {
    const lines = block.split('\n'),
      head = /^X-TIMESTAMP-MAP=(.*)$/m.exec(block);
    if (head && !map) {
      const ts = /MPEGTS:(\d+)/.exec(head[1]),
        local = /LOCAL:([\d:.]+)/.exec(head[1]);
      if (ts) map = { mpegts: +ts[1], local: (local && seconds(local[1])) || 0 };
    }
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const [a, b] = lines[at].split('-->'),
      start = seconds(a),
      end = seconds(b),
      body = plain(lines.slice(at + 1).join('\n'));
    if (end > start && body) cues.push({ start, end, text: body });
  }
  return { cues, map };
}

/** TTML / IMSC1 / DFXP */
export function parseTTML(text) {
  const root = parseXml(text.replace(/^\uFEFF/, '')).documentElement,
    cues = [];
  if (root?.localName !== 'tt') return cues;
  const attr = (el, n) => [...el.attributes].find((a) => a.localName === n)?.value;
  const [num, den] = (attr(root, 'frameRateMultiplier') || '1 1').split(/[\s:]+/).map(Number);
  const fps = (+attr(root, 'frameRate') || 30) * (num / den || 1),
    ticks = +attr(root, 'tickRate') || (attr(root, 'frameRate') ? fps * (+attr(root, 'subFrameRate') || 1) : 1);
  const time = (s) => {
    let m = /^(\d+):(\d+):(\d+(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?$/.exec(s || '');
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3] + (+m[4] || 0) / fps;
    m = /^(\d+(?:\.\d+)?)(h|ms|m|s|f|t)$/.exec(s || '');
    return m ? +m[1] * { h: 3600, m: 60, s: 1, ms: 0.001, f: 1 / fps, t: 1 / ticks }[m[2]] : null;
  };
  /** Öğenin zaman aralığı; süreler üst öğenin başlangıcına görelidir. */
  const span = (el, up) => {
    const begin = time(attr(el, 'begin')),
      end = time(attr(el, 'end')),
      dur = time(attr(el, 'dur'));
    const start = up.start + (begin ?? 0);
    return {
      start,
      end: Math.min(up.end, end !== null ? up.start + end : dur !== null ? start + dur : Infinity),
      own: begin !== null || end !== null || dur !== null,
    };
  };
  const keep = (el) => el.getAttribute('xml:space') || (el.parentElement ? keep(el.parentElement) : '');
  const read = (n, raw) => {
    if (n.nodeType === 3 || n.nodeType === 4) return raw ? n.nodeValue : n.nodeValue.replace(/\s+/g, ' ');
    if (n.localName === 'br') return '\n';
    return n.nodeType === 1 && n.localName !== 'metadata' ? [...n.childNodes].map((c) => read(c, raw)).join('') : '';
  };
  const add = (el, t) => {
    const body = read(el, keep(el) === 'preserve')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .trim();
    if (body && t.end > t.start && t.end < Infinity) cues.push({ start: t.start, end: t.end, text: body });
  };
  const walk = (el, up) => {
    const t = span(el, up);
    if (el.localName === 'p' || el.localName === 'span') {
      const kids = [...el.children].filter((c) => c.localName === 'span');
      // Zamanı iç öğelerde yazan dosyalarda her iç öğe ayrı satırdır.
      if (kids.some((c) => span(c, t).own)) kids.forEach((c) => walk(c, t));
      else add(el, t);
    } else for (const c of el.children) if (/^(body|div|p)$/.test(c.localName)) walk(c, t);
  };
  walk(root, { start: 0, end: Infinity });
  return cues;
}

const isTTML = (s) => /<(?:\w+:)?tt[\s>]/.test(s.slice(0, 3000));
export const isSubtitle = (s) =>
  /^\uFEFF?\s*(WEBVTT|\d+[ \t]*\r?\n\s*\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}\s*-->)/.test(s.slice(0, 300)) || isTTML(s);
/** Oynatıcının küçük resim listesi de WebVTT'dir; altyazı değildir. */
export const isThumbs = (cues) => cues.length > 0 && cues.slice(0, 5).every((c) => /^\S+\.(jpe?g|png|webp|avif|gif)\S*$/i.test(c.text));

/** Eski dosyalar UTF-8 olmayabilir; geçersizse dilin yaygın Windows kodlaması denenir. */
export function decodeText(u8, lang = '') {
  if ((u8[0] === 0xff && u8[1] === 0xfe) || (u8[0] === 0xfe && u8[1] === 0xff))
    return new TextDecoder(u8[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(u8);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(u8);
  } catch {
    const l = lang.slice(0, 2).toLowerCase();
    const page =
      { tr: 1254, az: 1254, ru: 1251, uk: 1251, bg: 1251, el: 1253, he: 1255, ar: 1256, fa: 1256, pl: 1250, cs: 1250, hu: 1250 }[l] || 1252;
    return new TextDecoder(`windows-${page}`).decode(u8);
  }
}

/** Parçaları sırayla okuyup satır üretir; MP4 başlığını parçalar arasında hatırlar. */
export class CueReader {
  constructor(lang) {
    this.lang = lang;
    this.dem = null;
  }
  /** @returns {{ cues: { start: number, end: number, text: string }[], map: { mpegts: number, local: number } | null }} */
  read(data, init) {
    if (init || /^(ftyp|styp|moof|moov|sidx|emsg|free|prft)$/.test(tag4(data, 4))) return { cues: this.mp4(data, init), map: null };
    const text = decodeText(data, this.lang);
    return isTTML(text) ? { cues: parseTTML(text), map: null } : parseText(text);
  }
  mp4(data, init) {
    if (!this.dem || init !== this.init) {
      this.dem = new Mp4Demuxer({ text: 'text', subt: 'text', sbtl: 'text' });
      this.init = init;
      if (init) this.dem.push(init);
    }
    const cues = [],
      utf8 = new TextDecoder();
    for (const { data: d, runs } of this.dem.push(data))
      for (const { info, samples } of runs)
        for (const s of samples) {
          const b = d.subarray(s.o, s.o + s.s);
          if (tag4(info.entries[s.e] || info.entries[0], 4) === 'stpp') {
            cues.push(...parseTTML(utf8.decode(b))); // satır zamanları örneğe değil, ize görelidir
            continue;
          }
          const start = (s.t + s.c) / info.timescale;
          for (const x of boxes(b))
            if (x.type === 'vttc')
              for (const y of boxes(b, x.from, x.to))
                if (y.type === 'payl') {
                  const text = plain(utf8.decode(b.subarray(y.from, y.to)));
                  if (text) cues.push({ start, end: start + s.d / info.timescale, text });
                }
        }
    return cues;
  }
}

/** Parça sınırında bölünen ya da iki parçada da yinelenen satırları birleştirir. */
export function joinCues(cues) {
  const out = [],
    last = new Map();
  for (const c of [...cues].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const p = last.get(c.text);
    if (p && c.start <= p.end + 0.002) {
      p.end = Math.max(p.end, c.end);
      continue;
    }
    const x = { ...c };
    last.set(c.text, x);
    out.push(x);
  }
  return out;
}
export function toSrt(cues) {
  const t = (s) => {
    const ms = Math.round(s * 1000),
      p = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
    return `${p(ms / 3600000)}:${p((ms / 60000) % 60)}:${p((ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  return cues
    .filter((c) => c.end > 0)
    .map((c, i) => `${i + 1}\n${t(Math.max(0, c.start))} --> ${t(c.end)}\n${c.text.replace(/\n\s*\n+/g, '\n')}\n`)
    .join('\n');
}
/** 90 kHz'lik yayın saati 33 bitte başa döner; farkı en yakın tura indirger. */
export const wrapTicks = (n) => {
  const turn = 2 ** 33;
  return n - Math.round(n / turn) * turn;
};

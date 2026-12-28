import { L } from '../core/env.js';
import { absUrl } from '../core/util.js';
import { parseXml } from '../core/xml.js';

/** Bozuk süre bilgisi milyonlarca (ya da sonsuz) parça üretip sekmeyi kilitlemesin. */
function checkCount(n) {
  if (!(n <= 2e5)) throw new Error(L('MPD okunamadı', 'Couldn’t read the MPD'));
}
export function parseMPD(text, base) {
  const doc = parseXml(text),
    root = doc.documentElement;
  if (!root || root.localName !== 'MPD') throw new Error(L('MPD okunamadı', 'Couldn’t read the MPD'));
  const kids = (el, n) => [...el.children].filter((c) => c.localName === n);
  const iso = (s) => {
    const m = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(s || '');
    if (!m) return null;
    const [y, mo, d, hr, min, sec] = m.slice(1).map((x) => +x || 0);
    return (y * 365 + mo * 30 + d) * 86400 + hr * 3600 + min * 60 + sec;
  };
  /** "60" ya da "60000/1001" */
  const rate = (s) => {
    const [a, b = 1] = s.split('/').map(Number);
    return a / b || 0;
  };
  const baseOf = (el, b) => {
    const k = kids(el, 'BaseURL')[0];
    return k ? absUrl(k.textContent.trim(), b) : b;
  };
  const total = iso(root.getAttribute('mediaPresentationDuration'));
  const live = root.getAttribute('type') === 'dynamic';
  const rootBase = baseOf(root, base);
  let clock = 0,
    drm = false;
  const pels = kids(root, 'Period');
  const periods = pels
    .map((P, pi) => {
      const start = iso(P.getAttribute('start')) ?? clock;
      const nextStart = pels[pi + 1] && iso(pels[pi + 1].getAttribute('start'));
      const dur = iso(P.getAttribute('duration')) ?? (nextStart != null ? nextStart - start : total != null ? total - start : 0);
      clock = start + dur;
      const pBase = baseOf(P, rootBase),
        reps = [];
      for (const A of kids(P, 'AdaptationSet')) {
        const aBase = baseOf(A, pBase);
        if (kids(A, 'ContentProtection').length) drm = true;
        for (const R of kids(A, 'Representation')) {
          if (kids(R, 'ContentProtection').length) drm = true;
          const at = (n) => R.getAttribute(n) || A.getAttribute(n) || '';
          const mime = at('mimeType') || `${A.getAttribute('contentType') || ''}/`;
          const isText = /^(wvtt|stpp)/.test(at('codecs')) || A.getAttribute('contentType') === 'text' || /^text\/|ttml\+xml/.test(mime);
          const kind = isText ? 'text' : mime.split('/')[0];
          if (kind !== 'video' && kind !== 'audio' && kind !== 'text') continue;
          const rBase = baseOf(R, aBase);
          const chain = [R, A, P];
          const find = (n) => chain.map((e) => kids(e, n)[0]).filter(Boolean);
          const get = (els, n) => {
            for (const e of els) if (e.hasAttribute(n)) return e.getAttribute(n);
            return null;
          };
          const rep = {
            id: at('id'),
            kind,
            mime,
            bw: +at('bandwidth') || 0,
            w: +at('width') || 0,
            h: +at('height') || 0,
            fps: rate(at('frameRate')),
            codecs: at('codecs'),
            lang: at('lang'),
            name: kids(A, 'Label')[0]?.textContent.trim() || '',
            forced: kids(A, 'Role').some((r) => /^forced/.test(r.getAttribute('value') || '')),
            segs: [],
          };
          const tmpl = find('SegmentTemplate'),
            list = find('SegmentList'),
            sb = find('SegmentBase');
          const conf = tmpl.length ? tmpl : list.length ? list : sb;
          const ts = +get(conf, 'timescale') || 1,
            pto = +get(conf, 'presentationTimeOffset') || 0;
          const off = start - pto / ts;
          const timeline = () => {
            const T = conf.map((e) => kids(e, 'SegmentTimeline')[0]).find(Boolean);
            const res = [];
            if (T) {
              const S = kids(T, 'S');
              let t = 0;
              S.forEach((s, i) => {
                if (s.hasAttribute('t')) t = +s.getAttribute('t');
                const d = +s.getAttribute('d');
                let r = +s.getAttribute('r') || 0;
                if (r < 0) {
                  const end = S[i + 1] ? +S[i + 1].getAttribute('t') : pto + dur * ts;
                  r = Math.ceil((end - t) / d) - 1;
                }
                checkCount(res.length + r);
                for (let k = 0; k <= r; k++) {
                  res.push({ t, d });
                  t += d;
                }
              });
            } else {
              const d = +get(conf, 'duration');
              if (d) {
                const s0 = +(get(conf, 'startNumber') ?? 1),
                  e0 = get(conf, 'endNumber');
                const n = e0 ? +e0 - s0 + 1 : Math.ceil((dur * ts) / d - 1e-6);
                checkCount(n);
                for (let k = 0; k < n; k++) res.push({ t: pto + k * d, d });
              }
            }
            return res;
          };
          if (tmpl.length) {
            const fill = (s, n, t) =>
              s.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (_, k, w) => {
                if (!k) return '$';
                const v = { Number: n, Time: t, Bandwidth: rep.bw, RepresentationID: rep.id }[k];
                return w ? String(v).padStart(+w, '0') : v;
              });
            const init = get(tmpl, 'initialization'),
              media = get(tmpl, 'media'),
              s0 = +(get(tmpl, 'startNumber') ?? 1);
            const map = init ? { url: absUrl(fill(init, 0, 0), rBase), range: null } : null;
            if (media)
              timeline().forEach((x, i) =>
                rep.segs.push({
                  url: absUrl(fill(media, s0 + i, x.t), rBase),
                  range: null,
                  dur: x.d / ts,
                  time: start + (x.t - pto) / ts,
                  off,
                  map,
                }),
              );
          } else if (list.length) {
            const I = list.map((e) => kids(e, 'Initialization')[0]).find(Boolean);
            const rng = (s) => (s ? s.split('-').map(Number) : null);
            const map = I ? { url: absUrl(I.getAttribute('sourceURL') || '', rBase), range: rng(I.getAttribute('range')) } : null;
            const tl = timeline();
            kids(list[0], 'SegmentURL').forEach((u, i) => {
              const x = tl[i] || { t: i * (+get(conf, 'duration') || 1), d: +get(conf, 'duration') || 1 };
              rep.segs.push({
                url: absUrl(u.getAttribute('media') || '', rBase),
                range: rng(u.getAttribute('mediaRange')),
                dur: x.d / ts,
                time: start + (x.t - pto) / ts,
                off,
                map,
              });
            });
          } else rep.segs.push({ url: rBase, whole: true, dur, time: start, off, map: null });
          if (rep.segs.length || live) reps.push(rep); // canlıda yalnızca kalite bilgisi kullanılır
        }
      }
      return reps;
    })
    .filter((r) => r.some((x) => x.kind !== 'text'));
  if (!periods.length) throw new Error(L('MPD içinde oynatılabilir akış yok', 'The MPD has no playable stream'));
  // Sonraki dönemlerde, seçilen kaliteye en yakın akışı bul ve uç uca ekle.
  const join = (rep) => ({
    ...rep,
    segs: periods.flatMap((p, i) => {
      if (!i) return rep.segs;
      // Başka dilin altyazısı, eksik altyazının yerini tutmaz.
      const c = p.filter((r) => r.kind === rep.kind && (r.kind !== 'text' || (r.lang === rep.lang && r.forced === rep.forced)));
      const score = (r) => (r.lang === rep.lang ? 0 : 1e12) + Math.abs(r.h - rep.h) * 1e8 + Math.abs(r.bw - rep.bw);
      return c.length ? c.sort((a, b) => score(a) - score(b))[0].segs : [];
    }),
  });
  const pick = (k) =>
    periods[0]
      .filter((r) => r.kind === k)
      .sort((a, b) => b.h - a.h || b.fps - a.fps || b.bw - a.bw)
      .map(join);
  // Aynı altyazı birden çok biçimde sunulabilir; dil ve ada göre ilki alınır.
  const subs = new Map();
  for (const r of pick('text')) {
    const k = [r.lang, r.name, r.forced].join('|');
    if (r.segs.length && !subs.has(k)) subs.set(k, { key: `${base}#${k}`, lang: r.lang, name: r.name, forced: r.forced, segs: r.segs });
  }
  return { videos: pick('video'), audios: pick('audio'), subs: [...subs.values()], live, drm, duration: total ?? clock };
}

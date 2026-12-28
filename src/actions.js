import { downloadCapture, mseList, recordElement, walkCapture } from './capture.js';
import { L, W } from './core/env.js';
import { encrypted } from './core/media-elements.js';
import { BlobSink, FileSink, extOfMime, saveBlob } from './core/sinks.js';
import { Task } from './core/tasks.js';
import { AbortedError, DrmError, extOf, safeName, sleep } from './core/util.js';
import { view } from './core/view.js';
import { downloadDirect, downloadLive, downloadStreams } from './download.js';
import {
  VIDEO_EXT,
  buildSources,
  isLive,
  itemOf,
  items,
  matchUrls,
  pageVideos,
  renewSources,
  resolveItem,
  srcItem,
  streamItem,
  videoOf,
} from './items.js';
import { recordItems, scanDom, scanScripts } from './scan.js';
import { settings } from './settings.js';
import { downloadSub, identify, readSub, saveSrt, pickSubs, subLabel, subsFor, unread } from './subtitles.js';

const AUDIO_EXT = /^(mp3|m4a|ogg|opus|wav|flac|aac)$/;
const titleFor = (it) => safeName(it.page === location.href ? document.title : it.title);
const noPicker = () =>
  view.toast(
    L(
      'Bu çerçevede kayıt yeri seçilemiyor; İndirilenler klasörüne kaydedilecek.',
      'You can’t choose a location in this frame. The file will go to your Downloads folder.',
    ),
  );
/**
 * Her indirme bu kapıdan geçer: hedefi seçer, görevi açar, hatayı kullanıcıya gösterir.
 * @param {string} name
 * @param {any} toDisk false: İndirilenler, true: yeri sor, klasör tutamacı: o klasör
 * @param {(t: Task, s: any) => Promise<any>} run
 * @param {any} el
 * @param {boolean} side Videoya eşlik eden dosya
 */
async function launch(name, toDisk, run, el, side = false) {
  /** @type {BlobSink | FileSink} */
  let sink = new BlobSink();
  if (toDisk) {
    try {
      sink = toDisk === true ? await FileSink.pick(name) : await FileSink.into(toDisk, name);
    } catch (e) {
      if (e.name === 'AbortError') return;
      noPicker();
    }
  }
  const task = new Task(name);
  task.el = el ? new WeakRef(el) : null;
  task.side = side;
  task.retry = () => launch(name, toDisk, run, el, side);
  view.changed();
  try {
    await run(task, sink);
    task.status = 'done';
    // Biten görevin satırı kapanır; dosyanın eksik ya da ayrı olduğu bilgisi onunla kaybolmasın.
    if (task.warn) view.toast(task.warn);
    else if (!task.cut) view.say(L(`İndirildi: ${name}`, `Downloaded: ${name}`));
    if (task.cut)
      view.toast(L('Yayın kesildi; kayıt bitirildi ve dosya kaydedildi.', 'The stream stopped. The recording was finished and saved.'));
  } catch (e) {
    await sink.abort();
    task.status = e instanceof AbortedError ? 'cancel' : 'err';
    if (task.status === 'err') {
      task.note = e.message;
      console.warn('[Video Yakalayıcı]', e);
    }
  }
  task.ac.abort(); // geride kalan istekler boşuna sürmesin
  task.keys = null;
  task.renew = null;
  if (task.status !== 'err') task.retry = null; // işlev video öğesini bellekte tutar
  task.endedAt = Date.now();
  view.changed();
  return task;
}
/**
 * Altyazıları videoyla birlikte indirip MP4'ün içine koyar. Video MP4'e çevrilemezse altyazı
 * ayrı `.srt` olarak kaydedilir; altyazının hatası videoyu durdurmaz.
 * @param {{ list: any[], all: any[], it: any, opt?: number }} subs
 */
async function withEmbedded(task, subs, run) {
  const { list, all, it, opt } = subs,
    texts = [],
    failed = [];
  let used = false;
  const quiet = [];
  const each = (f) => () => quiet.forEach(f);
  task.signal.addEventListener(
    'abort',
    each((t) => t.cancel()),
  );
  const reading = Promise.all(
    list.map(async (sub, i) => {
      const t = new Task(subLabel(sub), false);
      t.side = true;
      quiet.push(t);
      try {
        texts[i] = { cues: await readSub(t, sub, it?.referer || location.href, it), lang: sub.lang, name: subLabel(sub), sub };
      } catch (e) {
        failed.push(`${subLabel(sub)} (${e.message})`);
      }
    }),
  );
  task.stopP.then(each((t) => t.finishEarly()));
  await run(async (w) => {
    await reading;
    let n = 0;
    for (const x of texts) if (x) n += +(await w.addText(x, n));
    used = true;
  });
  if (!used) {
    await reading;
    for (const x of texts) if (x) await saveSrt(x.cues, new BlobSink(), subName(x.sub, it, all, opt));
  }
  const names = failed.join(', ');
  task.warn = [
    task.warn,
    !used &&
      texts.some(Boolean) &&
      L(
        'Altyazı bu videoya gömülemedi; ayrı dosya olarak kaydedildi.',
        'The subtitles couldn’t be put inside this video, so they were saved as separate files.',
      ),
    names && L(`Altyazı indirilemedi: ${names}`, `Couldn’t download the subtitle: ${names}`),
  ]
    .filter(Boolean)
    .join(' ');
}
export async function download(it, toDisk, el = videoOf(it), subs = null) {
  if (it.type === 'mse')
    return launch(
      `${safeName(document.title)}.${it.mimes.some((m) => /^video/.test(m)) ? 'mp4' : 'm4a'}`,
      toDisk,
      (t, s) => downloadCapture(t, it, s, t.title),
      el,
    );
  if (it.type === 'blob') {
    saveBlob(it.blob, `${safeName(document.title)}.${extOfMime(it.blob.type) || 'mp4'}`);
    return undefined;
  }
  if (it.type === 'record') {
    if (!W.MediaRecorder) return view.toast(L('Bu tarayıcı video kaydını desteklemiyor.', 'This browser can’t record video.'));
    const mime =
      ['video/mp4;codecs="avc1.42E01E,mp4a.40.2"', 'video/webm;codecs="vp9,opus"', 'video/webm', 'video/mp4'].find((m) =>
        MediaRecorder.isTypeSupported(m),
      ) || '';
    return launch(
      `${safeName(document.title)}.${mime.includes('mp4') ? 'mp4' : 'webm'}`,
      toDisk,
      (t, s) => recordElement(t, it.el, s, t.title, mime),
      it.el,
    );
  }
  if (it.type === 'direct') {
    let e = extOf(it.url);
    // Süresi ve boyutu belli olmayan adres canlı yayındır; bitişine kullanıcı karar verir.
    if (!isFinite(el?.duration ?? NaN)) {
      await resolveItem(it);
      if (isLive(it))
        return launch(
          `${titleFor(it)}.${/^audio/.test(it.ctype) ? 'm4a' : 'mp4'}`,
          toDisk,
          (t, s) => downloadLive(t, it.url, s, t.title, it.referer, it.ctype),
          el,
        );
    }
    if (!VIDEO_EXT.test(e) && !AUDIO_EXT.test(e)) {
      await resolveItem(it);
      e = extOfMime(it.ctype) || 'mp4';
    }
    return launch(`${titleFor(it)}.${e}`, toDisk, (t, s) => downloadDirect(t, it.url, s, t.title, it.referer), el);
  }
  if (it.state !== 'ok') {
    await resolveItem(it);
    if (it.state !== 'ok') return view.toast(it.error);
  }
  if (it.drm) return view.toast(new DrmError().message);
  if (it.type === 'dash' && it.live)
    return view.toast(
      L(
        'Canlı DASH yayını için videonun menüsünde Diğer → “Yakalanan kısmı indir” seçeneğini kullan.',
        'For live DASH, use More → “Download captured part” in the video’s menu.',
      ),
    );
  const o = it.opts[it.opt];
  const listed = items.get(it.key);
  if (listed && !o.audioOnly) listed.lastOpt = it.opt; // altyazı, inen videonun adını alır
  const name = `${titleFor(it)}${o.h ? ` [${o.h}p]` : ''}.${o.audioOnly ? 'm4a' : 'mp4'}`;
  const run = async (t, s, embed) => {
    const sources = await buildSources(it),
      old = sources.map(({ key, segs }) => ({ key, segs }));
    if (!sources.some((x) => x.live))
      t.renew = async () => {
        for await (const fresh of renewSources(it)) {
          const m = matchUrls(old, fresh);
          if (m && [...m].some(([from, to]) => to !== (t.moved.get(from) || from))) return m;
        }
        return null;
      };
    return downloadStreams(t, sources, s, t.title, it.referer, embed);
  };
  return launch(name, toDisk, (t, s) => (subs ? withEmbedded(t, subs, (embed) => run(t, s, embed)) : run(t, s)), el);
}
/** Altyazı videoyla aynı adı alır: "Film [1080p].tr.srt". Oynatıcılar adı eşleşen dosyayı kendiliğinden açar. */
function subName(sub, it, all, opt) {
  const h = it?.opts?.[opt]?.h,
    lang = sub.lang || (all.length > 1 ? safeName(subLabel(sub)) : '');
  const twin = sub.lang && all.some((s) => s !== sub && s.lang === sub.lang);
  const tail = [lang, twin && sub.name ? safeName(sub.name) : '', sub.forced ? 'forced' : ''].filter(Boolean).join('.');
  return `${it ? titleFor(it) : safeName(document.title)}${h ? ` [${h}p]` : ''}${tail ? `.${tail}` : ''}.srt`;
}
/** Birden çok dosya tek klasöre yazılır. Vazgeçilirse null, klasör seçilemiyorsa false. */
async function pickFolder() {
  try {
    return await W.showDirectoryPicker({ id: 'video', mode: 'readwrite', startIn: 'videos' });
  } catch (e) {
    if (e.name === 'AbortError') return null;
    noPicker();
    return false;
  }
}
/** Altyazıları tek başına indirir; ad, inen son kaliteye göre verilir. */
export async function downloadSubs(list, it, el, all = list, dest = undefined, opt = it?.lastOpt ?? it?.opt, side = false) {
  if (dest === undefined) dest = settings.askWhere && list.length > 1 ? await pickFolder() : settings.askWhere;
  if (dest === null) return undefined;
  const failed = [];
  let last;
  for (const sub of list) {
    const run = (t, s) => downloadSub(t, sub, s, t.title, it?.referer || location.href, it);
    last = await launch(subName(sub, it, all, opt), dest, run, side ? null : el, side || list.length > 1);
    if (last?.status === 'err') failed.push(`${subLabel(sub)} (${last.note})`);
    if (last?.status === 'cancel') break;
  }
  const names = failed.join(', ');
  if (names && (side || list.length > 1)) view.toast(L(`Altyazı indirilemedi: ${names}`, `Couldn’t download the subtitle: ${names}`));
  return failed.length ? undefined : last;
}
/** MP4'ü biz oluşturuyorsak altyazı içine konabilir; siteden hazır inen dosyaya dokunulmaz. */
export const canEmbed = (it) => !it || !!it.opts;
/** Videoyu, menüde seçili altyazıyla birlikte indirir. Altyazının hatası videoyu durdurmaz. */
export async function withSubs(it, v, run, opt = it?.opt) {
  const all = () => subsFor(it, v, pageVideos().length < 2).sure;
  if (!settings.subLang && !pickSubs(all(), v).length) return run(settings.askWhere);
  if (all().some(unread)) await Promise.race([identify(all(), it?.referer), sleep(2500)]);
  const list = all(),
    want = pickSubs(list, v);
  if (!want.length) return run(settings.askWhere);
  if (settings.subsInside && canEmbed(it)) return run(settings.askWhere, { list: want, all: list, it, opt });
  const dest = settings.askWhere && it?.type !== 'blob' && (await pickFolder());
  if (dest === null) return undefined;
  const main = run(dest);
  downloadSubs(want, it, v, list, dest, opt, true).catch((e) => console.warn('[Video Yakalayıcı]', e));
  return main;
}
/** Süresi belirsiz oynatıcı akışını, yakalanmış kısımla birlikte kullanıcı bitirene dek kaydeder. */
export function recordCapture(cap, el = cap.video()) {
  const audio = !cap.mimes.some((m) => /^video/.test(m));
  return launch(
    `${safeName(document.title)}.${audio ? 'm4a' : 'mp4'}`,
    settings.askWhere,
    (t, s) => downloadCapture(t, cap, s, t.title, true),
    el,
  );
}
export function grabAll(cap, el = cap.video(), toDisk = settings.askWhere, subs = null) {
  const audio = !cap.mimes.some((m) => /^video/.test(m));
  return launch(
    `${safeName(document.title)}.${audio ? 'm4a' : 'mp4'}`,
    toDisk,
    async (t, s) => {
      const run = async (embed) => {
        await walkCapture(t, cap);
        await downloadCapture(t, cap, s, t.title, false, embed);
      };
      await (subs ? withEmbedded(t, subs, run) : run());
    },
    el,
  );
}

/** DRM korumalı olduğu anlaşılan video; üstünde düğme gösterilmez. */
export const isDrm = (v) => encrypted.has(v) || mseList.some((c) => c.drm && c.video() === v) || !!itemOf(v)?.drm;

/** Videonun üstündeki düğme: panel açmadan, o videoyu en yüksek kalitede, menüde seçili ses ve altyazıyla indirir. */
export async function quickDownload(v) {
  scanDom();
  let it = srcItem(v);
  if (!it) {
    await Promise.race([
      sleep(8000),
      Promise.all(
        [...items.values()]
          .filter((i) => !i.maybe && (i.state === 'new' || i.state === 'loading'))
          .slice(0, 20)
          .map(resolveItem),
      ),
    ]);
    it = streamItem(v);
  }
  const cap = mseList.find((c) => c.bytes && c.video() === v);
  if (it?.drm || isDrm(v)) return view.toast(new DrmError().message);
  if (settings.subLang) {
    scanScripts();
    if (it?.opts === undefined && /^(hls|dash)$/.test(it?.type)) await resolveItem(it);
  }
  if (it) return withSubs(it, v, (dest, subs) => download(it, dest, v, subs));
  if (cap) return isFinite(v.duration) ? withSubs(null, v, (dest, subs) => grabAll(cap, v, dest, subs)) : recordCapture(cap, v);
  const rec = recordItems.get(v);
  if (rec) {
    view.toast(
      L(
        'Bu video gerçek zamanlı kaydediliyor. Bitirmek için düğmeye yeniden bas.',
        'Recording this video in real time. Click the button again to finish.',
      ),
    );
    return download(rec, settings.askWhere, v);
  }
  return view.toast(L('Video henüz yüklenmedi. Oynatıp yeniden dene.', 'The video hasn’t loaded yet. Play it and try again.'));
}

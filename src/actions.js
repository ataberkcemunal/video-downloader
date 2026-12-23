import { downloadCapture, mseList, recordElement, walkCapture } from './capture.js';
import { L } from './core/env.js';
import { BlobSink, FileSink, saveBlob } from './core/sinks.js';
import { Task } from './core/tasks.js';
import { AbortedError, DrmError, extOf, safeName, sleep } from './core/util.js';
import { view } from './core/view.js';
import { downloadDirect, downloadStreams } from './download.js';
import { VIDEO_EXT, buildSources, items, resolveItem, srcItem, streamItem, videoOf } from './items.js';
import { recordItems, scanDom } from './scan.js';
import { settings } from './settings.js';

const titleFor = (it) => safeName(it.page === location.href ? document.title : it.title);
/** Her indirme bu kapıdan geçer: hedefi seçer, görevi açar, hatayı kullanıcıya gösterir. */
async function launch(name, toDisk, run, el) {
  let sink = new BlobSink();
  if (toDisk) {
    try { sink = await FileSink.pick(name); } catch (e) {
      if (e.name === 'AbortError') return;
      view.toast(L('Bu çerçevede kayıt yeri seçilemiyor; İndirilenler klasörüne kaydedilecek.', 'You can’t choose a location in this frame. The file will go to your Downloads folder.'));
    }
  }
  const task = new Task(name);
  task.el = el ? new WeakRef(el) : null;
  view.changed();
  try {
    await run(task, sink);
    task.status = 'done';
  } catch (e) {
    await sink.abort();
    task.status = e instanceof AbortedError ? 'cancel' : 'err';
    if (task.status === 'err') { task.note = e.message; console.warn('[Video Yakalayıcı]', e); }
  }
  task.endedAt = Date.now();
  view.changed();
  return task;
}
export async function download(it, toDisk, el = videoOf(it)) {
  if (it.type === 'mse') return launch(`${safeName(document.title)}.${it.mimes.some((m) => /^video/.test(m)) ? 'mp4' : 'm4a'}`, toDisk, (t, s) => downloadCapture(t, it, s, t.title), el);
  if (it.type === 'blob') { saveBlob(it.blob, `${safeName(document.title)}.${(it.blob.type.split('/')[1] || 'mp4').split(';')[0]}`); return undefined; }
  if (it.type === 'record') {
    const mime = ['video/mp4;codecs="avc1.42E01E,mp4a.40.2"', 'video/webm;codecs="vp9,opus"', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    return launch(`${safeName(document.title)}.${mime.includes('mp4') ? 'mp4' : 'webm'}`, toDisk, (t, s) => recordElement(t, it.el, s, t.title, mime), it.el);
  }
  if (it.type === 'direct') {
    const e = extOf(it.url);
    return launch(`${titleFor(it)}.${VIDEO_EXT.test(e) || /^(mp3|m4a|ogg|opus|wav|flac|aac)$/.test(e) ? e : 'mp4'}`, toDisk, (t, s) => downloadDirect(t, it.url, s, t.title, it.referer), el);
  }
  if (it.state !== 'ok') { await resolveItem(it); if (it.state !== 'ok') return view.toast(it.error); }
  if (it.drm) return view.toast(new DrmError().message);
  if (it.type === 'dash' && it.live) return view.toast(L('Canlı DASH yayını için videonun menüsünde Diğer → “Yakalanan kısmı indir” seçeneğini kullan.', 'For live DASH, use More → “Download captured part” in the video’s menu.'));
  const o = it.opts[it.opt];
  const name = `${titleFor(it)}${o.h ? ` [${o.h}p]` : ''}.${o.audioOnly ? 'm4a' : 'mp4'}`;
  return launch(name, toDisk, async (t, s) => downloadStreams(t, await buildSources(it), s, t.title, it.referer), el);
}
export function grabAll(cap, el = cap.video()) {
  const audio = !cap.mimes.some((m) => /^video/.test(m));
  return launch(`${safeName(document.title)}.${audio ? 'm4a' : 'mp4'}`, settings.askWhere, async (t, s) => { await walkCapture(t, cap); await downloadCapture(t, cap, s, t.title); }, el);
}

/** Videonun üstündeki düğme: panel açmadan, o videoyu en yüksek kalitede indirir. */
export async function quickDownload(v) {
  scanDom();
  let it = srcItem(v);
  if (!it) {
    await Promise.race([sleep(8000), Promise.all([...items.values()].filter((i) => !i.maybe && (i.state === 'new' || i.state === 'loading')).slice(0, 20).map(resolveItem))]);
    it = streamItem(v);
  }
  const cap = mseList.find((c) => c.bytes && c.video() === v);
  if (cap?.drm || it?.drm) return view.toast(new DrmError().message);
  if (it) return download(it, settings.askWhere, v);
  if (cap) return isFinite(v.duration) ? grabAll(cap, v) : download(cap, settings.askWhere, v);
  const rec = recordItems.get(v);
  if (rec) { view.toast(L('Bu video gerçek zamanlı kaydediliyor. Bitirmek için düğmeye yeniden bas.', 'Recording this video in real time. Click the button again to finish.')); return download(rec, settings.askWhere, v); }
  return view.toast(L('Video henüz yüklenmedi. Oynatıp yeniden dene.', 'The video hasn’t loaded yet. Play it and try again.'));
}

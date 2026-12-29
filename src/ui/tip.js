import { isDrm } from '../actions.js';
import { mseList } from '../capture.js';
import { L } from '../core/env.js';
import { fmtSize } from '../core/util.js';
import { itemOf, items, pageVideos } from '../items.js';
import { recordItems } from '../scan.js';
import { pickSubs, subLabel, subsFor } from '../subtitles.js';
import { resOf } from './dom.js';

/** Videonun tamamının, yakalanan kısımdan kestirilen boyutu */
export const wholeSize = (cap, v) => (cap.seconds() >= 1 ? `~${fmtSize((cap.bytes / cap.seconds()) * v.duration)}` : '');

const subText = (list) => {
  if (list.length < 2) {
    const name = list[0] ? subLabel(list[0]) : '';
    return !name || /altyaz|subtitle|caption/i.test(name) ? name : L(`${name} altyazı`, `${name} subtitles`);
  }
  return L(`${list.length} altyazı`, `${list.length} subtitles`);
};
const fileText = (it, v) => {
  if (!it.opts) return [resOf(v), fmtSize(it.size)];
  const o = it.opts[it.opt],
    single = it.opts.filter((x) => !x.audioOnly).length === 1;
  // Manifest çözünürlük vermiyorsa ve tek kalite varsa oynayan görüntü odur.
  return [(single && !o.h && !o.audioOnly && resOf(v)) || o.quality, o.size];
};
/**
 * Düğmeye basınca inecek dosya: "1080p · ~450 MB · Türkçe altyazı". Kaynağı `quickDownload` ile aynı sırada seçer.
 * Ne ineceği henüz bilinmiyorsa boş döner.
 */
export function downloadTip(v) {
  if (isDrm(v)) return '';
  const it = itemOf(v);
  let parts;
  if (it) parts = fileText(it, v);
  else {
    // Okunmamış bir yayın listesi bu videonun çıkabilir; tıklama da önce onu bekler.
    if ([...items.values()].some((i) => !i.maybe && (i.state === 'new' || i.state === 'loading'))) return '';
    const cap = mseList.find((c) => c.bytes && c.video() === v);
    if (cap) parts = [resOf(v), wholeSize(cap, v)];
    else return recordItems.has(v) ? [resOf(v), L('gerçek zamanlı kayıt', 'recorded in real time')].filter(Boolean).join(' · ') : '';
  }
  if (!parts.some(Boolean)) return '';
  const subs = pickSubs(subsFor(it, v, pageVideos().length < 2).sure, v);
  return [...parts, subText(subs)].filter(Boolean).join(' · ');
}

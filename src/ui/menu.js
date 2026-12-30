import { canEmbed, download, downloadSubs, grabAll, recordCapture, withSubs } from '../actions.js';
import { mseList } from '../capture.js';
import { L } from '../core/env.js';
import { audioLabel } from '../core/lang.js';
import { DrmError, fmtSize, fmtTime } from '../core/util.js';
import { audiosFor, chooseAudio, fits, itemOf, items, pickAudio } from '../items.js';
import { recordItems } from '../scan.js';
import { settings } from '../settings.js';
import { chooseSub, identify, pickSubs, subChoice, subLabel, subsFor } from '../subtitles.js';
import { fileOf, h, resOf } from './dom.js';
import { wholeSize } from './tip.js';

const join = (...x) => x.filter(Boolean).join(' · ');
/** Şu ana kadar yakalanan süre ve boyut; canlıda toplam bilinemez. */
const captured = (cap) => () => join(cap.seconds() >= 1 && fmtTime(cap.seconds()), fmtSize(cap.bytes));
/** Videonun tamamı: süre ve yakalanan kısımdan kestirilen boyut */
const whole = (cap, v) => () => join(fmtTime(v.duration), wholeSize(cap, v));

/**
 * Videonun menüsü. `ui` nesnesine katılır; `this` odur.
 * @type {Record<string, any>}
 */
export const menu = {
  paintMenu(el, v) {
    const t = this.taskOf(v);
    if (t && t.status !== 'done') {
      this.fill(el, `task${t.started}`, () => [this.taskView(t)]);
      this.taskView(t);
      return;
    }
    const go = (view) => () => {
      this.view = view;
      this.render();
    };
    if (this.view === 'set') {
      this.fill(el, 'set', () => this.settingsRows(go('more')));
      this.refresh(el);
      return;
    }
    const it = itemOf(v),
      cap = mseList.find((c) => c.bytes && c.video() === v),
      rec = recordItems.get(v);
    const busy = [...items.values()].some((i) => !i.maybe && i.state === 'loading');
    const maybe = it ? [] : [...items.values()].filter((i) => fits(i, v));
    const now = resOf(v);
    const subs = subsFor(it, v, this.pageVideos().length < 2);
    const subSig = (list) => list.map((s) => s.key + s.name + s.lang).join();
    /** Dili bilinmeyen ya da adı yinelenen altyazılar dosya adıyla ayrılır. */
    const subNames = (list) => {
      const labels = list.map(subLabel);
      return list.map((s, i) => {
        const vague = (!s.lang && !s.name) || labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i]);
        return { s, label: labels[i], file: vague && /^http/.test(s.url || '') ? fileOf(s.url) : '' };
      });
    };
    const subRows = (list) =>
      subNames(list).map(({ s, label, file }) => {
        const save = this.pick(() => downloadSubs([s], it, v, list));
        return this.row(label, 'SRT', save, file, file && (() => file));
      });
    if (this.view === 'more') {
      identify(subs.maybe, it?.referer);
      this.fill(el, ['more', it?.key, cap?.key, maybe.length, !!rec, now, isFinite(v.duration), subSig(subs.maybe)].join('|'), () => [
        this.row(L('‹ Geri', '‹ Back'), '', go('main')),
        ...(it?.url ? this.links(it) : []),
        it &&
          cap &&
          isFinite(v.duration) &&
          this.row(
            L('Oynatıcı akışından indir', 'Download player stream'),
            now,
            this.pick(() => withSubs(it, v, (dest, embed) => grabAll(cap, v, dest, embed))),
            L('Bağlantı çalışmazsa kullan', 'Use this if the link doesn’t work'),
            whole(cap, v),
          ),
        cap &&
          this.row(
            L('Yakalanan kısmı indir', 'Download captured part'),
            now,
            this.pick(() => download(cap, settings.askWhere, v)),
            '',
            captured(cap),
          ),
        ...maybe.flatMap((i) => [
          this.note(L(`Bu videoya ait olabilir: ${fileOf(i.url)}`, `Might belong to this video: ${fileOf(i.url)}`)),
          ...this.options(i, v),
        ]),
        subs.maybe.length &&
          this.note(
            L('Sayfada bulunan altyazılar; başka videoya ait olabilir', 'Subtitles found on the page. May belong to another video'),
          ),
        ...subRows(subs.maybe),
        this.row(L('Ayarlar', 'Settings'), '›', go('set')),
      ]);
      this.refresh(el);
      return;
    }
    identify(subs.sure, it?.referer);
    const auds = it?.opts ? audiosFor(it) : [],
      aud = pickAudio(it || {}, auds),
      picked = subChoice(subs.sure, v),
      named = !it?.drm && !cap?.drm && !!(it?.opts || /^(direct|blob)$/.test(it?.type) || (!busy && (cap || rec)));
    this.fill(
      el,
      [
        'main',
        it?.key,
        it?.state,
        it?.size,
        it?.drm,
        cap?.key,
        cap?.drm,
        !!rec,
        busy,
        now,
        isFinite(v.duration),
        subSig(subs.sure),
        aud,
        picked,
      ].join('|'),
      () => {
        const out = [];
        if (named) out.push(this.nameRow(v, it));
        // Seçimler, onları kullanan indirme satırlarının üstünde durur.
        if (!it?.drm && !cap?.drm) {
          const name = (a) => join(audioLabel(a, a.rate ? '' : L('Ses', 'Audio')), a.rate);
          if (auds.length > 1)
            out.push(
              this.choice(
                L('Ses', 'Audio'),
                auds.map((a, i) => [String(i), name(a)]),
                String(aud),
                (i) => chooseAudio(it, +i),
              ),
            );
          if (subs.sure.length)
            out.push(
              this.choice(
                L('Altyazı', 'Subtitles'),
                [
                  ['', L('Yok', 'None')],
                  ...subNames(subs.sure).map(({ s, label, file }) => [s.key, join(label, file)]),
                  subs.sure.length > 1 && ['all', L('Tümü', 'All')],
                ].filter(Boolean),
                picked,
                (key) => {
                  chooseSub(subs.sure, v, key);
                  this.render();
                },
              ),
            );
          if (picked && canEmbed(it))
            out.push(
              this.check(
                'subsInside',
                L('Videoya göm', 'Put inside the video'),
                L(
                  'Ayrı dosya yerine tek MP4 iner; altyazı oynatıcıdan açılıp kapatılır',
                  'Saves one MP4 instead of a separate file. Turn the subtitles on or off in your player',
                ),
              ),
            );
          if (out.length > +named) out.push(h('hr', {}));
        }
        if (it?.drm || cap?.drm) out.push(this.note(new DrmError().message, true));
        else if (it && (it.opts || it.type === 'direct' || it.type === 'blob')) out.push(...this.options(it, v));
        else if (busy) out.push(this.note(L('Kaliteler okunuyor…', 'Loading qualities…')));
        else if (cap && isFinite(v.duration))
          out.push(
            this.row(
              L('Şu anki kalite', 'Current quality'),
              now,
              this.pick(() => withSubs(it, v, (dest, embed) => grabAll(cap, v, dest, embed))),
              L('Kaliteyi değiştirmek için önce oynatıcıdan seç', 'To change the quality, choose it in the player first'),
              whole(cap, v),
            ),
          );
        else if (cap)
          out.push(
            this.row(
              L('Canlı yayını kaydet', 'Record live stream'),
              now,
              this.pick(() => recordCapture(cap, v)),
              L('Yakalanan kısımla birlikte, sen bitirene kadar kaydeder', 'Records until you finish, including the captured part'),
            ),
            this.row(
              L('Yakalanan kısmı indir', 'Download captured part'),
              now,
              this.pick(() => download(cap, settings.askWhere, v)),
              '',
              captured(cap),
            ),
          );
        else if (rec)
          out.push(
            this.row(
              L('Kaydı başlat', 'Start recording'),
              join(now, L('gerçek zamanlı', 'real time')),
              this.pick(() => download(rec, settings.askWhere, v)),
            ),
          );
        else
          out.push(
            this.note(
              L(
                'Video henüz yüklenmedi. Oynatınca seçenekler burada çıkar.',
                'The video hasn’t loaded yet. Play it to see the options here.',
              ),
            ),
          );
        if (picked && !it?.drm && !cap?.drm)
          out.push(
            this.row(
              L('Yalnızca altyazı', 'Subtitles only'),
              picked === 'all' ? `${subs.sure.length} SRT` : 'SRT',
              this.pick(() => downloadSubs(pickSubs(subs.sure, v), it, v, subs.sure)),
            ),
          );
        out.push(
          h('hr', {}),
          this.check(
            'askWhere',
            L('Kayıt yerini sor', 'Ask where to save'),
            L('Doğrudan diske yazar; 1–2 GB üstü videolar için önerilir', 'Writes straight to disk. Recommended for videos over 1–2 GB'),
          ),
          this.row(L('Diğer', 'More'), '›', go('more')),
        );
        return out;
      },
    );
    this.syncName(el, v, it);
    this.refresh(el);
  },
};

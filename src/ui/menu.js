import { download, downloadSubtitle, grabAll, recordCapture } from '../actions.js';
import { mseList } from '../capture.js';
import { L } from '../core/env.js';
import { DrmError, fmtSize, fmtTime } from '../core/util.js';
import { audiosFor, fits, itemOf, items } from '../items.js';
import { recordItems } from '../scan.js';
import { settings } from '../settings.js';
import { identify, subLabel, subsFor } from '../subtitles.js';
import { fileOf, h, resOf } from './dom.js';

const join = (...x) => x.filter(Boolean).join(' · ');
/** Şu ana kadar yakalanan süre ve boyut; canlıda toplam bilinemez. */
const captured = (cap) => () => join(cap.seconds() >= 1 && fmtTime(cap.seconds()), fmtSize(cap.bytes));
/** Videonun tamamı: süre ve yakalanan kısımdan kestirilen boyut */
const whole = (cap, v) => () => join(fmtTime(v.duration), cap.seconds() >= 1 && `~${fmtSize((cap.bytes / cap.seconds()) * v.duration)}`);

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
    const subRows = (list) => {
      const labels = list.map(subLabel);
      return list.map((s, i) => {
        // Dili bilinmeyen ya da adı yinelenen altyazılar dosya adıyla ayrılır.
        const vague = (!s.lang && !s.name) || labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i]);
        const file = vague && /^http/.test(s.url || '') ? fileOf(s.url) : '';
        const save = this.pick(() => downloadSubtitle(s, it, v, list));
        return this.row(labels[i], 'SRT', save, file, file && (() => file));
      });
    };
    if (this.view === 'subs') {
      identify(subs.sure, it?.referer);
      this.fill(el, `subs${subSig(subs.sure)}`, () => [this.row(L('‹ Geri', '‹ Back'), '', go('main')), ...subRows(subs.sure)]);
      this.refresh(el);
      return;
    }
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
            this.pick(() => grabAll(cap, v)),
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
    const auds = it?.opts ? audiosFor(it) : [];
    this.fill(
      el,
      ['main', it?.key, it?.state, it?.size, it?.drm, cap?.key, cap?.drm, !!rec, busy, now, isFinite(v.duration), subSig(subs.sure)].join(
        '|',
      ),
      () => {
        const out = [];
        if (it?.drm || cap?.drm) out.push(this.note(new DrmError().message, true));
        else if (it && (it.opts || it.type === 'direct' || it.type === 'blob')) out.push(...this.options(it, v));
        else if (busy) out.push(this.note(L('Kaliteler okunuyor…', 'Loading qualities…')));
        else if (cap && isFinite(v.duration))
          out.push(
            this.row(
              L('Şu anki kalite', 'Current quality'),
              now,
              this.pick(() => grabAll(cap, v)),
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
        if (auds.length > 1)
          out.push(
            h(
              'div',
              { className: 'i' },
              h(
                'select',
                {
                  'aria-label': L('Ses izi', 'Audio track'),
                  onchange: (e) => {
                    it.aud = +e.target.value;
                  },
                },
                auds.map((a, i) => h('option', { value: i, selected: i === it.aud }, L(`Ses: ${a.name}`, `Audio: ${a.name}`))),
              ),
            ),
          );
        if (subs.sure.length) out.push(this.row(L('Altyazılar', 'Subtitles'), `${subs.sure.length} ›`, go('subs')));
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
    this.refresh(el);
  },
};

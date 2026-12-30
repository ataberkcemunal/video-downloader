import { download, withSubs } from '../actions.js';
import { HOST, L } from '../core/env.js';
import { tasks } from '../core/tasks.js';
import { extOf, fmtSize, fmtTime } from '../core/util.js';
import { LIMITS, clampSetting, saveSetting, setDisabled, settings } from '../settings.js';
import { isLive, itemOf } from '../items.js';
import { rename, shownName } from '../names.js';
import { h, resOf, shellQuote } from './dom.js';
import { installUpdate, newVersion } from '../update.js';

/**
 * Menü ve panelin ortak satırları: seçenekler, görevler, ayarlar. `ui` nesnesine katılır; `this` odur.
 * @type {Record<string, any>}
 */
export const rows = {
  /** `detail` işlevi alt satırın metnini verir; metin satır yeniden kurulmadan `refresh` ile tazelenir. */
  detail(text) {
    const el = h('small', { className: 'd' });
    el.detail = text;
    return el;
  },
  row(label, sub, onclick, title, detail) {
    const more = detail && this.detail(detail);
    return h('button', { className: 'i', title: title || '', onclick }, h('b', {}, label), h('small', {}, sub || ''), more);
  },
  refresh(el) {
    for (const d of el.querySelectorAll('.d')) {
      const x = d.detail();
      if (d.textContent !== x) d.textContent = x;
    }
  },
  note(text, bad) {
    return h('div', { className: bad ? 'n bad' : 'n' }, text);
  },
  /** İmza değişmediyse içerik yeniden kurulmaz; açık seçim kutusu ve odak korunur. */
  fill(el, sig, build) {
    if (el._sig === sig) return;
    const active = el.getRootNode().activeElement,
      focused = el.contains(active),
      name = focused && active.getAttribute('aria-label'),
      typing = focused && active.type === 'text' && [active.value, active.selectionStart, active.selectionEnd];
    el._sig = sig;
    el.replaceChildren(...build().flat().filter(Boolean));
    const next = [...el.querySelectorAll('button,select,input')];
    if (!focused) return;
    const same = next.find((x) => name && x.getAttribute('aria-label') === name);
    if (same && typing) {
      same.value = typing[0];
      same.setSelectionRange(typing[1], typing[2]);
    }
    // Eşi yoksa ilk düğme ya da seçim; ad kutusu kendiliğinden yazmaya açılmasın.
    (same || next.find((x) => x.type !== 'text'))?.focus({ preventScroll: true });
  },
  /** Beklenmeyen hata sessizce kaybolmasın: kullanıcıya göster, ayrıntıyı konsola yaz. */
  async guard(run) {
    try {
      const t = await run();
      if (t?.status === 'err') this.toast(t.note);
    } catch (e) {
      console.warn('[Video Downloader]', e);
      this.toast(e.message || L('Beklenmeyen bir hata oluştu', 'Something went wrong'));
    }
  },
  pick(fn) {
    return () => {
      this.closeMenus();
      this.guard(fn);
    };
  },
  links(it) {
    return [
      this.row(L('Bağlantıyı kopyala', 'Copy link'), '', () => {
        GM_setClipboard(it.url);
        this.toast(L('Bağlantı kopyalandı', 'Link copied'));
      }),
      this.row(L('yt-dlp komutunu kopyala', 'Copy yt-dlp command'), '', () => {
        GM_setClipboard(`yt-dlp --referer ${shellQuote(it.referer)} -- ${shellQuote(it.url)}`);
        this.toast(L('Komut kopyalandı', 'Command copied'));
      }),
    ];
  },
  /** Kalite satırları; aynı çözünürlük ve kodekten yalnızca en iyisi gösterilir. */
  options(it, v) {
    const now = itemOf(v) === it ? resOf(v) : ''; // eşleşme kesin değilse başka videonun çözünürlüğünü yazma
    if (it.type === 'direct' || it.type === 'blob')
      return [
        this.row(
          isLive(it) && !isFinite(v.duration) ? L('Canlı yayını kaydet', 'Record live stream') : L('Özgün dosya', 'Original file'),
          [now, extOf(it.url || '').toUpperCase(), fmtSize(it.size)].filter(Boolean).join(' · '),
          this.pick(() => withSubs(it, v, (dest) => download(it, dest, v))),
        ),
      ];
    const best = new Set(),
      single = it.opts.filter((o) => !o.audioOnly).length === 1;
    return it.opts.map((o, i) => {
      const [name, ...rest] = o.audioOnly ? [L('Yalnızca ses', 'Audio only'), 'M4A'] : o.label.split(' · ');
      const k = `${name}${rest[0]}`;
      if (best.has(k)) return null;
      best.add(k);
      return this.row(
        name,
        // Manifest çözünürlük vermiyorsa ve tek kalite varsa oynayan görüntü odur.
        [single && !o.audioOnly && !o.h && now, ...(it.live ? [L('canlı', 'live')] : rest)].filter(Boolean).join(' · '),
        this.pick(() =>
          o.audioOnly
            ? download({ ...it, opt: i }, settings.askWhere, v)
            : withSubs(it, v, (dest, subs) => download({ ...it, opt: i }, dest, v, subs), i),
        ),
      );
    });
  },
  taskView(t) {
    const live = t.live,
      pct = t.total && !live ? Math.min(100, (t.done / t.total) * 100) : 0;
    const box = (t.box ||= h('div', {}));
    this.fill(box, [t.status, t.warn, live, t.stopped].join('|'), () => [
      h('div', { className: 'i', title: t.title }, h('b', {}, t.title), h('small', {})),
      t.active &&
        !live &&
        h(
          'div',
          { className: 'bar', role: 'progressbar', 'aria-label': L('İndirme', 'Download'), 'aria-valuemin': 0, 'aria-valuemax': 100 },
          h('i', {}),
        ),
      h('div', { className: t.status === 'err' ? 'n bad' : 'n' }),
      t.warn && this.note(t.warn),
      t.active &&
        !t.stopped &&
        h(
          'div',
          { className: 'act' },
          live && t.status === 'pause' && h('button', { onclick: () => t.resume() }, L('Devam', 'Resume')),
          live
            ? h('button', { onclick: () => t.finishEarly() }, L('Bitir ve kaydet', 'Finish and save'))
            : t.status === 'pause'
              ? h('button', { onclick: () => t.resume() }, L('Devam', 'Resume'))
              : h('button', { onclick: () => t.pause() }, L('Duraklat', 'Pause')),
          !live && t.status === 'pause' && t.done
            ? h(
                'button',
                { title: L('Şu ana kadar ineni kaydet', 'Save what has downloaded so far'), onclick: () => t.finishEarly() },
                L('Kaydet', 'Save'),
              )
            : null,
          h('button', { onclick: () => t.cancel() }, L('İptal', 'Cancel')),
        ),
      !t.active &&
        h(
          'div',
          { className: 'act' },
          t.status === 'err' &&
            h(
              'button',
              {
                onclick: () => {
                  tasks.splice(tasks.indexOf(t), 1);
                  this.guard(t.retry);
                },
              },
              L('Yeniden dene', 'Try again'),
            ),
          h(
            'button',
            {
              onclick: () => {
                tasks.splice(tasks.indexOf(t), 1);
                this.render();
              },
            },
            L('Kapat', 'Close'),
          ),
        ),
    ]);
    box.querySelector('small').textContent = pct ? L(`%${Math.floor(pct)}`, `${Math.floor(pct)}%`) : '';
    const bar = box.querySelector('.bar i');
    if (bar) {
      bar.style.width = `${pct}%`;
      if (t.total) bar.parentElement.setAttribute('aria-valuenow', String(Math.floor(pct)));
    }
    const left = t.status === 'run' && t.done > 2 && pct ? (((Date.now() - t.started) / t.done) * (t.total - t.done)) / 1000 : 0;
    box.querySelector('.n').textContent =
      [
        t.status === 'pause' && !t.note ? L('Duraklatıldı', 'Paused') : '',
        fmtSize(t.bytes),
        t.status === 'run' && t.speed ? L(`${fmtSize(t.speed)}/sn`, `${fmtSize(t.speed)}/s`) : '',
        left > 1 ? L(`${fmtTime(left)} kaldı`, `${fmtTime(left)} left`) : '',
        t.note,
      ]
        .filter(Boolean)
        .join(' · ') || L('Hazırlanıyor…', 'Preparing…');
    return box;
  },
  /** Yeni sürüm yayındaysa güncelleme satırı */
  updateRow() {
    const version = newVersion();
    return version ? this.row(L('Güncelle', 'Update'), version, installUpdate) : null;
  },
  settingsRows(back) {
    const num = (k, label, [min, max] = LIMITS[k]) =>
      h(
        'label',
        { className: 'i' },
        h('b', {}, label),
        h('input', {
          type: 'number',
          min,
          max,
          value: settings[k],
          onchange: (e) => {
            saveSetting({ [k]: clampSetting(k, e.target.value) });
            e.target.value = settings[k];
          },
        }),
      );
    return [
      this.row(L('‹ Geri', '‹ Back'), '', back),
      num('threads', L('Paralel parça', 'Parallel segments')),
      num('mseLimitMB', L('Akış belleği (MB)', 'Stream memory (MB)')),
      this.check('notify', L('Yeni sürümü bildir', 'Notify me about updates')),
      this.updateRow(),
      this.check('mse', L('Oynatıcı akışını yakala', 'Capture player stream'), '', () =>
        L('Sayfa yenilenince geçerli olur', 'Takes effect after you reload the page'),
      ),
      this.row(
        L('Bu sitede kapat', 'Disable on this site'),
        '',
        () => {
          setDisabled(HOST, true);
          location.reload();
        },
        '',
        () => L('Tampermonkey menüsünden yeniden açılır', 'Turn it back on from the Tampermonkey menu'),
      ),
    ];
  },
  /** İnecek dosyanın adı; dokunulmazsa sayfanın başlığı kullanılır. */
  nameRow(v, it) {
    const box = h('input', {
      type: 'text',
      className: 'fn',
      value: shownName(v, it),
      title: L('Dosya adı — değiştirmek için tıkla', 'File name. Click to change it'),
      'aria-label': L('Dosya adı', 'File name'),
      spellcheck: false,
      autocomplete: 'off',
      enterKeyHint: 'done',
      oninput: () => rename(v, it, box.value),
    });
    return h('div', { className: 'fr' }, box);
  },
  /** Yazılmıyorken kutu, geçerli adı gösterir: ad silinmiş ya da sayfanın başlığı değişmiş olabilir. */
  syncName(el, v, it) {
    const box = el.querySelector('.fn'),
      name = shownName(v, it);
    if (box && box !== this.root.activeElement && box.value !== name) box.value = name;
  },
  /** Etiketli seçim kutusu; `list`: [değer, metin] çiftleri */
  choice(label, list, value, onpick) {
    const box = h(
      'select',
      { 'aria-label': label, onchange: (e) => onpick(e.target.value) },
      list.map(([k, text]) => h('option', { value: k, selected: k === value }, text)),
    );
    return h('label', { className: 'i sel' }, h('b', {}, label), box);
  },
  check(k, label, title, detail) {
    return h(
      'label',
      { className: 'i', title: title || '' },
      h('b', {}, label),
      h('input', { type: 'checkbox', checked: settings[k], onchange: (e) => saveSetting({ [k]: e.target.checked }) }),
      detail && this.detail(detail),
    );
  },
};

import { download } from '../actions.js';
import { L } from '../core/env.js';
import { extOf, fmtSize, fmtTime } from '../core/util.js';
import { itemOf, items } from '../items.js';
import { scanScripts } from '../scan.js';
import { settings } from '../settings.js';
import { fileOf, h, icon, resOf, visibleRect } from './dom.js';
import { newVersion } from '../update.js';

/**
 * Sayfadaki videoların küçük resimli listesi. `ui` nesnesine katılır; `this` odur.
 * @type {Record<string, any>}
 */
export const panel = {
  paintPanel(running) {
    this.resolveNew();
    const vids = this.pageVideos(),
      linked = new Set(vids.map(itemOf).filter(Boolean));
    const rest = [...items.values()]
      .filter((i) => !linked.has(i))
      .sort((a, b) => Number(!!a.maybe) - Number(!!b.maybe) || b.at - a.at)
      .slice(0, 40);
    const loose = running.filter((t) => !vids.includes(t.el?.deref()));
    const sig = (i) => i.key + i.state + (i.size || '') + (i.duration || '');
    if (!this.top)
      this.top = h(
        'div',
        { className: 'top' },
        h('b', {}),
        h(
          'button',
          {
            title: L('Kapat', 'Close'),
            'aria-label': L('Kapat', 'Close'),
            onclick: () => {
              this.dockOpen = this.panelFor = null;
              this.highlight(null);
              this.render();
            },
          },
          '✕',
        ),
      );
    this.top.firstChild.textContent = vids.length
      ? L(`${vids.length} video`, `${vids.length} ${vids.length === 1 ? 'video' : 'videos'}`)
      : 'Video Downloader';
    const cards = vids.map((v) => this.card(v));
    this.updateEl ||= h('div', {});
    this.fill(this.updateEl, `u${newVersion()}`, () => [this.updateRow()]);
    const nodes = [this.top, this.updateEl, ...loose.map((t) => this.taskView(t)), ...cards];
    this.restEl ||= h('div', {});
    this.fill(this.restEl, rest.map(sig).join() + vids.length, () => [
      vids.length || rest.length
        ? null
        : this.note(
            L('Henüz video bulunamadı. Videoyu oynatınca burada görünür.', 'No videos found yet. Play one and it will appear here.'),
          ),
      rest.length &&
        this.note(
          vids.length ? L('Bir videoyla eşleşmeyen bağlantılar', 'Links not matched to a video') : L('Bulunan bağlantılar', 'Links found'),
        ),
      ...rest.map((i) => this.linkRow(i)),
    ]);
    nodes.push(this.restEl);
    const m = this.dockMenu;
    m._sig = null;
    if (m.childNodes.length !== nodes.length || nodes.some((n, i) => m.childNodes[i] !== n)) m.replaceChildren(...nodes);
  },
  linkRow(i) {
    const kind = i.type === 'direct' ? extOf(i.url).toUpperCase() : i.type.toUpperCase();
    const row = this.row(
      i.url ? fileOf(i.url) : L('Bellekteki video', 'Video in memory'),
      i.state === 'err'
        ? L('açılamadı', 'couldn’t open')
        : [i.frame, i.opts?.[0]?.h ? `${i.opts[0].h}p` : '', kind, i.duration ? fmtTime(i.duration) : fmtSize(i.size)]
            .filter(Boolean)
            .join(' · '),
      this.pick(() => download(i, settings.askWhere, null)),
      i.url,
    );
    // Gömülü oynatıcıdaki video: üstüne gelince iframe çerçevelenir.
    const frame = i.win && [...document.querySelectorAll('iframe')].find((f) => f.contentWindow === i.win);
    if (frame) {
      row.onpointerenter = () => this.highlight(frame);
      row.onpointerleave = () => this.highlight(null);
    }
    return row;
  },
  card(v) {
    let c = this.cards.get(v);
    if (!c) {
      const thumb = h('button', {
        className: 'th',
        title: L('Sayfada göster', 'Show on page'),
        'aria-label': L('Sayfada göster', 'Show on page'),
        onclick: () => this.show(v),
      });
      const go = h('button', {
        className: 'go',
        onpointerenter: () => this.learn(v),
        onclick: () => {
          const t = this.taskOf(v);
          if (t && !t.live && t.active) this.expand(v);
          else this.pinClick(v);
        },
      });
      const more = h(
        'button',
        {
          className: 'more',
          title: L('Kalite ve seçenekler', 'Quality and options'),
          'aria-label': L('Kalite ve seçenekler', 'Quality and options'),
          'aria-expanded': 'false',
          onclick: () => this.expand(v),
        },
        icon('chev'),
      );
      const text = h('div', {}, h('div', { className: 'name' }), h('div', { className: 'meta' })),
        sub = h('div', { className: 'sub', hidden: true });
      c = h(
        'div',
        { className: 'card', role: 'group', onpointerenter: () => this.highlight(v), onpointerleave: () => this.highlight(null) },
        thumb,
        text,
        h('div', { className: 'cap' }, go, more),
        sub,
      );
      Object.assign(c, { thumb, go, more, sub });
      this.cards.set(v, c);
    }
    this.paintThumb(c.thumb, v);
    this.paintGo(c, v, 'card');
    c.classList.toggle('cur', this.hoverEl === v);
    const t = this.taskOf(v),
      it = itemOf(v);
    const set = (q, x) => {
      const e = c.querySelector(q);
      if (e.textContent !== x) e.textContent = x;
    };
    const name = v.getAttribute('aria-label') || v.title || (it?.page === '' ? it.title : '') || document.title || 'Video';
    set('.name', name);
    if (c.getAttribute('aria-label') !== name) c.setAttribute('aria-label', name);
    set(
      '.meta',
      t?.active
        ? [
            t.total && !t.live ? L(`%${Math.floor((t.done / t.total) * 100)}`, `${Math.floor((t.done / t.total) * 100)}%`) : '',
            t.status === 'pause'
              ? L('Duraklatıldı', 'Paused')
              : t.speed
                ? L(`${fmtSize(t.speed)}/sn`, `${fmtSize(t.speed)}/s`)
                : L('Hazırlanıyor…', 'Preparing…'),
          ]
            .filter(Boolean)
            .join(' · ')
        : [resOf(v), it ? (it.type === 'direct' ? extOf(it.url).toUpperCase() : it.type.toUpperCase()) : '', fmtSize(it?.size)]
            .filter(Boolean)
            .join(' · '),
    );
    const open = this.panelFor === v;
    c.sub.hidden = !open;
    c.more.setAttribute('aria-expanded', String(open));
    if (open) this.paintMenu(c.sub, v);
    return c;
  },
  expand(v) {
    this.panelFor = this.panelFor === v ? null : v;
    this.menuFor = null;
    this.view = 'main';
    if (this.panelFor) scanScripts();
    this.render();
  },
  /** Videonun o anki karesi. Tuval okunmadığı, yalnızca gösterildiği için başka kökenli videolarda da çalışır. */
  paintThumb(b, v) {
    const ready = v.readyState >= 2 && v.videoWidth > 0;
    const kind = ready ? 'canvas' : v.poster ? 'img' : 'none';
    if (b._kind !== kind) {
      b._kind = kind;
      b.pic = ready ? h('canvas', {}) : v.poster ? h('img', { src: v.poster, alt: '' }) : icon('play');
      b.replaceChildren(b.pic, h('i', {}));
    }
    if (ready) {
      const r = visibleRect(v),
        now = Date.now();
      if (!b._at || now - b._at > (r.w > 0 && r.h > 0 ? 900 : 3000)) {
        b._at = now;
        const H = Math.round((192 * v.videoHeight) / v.videoWidth);
        if (b.pic.width !== 192 || b.pic.height !== H) {
          b.pic.width = 192;
          b.pic.height = H;
        }
        try {
          b.pic.getContext('2d').drawImage(v, 0, 0, 192, H);
        } catch {
          /* kare hazır değil */
        }
      }
    }
    const d = isFinite(v.duration) ? fmtTime(v.duration) : v.duration ? L('canlı', 'live') : '';
    b.lastChild.hidden = !d;
    if (b.lastChild.textContent !== d) b.lastChild.textContent = d;
  },
};

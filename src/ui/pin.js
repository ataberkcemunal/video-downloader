import { quickDownload } from '../actions.js';
import { L } from '../core/env.js';
import { media } from '../core/media-elements.js';
import { tasks } from '../core/tasks.js';
import { sleep } from '../core/util.js';
import { items, resolveItem } from '../items.js';
import { scanDom } from '../scan.js';
import { h, icon, placeAt, ring, setRing, visibleRect } from './dom.js';

/**
 * Videonun üstündeki düğme ve konumu. `ui` nesnesine katılır; `this` odur.
 * @type {Record<string, any>}
 */
export const pin = {
  hover(e) {
    clearTimeout(this.ovTimer);
    if (this.host && e.target === this.host) return; // düğme veya menü üstünde: açık kalsın
    this.ovTimer = setTimeout(() => {
      this.hoverEl = null;
      this.track();
    }, 3000);
    const hit = media().filter((x) => {
      if (x.localName !== 'video') return false;
      const r = x.getBoundingClientRect();
      return r.width > 140 && r.height > 78 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    const v = hit.find((x) => !x.paused) || hit[0] || null; // üst üste videolarda oynayan önceliklidir
    if (v && v !== this.hoverEl) {
      this.init();
      this.resolveNew();
    }
    this.hoverEl = v;
    this.track();
  },
  taskOf: (v) => tasks.find((t) => t.el?.deref() === v && (t.active || (t.status !== 'cancel' && Date.now() - t.endedAt < 4000))),
  makePin(v) {
    const go = h('button', {
      className: 'go',
      onclick: (e) => {
        e.stopPropagation();
        this.pinClick(v);
      },
    });
    const more = h(
      'button',
      {
        className: 'more',
        title: L('Kalite ve seçenekler', 'Quality and options'),
        'aria-label': L('Kalite ve seçenekler', 'Quality and options'),
        'aria-expanded': 'false',
        onclick: (e) => {
          e.stopPropagation();
          this.toggleMenu(v);
        },
      },
      icon('chev'),
    );
    const p = h(
      'div',
      { className: 'pin' },
      h('div', { className: 'cap glass' }, go, more),
      h('div', { className: 'menu glass', hidden: true }),
    );
    p.go = go;
    p.more = more;
    p.menu = p.lastChild;
    this.wrap.append(p);
    return p;
  },
  resolveNew() {
    [...items.values()]
      .filter((i) => !i.maybe && i.state === 'new')
      .slice(0, 20)
      .forEach(resolveItem);
  },
  toggleMenu(v) {
    this.menuFor = this.menuFor === v ? null : v;
    this.dockOpen = this.dockOpen === 'tasks' ? null : this.dockOpen;
    this.panelFor = null;
    this.view = 'main';
    if (this.menuFor) {
      scanDom();
      this.resolveNew();
    }
    this.render();
  },
  /** Görünen düğmeleri her karede videoya sabitler. */
  track() {
    if (!this.ready || this.raf) return;
    const step = () => {
      this.raf = 0;
      const want = new Set([this.hoverEl, this.menuFor, ...this.waiting].filter(Boolean));
      for (const t of tasks) {
        const v = t.el?.deref();
        if (v && v.localName === 'video' && this.taskOf(v)) want.add(v);
      }
      for (const v of want) if (!v.isConnected) want.delete(v);
      if (this.menuFor && !want.has(this.menuFor)) this.menuFor = null;
      for (const [v, b] of this.pins)
        if (!want.has(v)) {
          b.remove();
          this.pins.delete(v);
        }
      for (const v of want) {
        let b = this.pins.get(v);
        if (!b) this.pins.set(v, (b = this.makePin(v)));
        this.paintGo(b, v, 'pin');
        const r = visibleRect(v);
        b.hidden = !!document.fullscreenElement || r.w < 60 || r.h < 40;
        if (b.hidden) continue;
        const open = this.menuFor === v;
        b.menu.hidden = !open;
        b.more.setAttribute('aria-expanded', String(open));
        placeAt(b, r.right - b.offsetWidth - 10, r.top + 10);
        if (open) {
          // Konum her karede, içerik ise saniyede dört kez ya da değişince tazelenir.
          const now = Date.now();
          if (now - this.menuAt > 250) {
            this.menuAt = now;
            this.paintMenu(b.menu, v);
          }
          const below = innerHeight - r.top - 62,
            up = below < 170 && r.top > below;
          b.menu.className = `menu glass${up ? ' up' : ''}`;
          b.menu.style.maxHeight = `${Math.min(320, up ? r.top : below)}px`;
        }
      }
      this.mark.hidden = !this.markEl?.isConnected;
      if (!this.mark.hidden) {
        const m = this.markEl.getBoundingClientRect();
        this.mark.style.width = `${m.width}px`;
        this.mark.style.height = `${m.height}px`;
        placeAt(this.mark, m.left, m.top);
      }
      if (this.pins.size || this.markEl) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  },
  /** Düğmenin durumunu çizer; aynı işlev panel kartında da kullanılır. */
  paintGo(b, v, base) {
    const t = this.taskOf(v);
    const st = !t ? (this.waiting.has(v) ? 'wait' : 'idle') : t.status === 'run' ? (t.live ? 'live' : 'run') : t.status;
    if (b._st !== st) {
      b._st = st;
      const [cls, ic, tip] = {
        idle: ['', 'down', L('Videoyu indir', 'Download video')],
        wait: ['busy spin', 'down', L('Hazırlanıyor', 'Preparing')],
        run: ['busy', 'down', L('İniyor — ayrıntı için tıkla', 'Downloading. Click for details')],
        live: ['busy spin', 'stop', L('Kaydediliyor — bitirmek için tıkla', 'Recording. Click to finish')],
        pause: ['bad', 'bad', L('Duraklatıldı — ayrıntı için tıkla', 'Paused. Click for details')],
        done: ['ok', 'ok', L('İndirildi', 'Downloaded')],
        err: ['bad', 'bad', L('İndirilemedi — ayrıntı için tıkla', 'Download failed. Click for details')],
      }[st];
      b.className = `${base} ${cls}`;
      b.go.title = tip;
      b.go.setAttribute('aria-label', tip);
      b.go.replaceChildren(icon(ic), ...(cls.startsWith('busy') ? [ring()] : []));
      if (st === 'wait' || st === 'live') setRing(b.go, 0.25);
    }
    if (st === 'run') setRing(b.go, t.total ? t.done / t.total : 0);
  },
  async pinClick(v) {
    if (this.waiting.has(v)) return;
    const t = this.taskOf(v);
    if (t?.active && t.live) {
      t.finishEarly();
      return;
    }
    if (t?.status === 'done') return; // çift tıklamada ikinci kopyayı indirme
    if (t) {
      if (this.dockOpen === 'panel') this.expand(v);
      else this.toggleMenu(v);
      return;
    }
    this.menuFor = this.panelFor = null;
    this.waiting.add(v);
    this.track();
    const before = tasks[0];
    const run = Promise.resolve(quickDownload(v));
    // Görev açılınca bekleme halkasını ilerleme halkasına bırak.
    while (
      tasks[0] === before &&
      (await Promise.race([
        run.then(
          () => false,
          () => false,
        ),
        sleep(100).then(() => true),
      ]))
    );
    this.waiting.delete(v);
    await this.guard(() => run);
  },
};

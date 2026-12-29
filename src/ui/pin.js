import { isDrm, quickDownload } from '../actions.js';
import { IS_TOP, L, W } from '../core/env.js';
import { media } from '../core/media-elements.js';
import { tasks } from '../core/tasks.js';
import { sleep } from '../core/util.js';
import { askLeave } from '../frames.js';
import { isLiveVideo, itemOf, items, resolveItem } from '../items.js';
import { scanDom, scanScripts } from '../scan.js';
import { settings } from '../settings.js';
import { identify, subsFor } from '../subtitles.js';
import { coverBottom, frameZoom, h, icon, placeAt, ring, setRing, visibleRect } from './dom.js';
import { downloadTip } from './tip.js';

/**
 * Videonun üstündeki düğme ve konumu. `ui` nesnesine katılır; `this` odur.
 * @type {Record<string, any>}
 */
export const pin = {
  /**
   * Düğme sayfanın kökünde durduğundan, fare videodan düğmeye geçince sayfa videodan çıkıldığını sanır;
   * YouTube gibi üzerine gelince oynatan siteler önizlemeyi kapatır ve düğme tıklanamadan kaybolur.
   * Çıkış olayları fare düğmedeyken bekletilir, düğmeden ayrılınca sayfaya iletilir.
   */
  keepHover() {
    let held = [];
    const release = (to) => {
      const list = held;
      held = [];
      for (const [t, e] of list)
        if (!to || !t.contains(to))
          t.dispatchEvent(
            new e.constructor(e.type, {
              bubbles: e.bubbles,
              cancelable: e.cancelable,
              composed: e.composed,
              view: W,
              clientX: e.clientX,
              clientY: e.clientY,
              screenX: e.screenX,
              screenY: e.screenY,
              relatedTarget: to,
              pointerId: e.pointerId,
              pointerType: e.pointerType,
              isPrimary: e.isPrimary,
            }),
          );
    };
    for (const n of ['pointerout', 'pointerleave', 'mouseout', 'mouseleave'])
      W.addEventListener(
        n,
        (e) => {
          if (!e.isTrusted) return;
          // Fare pencereden veya çerçeveden çıktı: artık hareket olayı gelmez, süre dolmasını bekleme.
          if (e.type === 'pointerout' && !e.relatedTarget && e.pointerType === 'mouse') this.leave();
          if (!this.ready) return;
          if (e.target === this.host) {
            if (!e.relatedTarget) release(null);
            return;
          }
          if (e.relatedTarget !== this.host || !this.root.elementFromPoint(e.clientX, e.clientY)?.closest('.pin')) return;
          held.push([e.target, e]);
          e.stopImmediatePropagation();
        },
        true,
      );
    for (const n of ['pointerover', 'mouseover'])
      W.addEventListener(
        n,
        (e) => {
          if (held.length && e.isTrusted && e.target !== this.host) release(e.target);
        },
        true,
      );
  },
  leave() {
    clearTimeout(this.ovTimer);
    clearTimeout(this.lateTimer);
    this.hoverEl = null;
    this.track();
  },
  hover(e) {
    clearTimeout(this.ovTimer);
    clearTimeout(this.lateTimer);
    if (this.host && e.target === this.host) return; // düğme veya menü üstünde: açık kalsın
    this.ovTimer = setTimeout(() => this.leave(), 3000);
    const hit = media().filter((x) => {
      if (x.localName !== 'video') return false;
      const r = x.getBoundingClientRect();
      return (
        r.width > 140 &&
        r.height > 78 &&
        e.clientX >= r.left &&
        e.clientX <= r.right &&
        e.clientY >= r.top &&
        e.clientY <= r.bottom &&
        coverBottom(x, e.clientX, e.clientY, this.host) === null
      );
    });
    const v = hit.find((x) => !x.paused) || hit[0] || null; // üst üste videolarda oynayan önceliklidir
    if (v && v !== this.hoverEl) {
      this.init();
      this.resolveNew();
      askLeave();
    }
    this.hoverEl = v;
    this.track();
  },
  taskOf: (v) => tasks.find((t) => t.el?.deref() === v && (t.active || (t.status !== 'cancel' && Date.now() - t.endedAt < 4000))),
  makePin(v) {
    const go = h('button', {
      className: 'go',
      onpointerenter: () => this.learn(v),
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
      h('div', { className: 'menu glass', hidden: true, tabIndex: -1 }),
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
  /** Fare düğmeye gelince, ipucunun doğru olması için tıklamanın bakacağı her şeyi önceden okur. */
  learn(v) {
    scanDom();
    this.resolveNew();
    if (!settings.subLang) return;
    scanScripts();
    const it = itemOf(v);
    identify(subsFor(it, v, this.pageVideos().length < 2).sure, it?.referer);
  },
  toggleMenu(v) {
    this.menuFor = this.menuFor === v ? null : v;
    this.dockOpen = this.dockOpen === 'tasks' ? null : this.dockOpen;
    this.panelFor = null;
    this.view = 'main';
    if (this.menuFor) {
      scanDom();
      scanScripts();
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
        // Süren iş köşe etiketinde görünür; düğme görüntüyü kapatmasın. Çerçevede etiket yoktur, orada kalır.
        if (IS_TOP && t.status === 'run') continue;
        const v = t.el?.deref();
        if (v && v.localName === 'video' && this.taskOf(v)) want.add(v);
      }
      for (const v of want) if (!v.isConnected || (!this.taskOf(v) && isDrm(v))) want.delete(v);
      if (this.menuFor && !want.has(this.menuFor)) this.menuFor = null;
      for (const [v, b] of this.pins)
        if (!want.has(v)) {
          b.remove();
          this.pins.delete(v);
        }
      const zoom = frameZoom();
      this.wrap.style.setProperty('--k', String(Math.max(1, Math.min(zoom, innerWidth / 350, innerHeight / 450))));
      for (const v of want) {
        let b = this.pins.get(v);
        if (!b) this.pins.set(v, (b = this.makePin(v)));
        this.paintGo(b, v, 'pin');
        const r = visibleRect(v);
        const k = Math.max(1, Math.min(zoom, r.w / 82, r.h / 56)); // videoya sığacak kadar
        b.style.transform = k === 1 ? '' : `scale(${k})`;
        // Başlık çubuğu veya pencere altında kalan kısma düğme koyma: altına in, yer yoksa gizlen.
        for (let i = 0; i < 4 && r.w >= 60 && r.h >= 40; i++) {
          const c = coverBottom(v, r.left + r.w / 2, r.top + 28 * k, this.host);
          if (c === null) break;
          const d = Math.max(1, c - r.top);
          r.top += d;
          r.h -= d;
          if (i === 3) r.h = 0;
        }
        b.hidden = !!document.fullscreenElement || r.w < 60 || r.h < 40;
        if (b.hidden) continue;
        const open = this.menuFor === v;
        b.menu.hidden = !open;
        b.more.setAttribute('aria-expanded', String(open));
        b.classList.toggle('open', open);
        // Üst-orta: köşelerde oynatıcıların kendi düğmeleri (ses, altyazı, kapat) bulunur.
        const mid = r.left + r.w / 2,
          x = mid - (b.offsetWidth * k) / 2;
        placeAt(b, x, r.top + 10 * k);
        if (open) {
          // Konum her karede, içerik ise saniyede dört kez ya da değişince tazelenir.
          const now = Date.now();
          if (now - this.menuAt > 250) {
            this.menuAt = now;
            this.paintMenu(b.menu, v);
          }
          const below = (innerHeight - r.top) / k - b.offsetHeight - 26,
            above = r.top / k,
            up = below < 170 && above > below;
          b.menu.className = `menu glass${up ? ' up' : ''}`;
          b.menu.style.maxHeight = `${Math.min(500, up ? above : below)}px`;
          const w = b.menu.offsetWidth * k; // düğmenin altında ortalı, ekranın dışına taşmadan
          b.menu.style.left = `${(Math.max(6, Math.min(document.documentElement.clientWidth - w - 6, mid - w / 2)) - x) / k}px`;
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
    const st = !t
      ? this.waiting.has(v)
        ? 'wait'
        : isLiveVideo(v)
          ? 'rec'
          : 'idle'
      : t.status === 'run'
        ? t.live
          ? 'live'
          : t.waitNote
            ? 'hold'
            : 'run'
        : t.status === 'pause' && t.live
          ? 'held'
          : t.status;
    if (b._st !== st) {
      b._st = st;
      const [cls, ic, tip] = {
        idle: ['idle', 'down', L('Videoyu indir', 'Download video')],
        rec: ['idle rec', 'rec', L('Canlı yayını kaydet', 'Record live stream')],
        wait: ['busy spin', 'down', L('Hazırlanıyor', 'Preparing')],
        run: ['busy', 'down', L('İniyor — ayrıntı için tıkla', 'Downloading. Click for details')],
        hold: [
          'busy spin',
          'down',
          L(
            'Bağlantı bekleniyor, kendiliğinden sürecek — ayrıntı için tıkla',
            'Waiting for the connection. It will continue by itself. Click for details',
          ),
        ],
        live: ['busy spin', 'stop', L('Kaydediliyor — bitirmek için tıkla', 'Recording. Click to finish')],
        pause: ['bad', 'bad', L('Duraklatıldı — ayrıntı için tıkla', 'Paused. Click for details')],
        held: ['bad', 'bad', L('Duraklatıldı — bitirip kaydetmek için tıkla', 'Paused. Click to finish and save')],
        done: ['ok', 'ok', L('İndirildi', 'Downloaded')],
        err: ['bad', 'bad', L('İndirilemedi — ayrıntı için tıkla', 'Download failed. Click for details')],
      }[st];
      b.className = `${base} ${cls}`;
      b.go.title = tip;
      b.go.setAttribute('aria-label', tip);
      b._tip = tip;
      b._tipAt = 0;
      b.go.replaceChildren(icon(ic), ...(cls.startsWith('busy') ? [ring()] : []));
      if (st === 'wait' || st === 'live' || st === 'hold') setRing(b.go, 0.25);
    }
    // Düğme her karede çizilir; ipucu saniyede dört kez tazelenir.
    if (st === 'idle' && Date.now() - b._tipAt > 250) {
      b._tipAt = Date.now();
      const what = downloadTip(v),
        tip = what || b._tip;
      if (b.go.title !== tip) {
        b.go.title = tip;
        b.go.setAttribute('aria-label', what ? `${b._tip}: ${what}` : tip);
      }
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

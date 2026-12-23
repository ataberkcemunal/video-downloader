import { download, grabAll, quickDownload } from '../actions.js';
import { mseList } from '../capture.js';
import { HOST, IS_TOP, L } from '../core/env.js';
import { media } from '../core/media-elements.js';
import { tasks } from '../core/tasks.js';
import { DrmError, extOf, fmtSize, fmtTime, sleep } from '../core/util.js';
import { audiosFor, fits, itemOf, items, resolveItem, srcItem } from '../items.js';
import { recordItems, scanDom, scanScripts } from '../scan.js';
import { DEFAULTS, saveSettings, settings } from '../settings.js';
import { fileOf, h, icon, placeAt, ring, setRing, shellQuote, visibleRect } from './dom.js';
import { CSS } from './styles.js';

// Arayüz: videonun üstündeki düğme (pin) ve menüsü, yalnızca indirme sürerken görünen
// köşe düğmesi (dock) ve Tampermonkey menüsünden açılan küçük resimli panel.
export const ui = {
  ready: false, pins: new Map(), waiting: new Set(), hoverEl: null, raf: 0, timer: 0,
  menuFor: null, view: 'main', dockOpen: null, panelFor: null, markEl: null, cards: new WeakMap(),
  changed() { if (this.ready && !this.timer) this.timer = setTimeout(() => { this.timer = 0; this.render(); }, 150); },
  init() {
    if (this.ready || !document.documentElement) return;
    this.host = h('div', {});
    this.host.style.cssText = 'all:initial!important;position:static!important';
    const root = this.host.attachShadow({ mode: 'closed' });
    try { const s = new CSSStyleSheet(); s.replaceSync(CSS); root.adoptedStyleSheets = [s]; } catch { root.append(h('style', { textContent: CSS })); }
    this.dockGo = h('button', { className: 'go', title: L('İndirmeler', 'Downloads'), ariaLabel: L('İndirmeler', 'Downloads'), onclick: () => { this.dockOpen = this.dockOpen === 'tasks' ? null : 'tasks'; this.highlight(null); this.render(); } }, icon('down'), ring());
    this.dockMenu = h('div', { className: 'menu glass', hidden: true });
    this.dock = h('div', { className: 'dock busy', hidden: true }, this.dockMenu, h('div', { className: 'cap glass' }, this.dockGo));
    this.mark = h('div', { className: 'mark', hidden: true });
    this.wrap = h('div', { className: 'r' }, this.mark, this.dock);
    root.append(this.wrap);
    // Sayfanın kısayolları menüde yazarken tetiklenmesin.
    for (const ev of ['keydown', 'keyup', 'keypress']) root.addEventListener(ev, (e) => { if (ev === 'keydown' && e.key === 'Escape') { this.dockOpen = null; this.highlight(null); this.closeMenus(); this.render(); } e.stopPropagation(); });
    document.addEventListener('pointerdown', (e) => { if (e.target !== this.host) this.closeMenus(); }, true);
    document.documentElement.append(this.host);
    this.ready = true;
    setInterval(() => {
      if (!this.host.isConnected) document.documentElement.append(this.host); // SPA'lar gövdeyi silebilir
      if (this.menuFor || this.dockOpen || tasks.some((t) => t.active)) this.render();
    }, 500);
  },
  /** Açılır menüleri kapatır; panel, kullanıcı ✕ ile kapatana dek açık kalır. */
  closeMenus() { if (!this.menuFor && !this.panelFor && this.dockOpen !== 'tasks') return; this.menuFor = this.panelFor = null; if (this.dockOpen === 'tasks') this.dockOpen = null; this.render(); },
  toast(msg) { this.init(); const t = h('div', { className: 'toast glass', role: 'status' }, msg); this.wrap.append(t); setTimeout(() => t.remove(), 5000); },
  openPanel() {
    this.init();
    this.menuFor = null;
    this.dockOpen = 'panel';
    scanDom();
    scanScripts();
    this.render();
    // Sayfada o an görünen videonun kartını öne getir.
    const v = this.pageVideos().find((x) => { const r = visibleRect(x); return r.w > 60 && r.h > 60; });
    this.cards.get(v)?.scrollIntoView({ block: 'nearest' });
  },
  pageVideos: () => media().filter((v) => v.localName === 'video' && v.isConnected && (v.readyState > 0 || v.currentSrc || v.src || v.srcObject || srcItem(v))),
  /** Videoyu (ya da içinde bulunduğu iframe'i) sayfada çerçeveler. */
  highlight(el, ms) { clearTimeout(this.markTimer); this.markEl = el; if (ms) this.markTimer = setTimeout(() => this.highlight(null), ms); this.track(); },
  show(el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); this.highlight(el, 2200); },

  // ── Satır yapı taşları ──
  row(label, sub, onclick, title) { return h('button', { className: 'i', title: title || '', onclick }, h('b', {}, label), h('small', {}, sub || '')); },
  note(text, bad) { return h('div', { className: bad ? 'n bad' : 'n' }, text); },
  /** İmza değişmediyse içerik yeniden kurulmaz; açık seçim kutusu ve odak korunur. */
  fill(el, sig, build) { if (el._sig !== sig) { el._sig = sig; el.replaceChildren(...build().flat().filter(Boolean)); } },
  pick(fn) { return () => { this.closeMenus(); Promise.resolve(fn()).then((t) => { if (t?.status === 'err') this.toast(t.note); }); }; },
  links(it) {
    return [this.row(L('Bağlantıyı kopyala', 'Copy link'), '', () => { GM_setClipboard(it.url); this.toast(L('Bağlantı kopyalandı', 'Link copied')); }),
      this.row(L('yt-dlp komutunu kopyala', 'Copy yt-dlp command'), '', () => { GM_setClipboard(`yt-dlp --referer ${shellQuote(it.referer)} -- ${shellQuote(it.url)}`); this.toast(L('Komut kopyalandı', 'Command copied')); })];
  },
  /** Kalite satırları; aynı çözünürlük ve kodekten yalnızca en iyisi gösterilir. */
  options(it, v) {
    if (it.type === 'direct' || it.type === 'blob') return [this.row(L('Özgün dosya', 'Original file'), [extOf(it.url || '').toUpperCase(), fmtSize(it.size)].filter(Boolean).join(' · '), this.pick(() => download(it, settings.askWhere, v)))];
    const best = new Set();
    return it.opts.map((o, i) => {
      const [name, ...rest] = o.audioOnly ? [L('Yalnızca ses', 'Audio only'), 'M4A'] : o.label.split(' · ');
      const k = `${name}${rest[0]}`;
      if (best.has(k)) return null;
      best.add(k);
      return this.row(name, it.live ? L('canlı', 'live') : rest.join(' · '), this.pick(() => download({ ...it, opt: i }, settings.askWhere, v)));
    });
  },
  taskView(t) {
    const live = t.live, pct = t.total && !live ? Math.min(100, (t.done / t.total) * 100) : 0;
    const box = (t.box ||= h('div', {}));
    this.fill(box, [t.status, t.warn, live, t.stopped].join('|'), () => [
      h('div', { className: 'i', title: t.title }, h('b', {}, t.title), h('small', {})),
      t.active && !live && h('div', { className: 'bar' }, h('i', {})),
      h('div', { className: t.status === 'err' ? 'n bad' : 'n' }),
      t.warn && this.note(t.warn),
      t.active && !t.stopped && h('div', { className: 'act' },
        live ? h('button', { onclick: () => t.finishEarly() }, L('Bitir ve kaydet', 'Finish and save')) : t.status === 'pause' ? h('button', { onclick: () => t.resume() }, L('Devam', 'Resume')) : h('button', { onclick: () => t.pause() }, L('Duraklat', 'Pause')),
        t.status === 'pause' && t.done ? h('button', { title: L('Şu ana kadar ineni kaydet', 'Save what has downloaded so far'), onclick: () => t.finishEarly() }, L('Kaydet', 'Save')) : null,
        h('button', { onclick: () => t.cancel() }, L('İptal', 'Cancel'))),
      !t.active && h('div', { className: 'act' }, h('button', { onclick: () => { tasks.splice(tasks.indexOf(t), 1); this.render(); } }, L('Kapat', 'Close'))),
    ]);
    box.querySelector('small').textContent = pct ? L(`%${Math.floor(pct)}`, `${Math.floor(pct)}%`) : '';
    const bar = box.querySelector('.bar i');
    if (bar) bar.style.width = `${pct}%`;
    const left = t.status === 'run' && t.done > 2 && pct ? ((Date.now() - t.started) / t.done) * (t.total - t.done) / 1000 : 0;
    box.querySelector('.n').textContent = [t.status === 'pause' && !t.note ? L('Duraklatıldı', 'Paused') : '', fmtSize(t.bytes), t.status === 'run' && t.speed ? L(`${fmtSize(t.speed)}/sn`, `${fmtSize(t.speed)}/s`) : '', left > 1 ? L(`${fmtTime(left)} kaldı`, `${fmtTime(left)} left`) : '', t.note].filter(Boolean).join(' · ') || L('Hazırlanıyor…', 'Preparing…');
    return box;
  },
  settingsRows(back) {
    const num = (k, label, min, max) => h('label', { className: 'i' }, h('b', {}, label), h('input', { type: 'number', min, max, value: settings[k], onchange: (e) => { settings[k] = Math.min(max, Math.max(min, Math.round(+e.target.value) || DEFAULTS[k])); e.target.value = settings[k]; saveSettings(); } }));
    return [this.row(L('‹ Geri', '‹ Back'), '', back), num('threads', L('Paralel parça', 'Parallel segments'), 1, 16), num('mseLimitMB', L('Akış belleği (MB)', 'Stream memory (MB)'), 100, 8192),
      this.check('mse', L('Oynatıcı akışını yakala', 'Capture player stream'), L('Sayfa yenilenince geçerli olur', 'Takes effect after you reload the page')),
      this.row(L('Bu sitede kapat', 'Disable on this site'), '', () => { settings.disabled.push(HOST); saveSettings(); location.reload(); }, L('Tampermonkey menüsünden yeniden açılır', 'Turn it back on from the Tampermonkey menu'))];
  },
  check(k, label, title) { return h('label', { className: 'i', title: title || '' }, h('b', {}, label), h('input', { type: 'checkbox', checked: settings[k], onchange: (e) => { settings[k] = e.target.checked; saveSettings(); } })); },

  // ── Videonun menüsü ──
  paintMenu(menu, v) {
    const t = this.taskOf(v);
    if (t && t.status !== 'done') { this.fill(menu, `task${t.started}`, () => [this.taskView(t)]); this.taskView(t); return; }
    const go = (view) => () => { this.view = view; this.render(); };
    if (this.view === 'set') { this.fill(menu, 'set', () => this.settingsRows(go('more'))); return; }
    const it = itemOf(v), cap = mseList.find((c) => c.bytes && c.video() === v), rec = recordItems.get(v);
    const busy = [...items.values()].some((i) => !i.maybe && i.state === 'loading');
    const maybe = it ? [] : [...items.values()].filter((i) => fits(i, v));
    const now = v.videoHeight ? `${v.videoHeight}p` : '';
    if (this.view === 'more') {
      this.fill(menu, ['more', it?.key, cap?.key, maybe.length, !!rec].join('|'), () => [
        this.row(L('‹ Geri', '‹ Back'), '', go('main')),
        ...(it?.url ? this.links(it) : []),
        it && cap && isFinite(v.duration) && this.row(L('Oynatıcı akışından indir', 'Download player stream'), now, this.pick(() => grabAll(cap, v)), L('Bağlantı çalışmazsa kullan', 'Use this if the link doesn’t work')),
        cap && this.row(L('Yakalanan kısmı indir', 'Download captured part'), '', this.pick(() => download(cap, settings.askWhere, v))),
        ...maybe.flatMap((i) => [this.note(L(`Bu videoya ait olabilir: ${fileOf(i.url)}`, `Might belong to this video: ${fileOf(i.url)}`)), ...this.options(i, v)]),
        this.row(L('Ayarlar', 'Settings'), '›', go('set')),
      ]);
      return;
    }
    const auds = it?.opts ? audiosFor(it) : [];
    this.fill(menu, ['main', it?.key, it?.state, it?.size, it?.drm, cap?.key, cap?.drm, !!rec, busy, now].join('|'), () => {
      const out = [];
      if (it?.drm || cap?.drm) out.push(this.note(new DrmError().message, true));
      else if (it && (it.opts || it.type === 'direct' || it.type === 'blob')) out.push(...this.options(it, v));
      else if (busy) out.push(this.note(L('Kaliteler okunuyor…', 'Loading qualities…')));
      else if (cap) out.push(isFinite(v.duration) ? this.row(L('Şu anki kalite', 'Current quality'), now, this.pick(() => grabAll(cap, v)), L('Kaliteyi değiştirmek için önce oynatıcıdan seç', 'To change the quality, choose it in the player first')) : this.row(L('Yakalanan kısmı indir', 'Download captured part'), now, this.pick(() => download(cap, settings.askWhere, v))));
      else if (rec) out.push(this.row(L('Kaydı başlat', 'Start recording'), L('gerçek zamanlı', 'real time'), this.pick(() => download(rec, settings.askWhere, v))));
      else out.push(this.note(L('Video henüz yüklenmedi. Oynatınca seçenekler burada çıkar.', 'The video hasn’t loaded yet. Play it to see the options here.')));
      if (auds.length > 1) out.push(h('div', { className: 'i' }, h('select', { ariaLabel: L('Ses izi', 'Audio track'), onchange: (e) => { it.aud = +e.target.value; } }, auds.map((a, i) => h('option', { value: i, selected: i === it.aud }, L(`Ses: ${a.name}`, `Audio: ${a.name}`))))));
      out.push(h('hr', {}), this.check('askWhere', L('Kayıt yerini sor', 'Ask where to save'), L('Doğrudan diske yazar; 1–2 GB üstü videolar için önerilir', 'Writes straight to disk. Recommended for videos over 1–2 GB')), this.row(L('Diğer', 'More'), '›', go('more')));
      return out;
    });
  },
  /** Köşe menüsü: süren indirmeler ya da eşleşmeyen bağlantılar */
  paintDock() {
    const list = tasks.filter((t) => t.active || t.status === 'err');
    if (this.dockOpen === 'tasks' && !list.length) this.dockOpen = null;
    const act = list.filter((t) => t.active), sized = act.filter((t) => t.total && !t.live);
    this.dock.hidden = !this.dockOpen && (!IS_TOP || !list.length);
    this.dock.lastChild.hidden = !IS_TOP || !list.length;
    this.dockMenu.className = this.dockOpen === 'panel' ? 'menu panel glass' : 'menu glass';
    this.dockMenu.style.bottom = this.dock.lastChild.hidden ? '0' : '';
    this.dock.className = `dock ${act.length && !sized.length ? 'busy spin' : 'busy'}`;
    setRing(this.dockGo, sized.length ? sized.reduce((s, t) => s + t.done / t.total, 0) / sized.length : 0.25);
    this.dockMenu.hidden = !this.dockOpen;
    if (this.dockOpen === 'tasks') { this.fill(this.dockMenu, `t${list.map((t) => t.started + t.title)}`, () => list.map((t) => this.taskView(t))); list.forEach((t) => this.taskView(t)); }
    if (this.dockOpen === 'panel') this.paintPanel(list);
  },
  // ── Panel: sayfadaki videolar, sayfadaki sırayla ──
  paintPanel(running) {
    this.resolveNew();
    const vids = this.pageVideos(), linked = new Set(vids.map(itemOf).filter(Boolean));
    const rest = [...items.values()].filter((i) => !linked.has(i)).sort((a, b) => !!a.maybe - !!b.maybe || b.at - a.at).slice(0, 40);
    const loose = running.filter((t) => !vids.includes(t.el?.deref()));
    const sig = (i) => i.key + i.state + (i.size || '') + (i.duration || '');
    if (!this.top) this.top = h('div', { className: 'top' }, h('b', {}), h('button', { title: L('Kapat', 'Close'), ariaLabel: L('Kapat', 'Close'), onclick: () => { this.dockOpen = this.panelFor = null; this.highlight(null); this.render(); } }, '✕'));
    this.top.firstChild.textContent = vids.length ? L(`${vids.length} video`, `${vids.length} ${vids.length === 1 ? 'video' : 'videos'}`) : L('Video Yakalayıcı', 'Video Downloader');
    const cards = vids.map((v) => this.card(v));
    const nodes = [this.top, ...loose.map((t) => this.taskView(t)), ...cards];
    this.restEl ||= h('div', {});
    this.fill(this.restEl, rest.map(sig).join() + vids.length, () => [
      vids.length || rest.length ? null : this.note(L('Henüz video bulunamadı. Videoyu oynatınca burada görünür.', 'No videos found yet. Play one and it will appear here.')),
      rest.length && this.note(vids.length ? L('Bir videoyla eşleşmeyen bağlantılar', 'Links not matched to a video') : L('Bulunan bağlantılar', 'Links found')),
      ...rest.map((i) => this.linkRow(i)),
    ]);
    nodes.push(this.restEl);
    const m = this.dockMenu;
    m._sig = null;
    if (m.childNodes.length !== nodes.length || nodes.some((n, i) => m.childNodes[i] !== n)) m.replaceChildren(...nodes);
  },
  linkRow(i) {
    const kind = i.type === 'direct' ? extOf(i.url).toUpperCase() : i.type.toUpperCase();
    const row = this.row(i.url ? fileOf(i.url) : L('Bellekteki video', 'Video in memory'), i.state === 'err' ? L('açılamadı', 'couldn’t open') : [i.frame, kind, i.duration ? fmtTime(i.duration) : fmtSize(i.size)].filter(Boolean).join(' · '), this.pick(() => download(i, settings.askWhere, null)), i.url);
    // Gömülü oynatıcıdaki video: üstüne gelince iframe çerçevelenir.
    const frame = i.win && [...document.querySelectorAll('iframe')].find((f) => f.contentWindow === i.win);
    if (frame) { row.onpointerenter = () => this.highlight(frame); row.onpointerleave = () => this.highlight(null); }
    return row;
  },
  card(v) {
    let c = this.cards.get(v);
    if (!c) {
      const thumb = h('button', { className: 'th', title: L('Sayfada göster', 'Show on page'), ariaLabel: L('Sayfada göster', 'Show on page'), onclick: () => this.show(v) });
      const go = h('button', { className: 'go', onclick: () => { const t = this.taskOf(v); if (t && !t.live && t.active) this.expand(v); else this.pinClick(v); } });
      const more = h('button', { className: 'more', title: L('Kalite ve seçenekler', 'Quality and options'), ariaLabel: L('Kalite ve seçenekler', 'Quality and options'), ariaExpanded: 'false', onclick: () => this.expand(v) }, icon('chev'));
      const text = h('div', {}, h('div', { className: 'name' }), h('div', { className: 'meta' })), sub = h('div', { className: 'sub', hidden: true });
      c = h('div', { className: 'card', onpointerenter: () => this.highlight(v), onpointerleave: () => this.highlight(null) }, thumb, text, h('div', { className: 'cap' }, go, more), sub);
      Object.assign(c, { thumb, go, more, sub });
      this.cards.set(v, c);
    }
    this.paintThumb(c.thumb, v);
    this.paintGo(c, v, 'card');
    c.classList.toggle('cur', this.hoverEl === v);
    const t = this.taskOf(v), it = itemOf(v);
    const set = (q, x) => { const e = c.querySelector(q); if (e.textContent !== x) e.textContent = x; };
    set('.name', v.getAttribute('aria-label') || v.title || (it?.page === '' ? it.title : '') || document.title || 'Video');
    set('.meta', t?.active ? [t.total && !t.live ? L(`%${Math.floor((t.done / t.total) * 100)}`, `${Math.floor((t.done / t.total) * 100)}%`) : '', t.status === 'pause' ? L('Duraklatıldı', 'Paused') : t.speed ? L(`${fmtSize(t.speed)}/sn`, `${fmtSize(t.speed)}/s`) : L('Hazırlanıyor…', 'Preparing…')].filter(Boolean).join(' · ')
      : [v.videoHeight ? `${v.videoHeight}p` : '', it ? (it.type === 'direct' ? extOf(it.url).toUpperCase() : it.type.toUpperCase()) : '', fmtSize(it?.size)].filter(Boolean).join(' · '));
    const open = this.panelFor === v;
    c.sub.hidden = !open;
    c.more.ariaExpanded = String(open);
    if (open) this.paintMenu(c.sub, v);
    return c;
  },
  expand(v) { this.panelFor = this.panelFor === v ? null : v; this.menuFor = null; this.view = 'main'; this.render(); },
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
      const r = visibleRect(v), now = Date.now();
      if (!b._at || now - b._at > (r.w > 0 && r.h > 0 ? 900 : 3000)) {
        b._at = now;
        const H = Math.round((192 * v.videoHeight) / v.videoWidth);
        if (b.pic.width !== 192 || b.pic.height !== H) { b.pic.width = 192; b.pic.height = H; }
        try { b.pic.getContext('2d').drawImage(v, 0, 0, 192, H); } catch { /* kare hazır değil */ }
      }
    }
    const d = isFinite(v.duration) ? fmtTime(v.duration) : v.duration ? L('canlı', 'live') : '';
    b.lastChild.hidden = !d;
    if (b.lastChild.textContent !== d) b.lastChild.textContent = d;
  },
  render() { if (!this.ready) return; this.paintDock(); this.track(); },

  // ── Videonun üstündeki düğme ──
  hover(e) {
    if (!this.ready) return;
    clearTimeout(this.ovTimer);
    if (e.target === this.host) return; // düğme veya menü üstünde: açık kalsın
    this.ovTimer = setTimeout(() => { this.hoverEl = null; this.track(); }, 3000);
    const hit = media().filter((x) => { if (x.localName !== 'video') return false; const r = x.getBoundingClientRect(); return r.width > 140 && r.height > 78 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
    this.hoverEl = hit.find((x) => !x.paused) || hit[0] || null; // üst üste videolarda oynayan önceliklidir
    this.track();
  },
  taskOf: (v) => tasks.find((t) => t.el?.deref() === v && (t.active || (t.status !== 'cancel' && Date.now() - t.endedAt < 4000))),
  makePin(v) {
    const go = h('button', { className: 'go', onclick: (e) => { e.stopPropagation(); this.pinClick(v); } });
    const more = h('button', { className: 'more', title: L('Kalite ve seçenekler', 'Quality and options'), ariaLabel: L('Kalite ve seçenekler', 'Quality and options'), ariaExpanded: 'false', onclick: (e) => { e.stopPropagation(); this.toggleMenu(v); } }, icon('chev'));
    const p = h('div', { className: 'pin' }, h('div', { className: 'cap glass' }, go, more), h('div', { className: 'menu glass', hidden: true }));
    p.go = go; p.more = more; p.menu = p.lastChild;
    this.wrap.append(p);
    return p;
  },
  resolveNew() { [...items.values()].filter((i) => !i.maybe && i.state === 'new').slice(0, 20).forEach(resolveItem); },
  toggleMenu(v) {
    this.menuFor = this.menuFor === v ? null : v;
    this.dockOpen = this.dockOpen === 'tasks' ? null : this.dockOpen;
    this.panelFor = null;
    this.view = 'main';
    if (this.menuFor) { scanDom(); this.resolveNew(); }
    this.render();
  },
  /** Görünen düğmeleri her karede videoya sabitler. */
  track() {
    if (!this.ready || this.raf) return;
    const step = () => {
      this.raf = 0;
      const want = new Set([this.hoverEl, this.menuFor, ...this.waiting].filter(Boolean));
      for (const t of tasks) { const v = t.el?.deref(); if (v && v.localName === 'video' && this.taskOf(v)) want.add(v); }
      for (const v of want) if (!v.isConnected) want.delete(v);
      if (this.menuFor && !want.has(this.menuFor)) this.menuFor = null;
      for (const [v, b] of this.pins) if (!want.has(v)) { b.remove(); this.pins.delete(v); }
      for (const v of want) {
        let b = this.pins.get(v);
        if (!b) this.pins.set(v, (b = this.makePin(v)));
        this.paintGo(b, v, 'pin');
        const r = visibleRect(v);
        b.hidden = !!document.fullscreenElement || r.w < 60 || r.h < 40;
        if (b.hidden) continue;
        const open = this.menuFor === v;
        b.menu.hidden = !open;
        b.more.ariaExpanded = String(open);
        placeAt(b, r.right - b.offsetWidth - 10, r.top + 10);
        if (open) {
          this.paintMenu(b.menu, v);
          const below = innerHeight - r.top - 62, up = below < 170 && r.top > below;
          b.menu.className = `menu glass${up ? ' up' : ''}`;
          b.menu.style.maxHeight = `${Math.min(320, up ? r.top : below)}px`;
        }
      }
      this.mark.hidden = !this.markEl?.isConnected;
      if (!this.mark.hidden) { const m = this.markEl.getBoundingClientRect(); this.mark.style.width = `${m.width}px`; this.mark.style.height = `${m.height}px`; placeAt(this.mark, m.left, m.top); }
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
        idle: ['', 'down', L('Videoyu indir', 'Download video')], wait: ['busy spin', 'down', L('Hazırlanıyor', 'Preparing')], run: ['busy', 'down', L('İniyor — ayrıntı için tıkla', 'Downloading. Click for details')],
        live: ['busy spin', 'stop', L('Kaydediliyor — bitirmek için tıkla', 'Recording. Click to finish')], pause: ['bad', 'bad', L('Duraklatıldı — ayrıntı için tıkla', 'Paused. Click for details')], done: ['ok', 'ok', L('İndirildi', 'Downloaded')], err: ['bad', 'bad', L('İndirilemedi — ayrıntı için tıkla', 'Download failed. Click for details')],
      }[st];
      b.className = `${base} ${cls}`;
      b.go.title = b.go.ariaLabel = tip;
      b.go.replaceChildren(icon(ic), ...(cls.startsWith('busy') ? [ring()] : []));
      if (st === 'wait' || st === 'live') setRing(b.go, 0.25);
    }
    if (st === 'run') setRing(b.go, t.total ? t.done / t.total : 0);
  },
  async pinClick(v) {
    if (this.waiting.has(v)) return;
    const t = this.taskOf(v);
    if (t?.active && t.live) { t.finishEarly(); return; }
    if (t?.status === 'done') return; // çift tıklamada ikinci kopyayı indirme
    if (t) { if (this.dockOpen === 'panel') this.expand(v); else this.toggleMenu(v); return; }
    this.menuFor = this.panelFor = null;
    this.waiting.add(v);
    this.track();
    const before = tasks[0];
    const run = quickDownload(v);
    // Görev açılınca bekleme halkasını ilerleme halkasına bırak.
    while (tasks[0] === before && await Promise.race([run.then(() => false, () => false), sleep(100).then(() => true)]));
    this.waiting.delete(v);
    const end = await run;
    if (end?.status === 'err') this.toast(end.note);
  },
};

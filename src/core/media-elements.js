/** Zayıf başvurulu küme: sayfanın bıraktığı öğeler bellekte tutulmaz. */
class WeakRefSet {
  constructor() {
    this.refs = new Set();
    this.known = new WeakSet();
  }
  add(x) {
    if (!this.known.has(x)) {
      this.known.add(x);
      this.refs.add(new WeakRef(x));
    }
  }
  values() {
    const out = [];
    for (const ref of this.refs) {
      const x = ref.deref();
      if (x) out.push(x);
      else this.refs.delete(ref);
    }
    return out;
  }
}
export const shadowRoots = new WeakRefSet();
export const extraMedia = new WeakRefSet(); // DOM'a eklenmeden oynatılan öğeler
/** Tarayıcının şifreli (DRM) içerik bildirdiği öğeler */
export const encrypted = new WeakSet();
export const media = () => [
  ...new Set(
    [document, ...shadowRoots.values().filter((r) => r.host.isConnected)]
      .flatMap((r) => [...r.querySelectorAll('video,audio')])
      .concat(extraMedia.values()),
  ),
];

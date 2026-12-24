// The modules read a few page globals while loading; provide the minimum for Node.
const gm = new Map();
Object.assign(globalThis, {
  window: globalThis,
  top: globalThis,
  location: new URL('https://page.example/watch'),
  document: { baseURI: 'https://page.example/watch', querySelectorAll: () => [] },
  open: () => null,
  GM_getValue: (k, d) => gm.get(k) ?? d,
  GM_setValue: (k, v) => gm.set(k, structuredClone(v)),
});

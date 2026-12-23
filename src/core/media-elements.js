export const shadowRoots = new Set();
const roots = () => { const out = [document]; for (const w of shadowRoots) { const r = w.deref(); if (!r) shadowRoots.delete(w); else if (r.host.isConnected) out.push(r); } return out; };
export const extraMedia = new Set(); // DOM'a eklenmeden oynatılan öğeler
export const media = () => [...new Set([...roots().flatMap((r) => [...r.querySelectorAll('video,audio')]), ...extraMedia])];

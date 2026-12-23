export const u16 = (n) => [(n >>> 8) & 255, n & 255];
export const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const u64 = (n) => [...u32(Math.floor(n / 4294967296)), ...u32(n % 4294967296)];
export const str = (s) => [...s].map((c) => c.charCodeAt(0));
export const rd16 = (b, o) => (b[o] << 8) | b[o + 1];
export const rd32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
export const rd64 = (b, o) => rd32(b, o) * 4294967296 + rd32(b, o + 4);
export const tag4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
export const cat = (parts) => {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  n = 0;
  for (const p of parts) {
    out.set(p, n);
    n += p.length;
  }
  return out;
};
export const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
export const box = (type, ...parts) => {
  const body = cat(parts);
  return cat([u32(body.length + 8), str(type), body]);
};
export const zeros = (n) => new Uint8Array(n);

// MP4 içinde altyazı (wvtt, stpp) üretir; ffmpeg bunları parçalı MP4'e yazamıyor.
import { box, cat, str, u32, zeros } from '../src/core/bytes.js';

const utf8 = (s) => new TextEncoder().encode(s);
export function subInit(codec, handler) {
  const entry = box(codec, zeros(8));
  const mdia = box(
    'mdia',
    box('mdhd', zeros(12), u32(1000), zeros(8)),
    box('hdlr', zeros(8), str(handler), zeros(13)),
    box('minf', box('stbl', box('stsd', zeros(4), u32(1), entry))),
  );
  return cat([box('ftyp', str('iso6'), zeros(4)), box('moov', box('trak', box('tkhd', zeros(12), u32(1), zeros(68)), mdia))]);
}
/** samples: [süre (ms), gövde baytları] */
export function subSegment(t, samples) {
  const data = cat(samples.map((s) => s[1]));
  const make = (off) =>
    box(
      'moof',
      box('mfhd', zeros(4), u32(1)),
      box(
        'traf',
        box('tfhd', u32(0x20000), u32(1)),
        box('tfdt', zeros(4), u32(t)),
        box('trun', u32(0x301), u32(samples.length), u32(off), ...samples.flatMap(([d, b]) => [u32(d), u32(b.length)])),
      ),
    );
  return cat([make(make(0).length + 8), box('mdat', data)]);
}
export const vttc = (text) => box('vttc', box('payl', utf8(text)));
export const vtte = () => box('vtte');
export const ttml = (body, attrs = '') =>
  `<?xml version="1.0" encoding="UTF-8"?><tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ${attrs}><body><div>${body}</div></body></tt>`;
export const ttmlBytes = (body) => utf8(ttml(body));

import { rd32, tag4 } from '../core/bytes.js';
import { AacDemuxer } from './aac.js';
import { Mp4Demuxer } from './mp4-demuxer.js';
import { TsDemuxer, tsStart } from './ts.js';
import { WebmDemuxer } from './webm.js';

/** İlk baytlardan kapsayıcı türünü bulur. */
export function sniff(b) {
  if (/^(ftyp|styp|moof|moov|sidx|emsg|free|prft)$/.test(tag4(b, 4))) return 'mp4';
  if (rd32(b, 0) === 0x1a45dfa3 || rd32(b, 0) === 0x1f43b675) return 'webm';
  let p = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) p = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
  if (b[p] === 0xff && (b[p + 1] & 0xe0) === 0xe0 && b[p + 1] !== 0xff) return (b[p + 1] & 0xf6) === 0xf0 ? 'aac' : 'mp3';
  return tsStart(b) >= 0 ? 'ts' : null;
}
export const makeDemuxer = (type) =>
  (
    ({ mp4: () => new Mp4Demuxer(), webm: () => new WebmDemuxer(), ts: () => new TsDemuxer(), aac: () => new AacDemuxer() })[type] ||
    (() => null)
  )();

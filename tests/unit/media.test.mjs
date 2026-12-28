import test from 'node:test';
import assert from 'node:assert/strict';
import { parseM3U8 } from '../../src/manifest/m3u8.js';
import { makeDemuxer, sniff } from '../../src/media/index.js';
import { Mp4Writer, packLang, textSamples } from '../../src/media/mp4-writer.js';
import { box, cat, str, u32, zeros } from '../../src/core/bytes.js';

const base = 'https://cdn.example/a/index.m3u8';
test('master playlist: variants are sorted, URLs absolute', () => {
  const p = parseM3U8(
    '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="TR, stereo",DEFAULT=YES,URI="tr.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO="a"\nl.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1920x1080,AUDIO="a"\n/h.m3u8\n',
    base,
  );
  assert.deepEqual(
    p.variants.map((v) => [v.h, v.url]),
    [
      [1080, 'https://cdn.example/h.m3u8'],
      [360, 'https://cdn.example/a/l.m3u8'],
    ],
  );
  assert.equal(p.audios[0].name, 'TR, stereo');
});
test('at the same height, the higher frame rate comes first', () => {
  const p = parseM3U8(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=1280x720,FRAME-RATE=30\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=8,RESOLUTION=1280x720,FRAME-RATE=60\nb.m3u8\n',
    base,
  );
  assert.deepEqual(
    p.variants.map((v) => v.fps),
    [60, 30],
  );
});
test('media playlist: byte ranges, gaps, keys, discontinuities', () => {
  const p = parseM3U8(
    '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\n#EXT-X-BYTERANGE:100@0\nx.ts\n#EXTINF:4,\n#EXT-X-BYTERANGE:50\nx.ts\n#EXT-X-DISCONTINUITY\n#EXT-X-KEY:METHOD=NONE\n#EXT-X-GAP\n#EXTINF:4,\ngap.ts\n#EXTINF:2,\ny.ts\n#EXT-X-ENDLIST',
    base,
  );
  assert.deepEqual(
    p.segs.map((s) => [s.seq, s.range, s.grp, !!s.key]),
    [
      [5, [0, 99], 0, true],
      [6, [100, 149], 0, true],
      [8, null, 1, false],
    ],
  );
  assert.equal(p.duration, 14);
  assert.equal(p.live, false);
});
test('SAMPLE-AES and Widevine are treated as DRM', () => {
  for (const k of [
    'METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"',
    'METHOD=SAMPLE-AES-CTR,URI="data:x",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"',
  ])
    assert.ok(parseM3U8(`#EXTM3U\n#EXT-X-KEY:${k}\n#EXTINF:4,\na.ts`, base).drm);
});
test('sniff recognises containers and rejects HTML', () => {
  assert.equal(sniff(box('ftyp', str('isom'))), 'mp4');
  assert.equal(sniff(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])), 'webm');
  assert.equal(sniff(new Uint8Array(str('<!doctype html><title>login</title>'))), null);
});
test('a huge sample count in a corrupt fragment fails fast', () => {
  const moof = box('moof', box('traf', box('tfhd', u32(0), u32(1)), box('trun', u32(0), u32(0xffffffff))));
  assert.throws(() => makeDemuxer('mp4').push(moof));
});
test('demuxers survive random input', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) & 255;
  for (const type of ['mp4', 'webm', 'ts', 'aac'])
    for (let i = 0; i < 200; i++) {
      const d = makeDemuxer(type),
        b = Uint8Array.from({ length: 1200 }, rnd);
      if (type === 'ts') for (let p = 0; p < b.length; p += 188) b[p] = 0x47;
      const t = Date.now();
      try {
        d.push(b);
        d.flush();
      } catch (e) {
        assert.ok(e instanceof Error);
      }
      assert.ok(Date.now() - t < 500, type);
    }
});
test('Mp4Writer: a re-fetched range replaces the old samples', async () => {
  const chunks = [];
  const sink = {
    pos: 0,
    async write(b) {
      chunks.push(b.slice());
      this.pos += b.length;
    },
    async patch() {},
  };
  const w = new Mp4Writer(sink),
    entry = box('avc1', zeros(80));
  const info = { kind: 'video', timescale: 1000, entries: [entry] };
  const batch = (from, size) => ({
    data: zeros(size * 4),
    runs: [{ info, samples: [0, 1, 2, 3].map((i) => ({ t: (from + i) * 40, d: 40, c: 0, s: size, k: i === 0, o: i * size })) }],
  });
  await w.begin();
  await w.addBatch('v', batch(0, 10));
  await w.addBatch('v', batch(4, 10));
  await w.addBatch('v', batch(4, 20));
  const { tracks, duration } = await w.finish();
  assert.deepEqual(
    tracks[0].samples.map((s) => s.s),
    [10, 10, 10, 10, 20, 20, 20, 20],
  );
  assert.equal(duration, 0.32);
  assert.ok(cat(chunks).length > 0);
});

test('embedded subtitles: gaps are filled, overlaps are merged, tags are dropped', () => {
  const c = (start, end, text) => ({ start, end, text });
  assert.deepEqual(
    textSamples([c(1, 3, '<i>a</i>'), c(2, 4, 'b'), c(-1, 0.5, 'z'), c(9, 12, 'son'), c(20, 21, 'x')], 10000).map((s) => [
      s.t,
      s.d,
      s.text,
    ]),
    [
      [0, 500, 'z'],
      [500, 500, ''],
      [1000, 1000, 'a'],
      [2000, 1000, 'a\nb'],
      [3000, 1000, 'b'],
      [4000, 5000, ''],
      [9000, 1000, 'son'],
    ],
  );
  assert.deepEqual(['en', 'pt-BR', 'tur', '', 'xx'].map(packLang), [0x15c7, 0x41f2, 0x52b2, 0x55c4, 0x55c4]);
});

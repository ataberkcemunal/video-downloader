import test from 'node:test';
import assert from 'node:assert/strict';
import { parseM3U8 } from '../../src/manifest/m3u8.js';
import { CueReader, decodeText, isSubtitle, joinCues, parseText, toSrt, wrapTicks } from '../../src/media/cues.js';
import { addSub, langOf, scanSubs, sniffSub, subLabel, subsFor } from '../../src/subtitles.js';
import { subInit, subSegment, vttc, vtte } from '../pack-subs.mjs';

const video = { duration: 20, querySelectorAll: () => [] };
test('WebVTT becomes SRT: tags, entities, notes and settings', () => {
  const { cues } = parseText(
    '\uFEFFWEBVTT\r\n\r\nNOTE a --> b\r\n\r\nSTYLE\r\n::cue{}\r\n\r\nid\r\n00:01.500 --> 00:02.000 align:start\r\n<v Ali><i.x>Merhaba</i> &amp; <00:01.700>selam</v>\r\nikinci\r\n\r\n01:00:00.000 --> 01:00:01.000\r\n&lt;b&#39;\r\n',
  );
  assert.equal(toSrt(cues), "1\n00:00:01,500 --> 00:00:02,000\n<i>Merhaba</i> & selam\nikinci\n\n2\n01:00:00,000 --> 01:00:01,000\n<b'\n");
});
test('SRT input survives a round trip', () => {
  const srt = '1\n00:00:02,000 --> 00:00:03,040\nMerhaba\nsatır\n\n2\n00:59:59,999 --> 01:00:00,001\nx\n';
  assert.equal(toSrt(parseText(srt).cues), srt);
});
test('cues split across segments are joined; separate repeats are kept', () => {
  const c = (start, end, text) => ({ start, end, text });
  assert.deepEqual(joinCues([c(4, 5, 'a'), c(2, 4, 'a'), c(2, 4, 'a'), c(9, 10, 'a')]), [c(2, 5, 'a'), c(9, 10, 'a')]);
});
test('HLS timestamp map and 33-bit clock wrap', () => {
  const { map } = parseText('WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:01.000,MPEGTS:900000\n\n00:01.000 --> 00:02.000\na\n');
  assert.deepEqual(map, { mpegts: 900000, local: 1 });
  assert.equal(wrapTicks(90000 - (2 ** 33 - 90000)), 180000);
});
test('wvtt samples inside fragmented MP4', () => {
  const r = new CueReader('');
  const init = subInit('wvtt', 'text');
  const a = r.read(subSegment(1000, [[1000, vtte()], [500, vttc('A &amp; B')]]), init).cues; // prettier-ignore
  const b = r.read(subSegment(4000, [[250, vttc('C')]]), init).cues;
  assert.deepEqual(
    [...a, ...b],
    [
      { start: 2, end: 2.5, text: 'A & B' },
      { start: 4, end: 4.25, text: 'C' },
    ],
  );
});
test('legacy encodings', () => {
  assert.equal(decodeText(new Uint8Array([0xfe, 0xfd, 0xf0]), 'tr'), 'şığ');
  assert.equal(decodeText(new TextEncoder().encode('şığ'), 'tr'), 'şığ');
});
test('subtitle detection', () => {
  assert.ok(isSubtitle('WEBVTT\n') && isSubtitle('1\r\n00:00:01,000 --> 00:00:02,000\r\na') && isSubtitle('<?xml?><tt:tt xmlns:tt="">'));
  assert.ok(!isSubtitle('<html><title>x</title>') && !isSubtitle('{"a":1}'));
});
test('language from the address', () => {
  assert.deepEqual(
    ['https://a/film.tr.vtt', 'https://a/s/en-US.srt', 'https://a/x?lang=de', 'https://a/film.vtt', 'https://a/%E0.vtt'].map(langOf),
    ['tr', 'en-US', 'de', '', ''],
  );
});
test('labels', () => {
  assert.equal(subLabel({ lang: 'tr', name: '' }), 'Turkish');
  assert.equal(subLabel({ lang: 'en', name: 'English (CC)', forced: false }), 'English (CC)');
  assert.equal(subLabel({ lang: 'en', name: 'English', forced: true }), 'English (forced)');
});
test('HLS subtitles are listed once per language', () => {
  const m = (g, n, l, x = '') => `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="${g}",NAME="${n}",LANGUAGE="${l}",URI="${g}/${l}.m3u8"${x}\n`;
  const p = parseM3U8(
    `#EXTM3U\n${m('a', 'Türkçe', 'tr')}${m('b', 'Türkçe', 'tr')}${m('a', 'Türkçe', 'tr', ',FORCED=YES')}#EXT-X-STREAM-INF:BANDWIDTH=1\nl.m3u8\n`,
    'https://c.example/i.m3u8',
  );
  assert.deepEqual(
    p.subs.map((s) => [s.url, s.lang, s.forced]),
    [
      ['https://c.example/a/tr.m3u8', 'tr', false],
      ['https://c.example/a/tr.m3u8', 'tr', true],
    ],
  );
});
test('files in player settings: names, thumbnails and segments', () => {
  scanSubs(
    'x={tracks:[{file:"/s/1.vtt",label:"T\\u00fcrk\\u00e7e",kind:"captions"},{"file":"https://c.example/b.srt","srclang":"en"},{file:"/t.vtt",kind:"thumbnails"}]}',
  );
  sniffSub('https://c.example/map.vtt', 'WEBVTT\n\n00:01.000 --> 00:02.000\nsprite.jpg#xywh=0,0,1,1\n');
  for (let i = 0; i < 4; i++) sniffSub(`https://c.example/seg${i}.vtt`, `WEBVTT\n\n00:0${i}.000 --> 00:0${i}.500\na\n`);
  const names = (x) => x.map((s) => [s.url, s.name, s.lang]).sort();
  const want = [
    ['https://c.example/b.srt', '', 'en'],
    ['https://page.example/s/1.vtt', 'Türkçe', ''],
  ];
  assert.deepEqual(names(subsFor(null, video, true).sure), want);
  const many = subsFor(null, video, false);
  assert.deepEqual([many.sure, names(many.maybe)], [[], want]);
  addSub({ url: 'javascript:alert(1)' });
  assert.equal(subsFor(null, video, true).sure.length, 2);
  assert.equal(subsFor({ subs: [{ key: 'k', lang: 'tr' }] }, video, true).sure.length, 1);
  assert.equal(subsFor({ live: true, subs: [{ key: 'k' }] }, video, true).sure.length, 0);
});

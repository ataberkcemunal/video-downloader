// ADTS dosyasını, başında ID3 zaman damgası olan HLS "packed audio" parçalarına böler.
import fs from 'node:fs';
const dir = process.argv[2],
  b = fs.readFileSync(`${dir}/full.adts`),
  PER = 188;
const frames = [];
for (let p = 0; p + 7 < b.length;) {
  const n = ((b[p + 3] & 3) << 11) | (b[p + 4] << 3) | (b[p + 5] >> 5);
  frames.push(b.subarray(p, p + n));
  p += n;
}
let m3u = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:5\n#EXT-X-PLAYLIST-TYPE:VOD\n';
for (let i = 0, k = 0; i < frames.length; i += PER, k++) {
  const part = frames.slice(i, i + PER),
    ts = Buffer.alloc(8);
  ts.writeBigUInt64BE(BigInt(Math.round(1.458667 * 90000 + (i * 1024 * 90000) / 48000))); // aynı kaynağın TS ses başlangıcı
  const body = Buffer.concat([Buffer.from('com.apple.streaming.transportStreamTimestamp\0'), ts]);
  const id3 = Buffer.concat([
    Buffer.from('ID3\x04\0\0'),
    Buffer.from([0, 0, 0, body.length + 10]),
    Buffer.from('PRIV'),
    Buffer.from([0, 0, 0, body.length, 0, 0]),
    body,
  ]);
  fs.writeFileSync(`${dir}/s${k}.aac`, Buffer.concat([id3, ...part]));
  m3u += `#EXTINF:${((part.length * 1024) / 48000).toFixed(6)},\ns${k}.aac\n`;
}
fs.writeFileSync(`${dir}/a.m3u8`, `${m3u}#EXT-X-ENDLIST\n`);

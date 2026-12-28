import { zeros } from './bytes.js';
import { L, W, nativeCreateURL, nativeRevokeURL } from './env.js';

// Bellek hedefi: parçaları Blob'a çevirir; Chrome büyük Blob'ları diske taşır.
export class BlobSink {
  constructor() {
    this.head = null;
    this.blobs = [];
    this.pend = [];
    this.pendSize = 0;
    this.pos = 0;
  }
  async write(u8) {
    if (!this.head) this.head = u8.slice();
    else {
      this.pend.push(u8);
      this.pendSize += u8.length;
      if (this.pendSize > 16 << 20) this.flush();
    }
    this.pos += u8.length;
  }
  flush() {
    if (this.pend.length) this.blobs.push(new Blob(this.pend));
    this.pend = [];
    this.pendSize = 0;
  }
  async patch(pos, u8) {
    this.head.set(u8, pos);
  } // Yalnızca ilk yazılan blok yamanır.
  async close(name, mime) {
    this.flush();
    saveBlob(new Blob([this.head || zeros(0), ...this.blobs], { type: mime }), name);
  }
  /** O ana kadar yazılanın kopyasını beklemeden indirir; yazma sürebilir. */
  saveCopy(name, tail = null) {
    if (!this.head) return;
    const head = this.head.slice();
    if (tail) head.set(tail.patch, tail.at);
    saveBlob(new Blob([head, ...this.blobs, ...this.pend, ...(tail ? [tail.moov] : [])], { type: mimeOf(name.split('.').pop()) }), name);
  }
  async abort() {
    this.head = null;
    this.blobs = [];
    this.pend = [];
  }
}
// Disk hedefi: kullanıcının seçtiği dosyaya akıtır, bellek kullanmaz.
export class FileSink {
  w = null;
  /** Yarım kalan indirmenin boş dosyasını siler */
  drop = async () => {};
  pos = 0;
  static async pick(name) {
    const ext = name.split('.').pop();
    const handle = await W.showSaveFilePicker({
      suggestedName: name,
      types: [{ description: L('Medya', 'Media'), accept: { [mimeOf(ext)]: [`.${ext}`] } }],
    });
    const s = new FileSink();
    s.w = await handle.createWritable();
    return s;
  }
  /** Seçilen klasöre yazar; aynı adlı dosyanın üstüne yazmaz, adı numaralar. */
  static async into(dir, name) {
    const [, base, ext] = /^(.*?)(\.[^.]+)?$/.exec(name);
    let free = name;
    for (let i = 1; ; i++) {
      try {
        await dir.getFileHandle(free);
      } catch (e) {
        if (e.name === 'NotFoundError') break;
        if (e.name !== 'TypeMismatchError') throw e; // aynı adlı klasör değilse izin sorunudur
      }
      free = `${base} (${i})${ext || ''}`;
    }
    const s = new FileSink();
    s.w = await (await dir.getFileHandle(free, { create: true })).createWritable();
    s.drop = () => dir.removeEntry(free);
    return s;
  }
  async write(u8) {
    await this.w.write(u8);
    this.pos += u8.length;
  }
  async patch(pos, u8) {
    await this.w.write({ type: 'write', position: pos, data: u8 });
  }
  async close() {
    await this.w.close();
  }
  async abort() {
    try {
      await this.w.abort();
      await this.drop();
    } catch {
      /* zaten kapalı */
    }
  }
}
const MIMES = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  ts: 'video/mp2t',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  flv: 'video/x-flv',
  mpg: 'video/mpeg',
  '3gp': 'video/3gpp',
  wav: 'audio/wav',
  flac: 'audio/flac',
  srt: 'application/x-subrip',
};
export const mimeOf = (ext) => MIMES[ext] || 'application/octet-stream';
/** Sunucuların kullandığı standart dışı adlar */
const ALIASES = {
  'video/x-m4v': 'video/mp4',
  'application/mp4': 'video/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/x-flac': 'audio/flac',
  'application/ogg': 'audio/ogg',
};
export const extOfMime = (mime = '') => {
  const name = mime.split(';')[0].trim().toLowerCase(),
    m = ALIASES[name] || name;
  return Object.keys(MIMES).find((k) => MIMES[k] === m) || '';
};
/** MP4'e çevrilemeyen akış özgün biçimiyle yazıldığında gösterilen uyarı */
export const rawWarning = (files) =>
  files > 1
    ? L(
        'Kodek birleştirmeye uygun değil; ses ve görüntü ayrı dosyalara kaydedildi.',
        'This codec can’t be merged, so audio and video were saved as separate files.',
      )
    : L(
        'Kodek MP4’e çevrilemedi; özgün biçimiyle kaydedildi (VLC ile açılır).',
        'This codec can’t be converted to MP4, so the original format was saved (opens in VLC).',
      );
/** Uzun canlı kayıt yarıda hata verdiğinde, yazılan bölüm saklanırken gösterilen uyarı */
export const cutWarning = (e) =>
  L(
    `Kayıt yarıda kesildi (${e.message}); o ana kadarki bölüm kaydedildi.`,
    `Recording was cut off (${e.message}). The part recorded so far was saved.`,
  );
export function saveBlob(blob, name) {
  const url = nativeCreateURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.documentElement.append(a);
  a.click();
  a.remove();
  setTimeout(() => nativeRevokeURL(url), 120000);
}

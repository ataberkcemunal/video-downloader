# Video Downloader

[![Release](https://img.shields.io/github/v/release/ataberkcemunal/video-downloader)](https://github.com/ataberkcemunal/video-downloader/releases)
[![Install](https://img.shields.io/badge/Tampermonkey-install-5fe3b3)](https://raw.githubusercontent.com/ataberkcemunal/video-downloader/main/src/video-yakalayici.user.js)

A Tampermonkey userscript that finds the videos on a page and downloads them with one click. It fetches segments in parallel and merges separate audio and video into a single MP4, entirely in the browser. No external libraries, no ffmpeg, no server.

![Quality menu on a video](docs/menu.jpg)

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/). In Chrome, open `chrome://extensions` → Tampermonkey → **Details** and turn on **Allow User Scripts** (on older versions, turn on **Developer mode**).
2. [**Install the script**](https://raw.githubusercontent.com/ataberkcemunal/video-downloader/main/src/video-yakalayici.user.js) and confirm in the Tampermonkey tab.
3. Reload any open video tabs.

Tampermonkey keeps the script up to date. On the first download it may ask for access to another domain, because video files are usually served from a separate host.

The interface is in Turkish when the browser language is Turkish, and in English otherwise.

## Usage

- **Download:** hover over a video and click the download icon. The ring shows progress.
- **Choose a quality:** click the arrow next to the icon. While a download is running, the same menu shows its speed, **Pause** and **Cancel**.
- **Large files:** turn on **Ask where to save** to write straight to disk. Recommended above 1–2 GB.
- **More options:** **More** copies the link or a yt-dlp command, saves the player's own stream, and opens settings.
- **See every video:** choose **Open video panel** from the Tampermonkey menu. Each row has a live thumbnail. Hover over a row to highlight that video on the page.

![Video panel with live thumbnails](docs/panel.jpg)

## Supported formats

| Source | Output |
|---|---|
| Direct files (MP4, WebM, MOV, MKV…) | Original file |
| HLS (`.m3u8`): TS, fMP4, AES-128, separate audio, live | MP4 |
| DASH (`.mpd`): MP4 and WebM | MP4 |
| `blob:` players built on Media Source Extensions | MP4 |
| Other playing video, such as WebRTC | Real-time recording |
| HEVC, AC-3 or MP3 inside MPEG-TS | Original `.ts` |
| DRM (Widevine, PlayReady, FairPlay) | Not supported, by design |

## Limitations

- Tested in Chrome only. Firefox and Safari are untested.
- MP4 files containing VP9, AV1 or Opus play in VLC and Chrome but may not open in QuickTime.
- When several similar videos make a match uncertain, the script saves the player's own stream at the quality currently playing instead of guessing.
- Streams from players that run inside a Web Worker cannot be captured, only recorded in real time.
- AES-128 streams need an HTTPS page. Live DASH can only be saved from the player's stream.
- Video addresses found inside an iframe are passed to the top page, which can read them.

Only download content you have the right to save.

## Development

The script is one file with no build step: [`src/video-yakalayici.user.js`](src/video-yakalayici.user.js).

```sh
npm install
npm test
```

Tests need Node 20+, ffmpeg and Google Chrome. They run the script in a real browser against generated streams, then check frame count, duration and audio/video sync with ffprobe. To run a single test: `node tests/run.mjs hls-aes`.

User-facing strings are written as `L('Turkish', 'English')`; `npm run check` fails if one is left untranslated.

Updates reach users only when `@version` increases, so bump it together with `version` in `package.json`.

## Credits

Screenshots show [Big Buck Bunny](https://peach.blender.org/), © Blender Foundation, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).

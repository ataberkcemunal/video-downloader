# Video Downloader

[![Version](https://img.shields.io/github/package-json/v/ataberkcemunal/video-downloader?label=version)](CHANGELOG.md)
[![Install](https://img.shields.io/badge/Tampermonkey-install-5fe3b3)](https://raw.githubusercontent.com/ataberkcemunal/video-downloader/main/src/video-yakalayici.user.js)

A Tampermonkey userscript that finds the videos on a page and downloads them with one click. It fetches segments in parallel and merges separate audio and video into a single MP4, entirely in the browser. No external libraries, no ffmpeg, no server.

![Hovering over a video, clicking the download icon and watching the ring fill until the file is saved](docs/demo.gif)

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/). In Chrome, open `chrome://extensions` → Tampermonkey → **Details** and turn on **Allow User Scripts** (on older versions, turn on **Developer mode**).
2. [**Install the script**](https://raw.githubusercontent.com/ataberkcemunal/video-downloader/main/src/video-yakalayici.user.js) and confirm in the Tampermonkey tab.
3. Reload any open video tabs.

Tampermonkey keeps the script up to date. When a new version is out, the script also shows an **Update** button the next time you point at a video. To find out, it reads the version number from GitHub at most once every 15 minutes, without cookies or the address of the page. You can turn this off with **Notify me about updates** in the settings. On the first download it may ask for access to another domain, because video files are usually served from a separate host.

The interface is in Turkish when the browser language is Turkish, and in English otherwise.

## Usage

- **Download:** hover over a video and click the download icon. Point at the icon to see what you will get, such as “1080p · ~450 MB · Turkish subtitles”. The ring shows progress.
- **Choose a quality:** click the arrow next to the icon. While a download is running, the same menu shows its speed, **Pause** and **Cancel**.
- **Rename the file:** click the name at the top of the menu and type a new one before you download. If you leave it alone, the page title is used. Separate subtitle files get the same name. It also works in embedded players, where **Ask where to save** may not be available.
- **Record a live stream:** live videos show a record icon instead. Click it to start and click again to finish, or choose **Finish and save** from the menu. The corner shows the time and size so far. If the stream stops, the recording is finished and saved by itself.
- **Audio and subtitles:** choose them at the top of the same menu. The download icon uses the same choices, and the languages are remembered for the next videos. Until you choose, you get the audio playing in the player and no subtitles. Subtitles go inside the video when possible, otherwise next to it as `.srt` files with the same name; **Subtitles only** saves them without the video.
- **Put inside the video:** on by default; appears when a subtitle is chosen on an HLS or DASH video. You get one MP4 with subtitles you can turn on or off in players such as VLC or mpv. Some TVs and browsers don’t show them; turn it off for those.
- **Connection problems:** short outages and busy servers are retried automatically for up to 10 minutes, and a rate-limited download slows itself down. After that the download pauses, and **Resume** continues where it stopped. If a site’s video addresses expire during a long HLS or DASH download, they are read again from the site.
- **Large files:** turn on **Ask where to save** to write straight to disk. Recommended above 1–2 GB. When subtitles are saved as separate files, it asks for a folder instead of a file.
- **More options:** **More** copies the link or a yt-dlp command, saves the player's own stream, and opens settings.
- **See every video:** choose **Open video panel** from the Tampermonkey menu. Each row has a live thumbnail. Hover over a row to highlight that video on the page.

| Downloading | Recording a live stream |
|---|---|
| ![Menu of a running download with progress, speed, time left, Pause and Cancel](docs/downloading.jpg) | ![Menu of a live recording with Finish and save, and the elapsed time in the corner](docs/recording.jpg) |

![Download menu on a video, with audio, subtitle and quality choices](docs/menu.jpg)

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

Subtitles are saved as SRT. They are read from HLS and DASH streams (WebVTT, TTML, `wvtt`, `stpp`), `<track>` elements, and `.vtt`, `.srt`, `.ttml` or `.dfxp` files that the player loads or lists in its settings.

## Limitations

- Tested in Chrome only. Firefox and Safari are untested.
- MP4 files containing VP9, AV1 or Opus play in VLC and Chrome but may not open in QuickTime.
- When several similar videos make a match uncertain, the script saves the player's own stream at the quality currently playing instead of guessing.
- Streams from players that run inside a Web Worker cannot be captured, only recorded in real time.
- Subtitles are not offered for live streams, and closed captions embedded in the video (CEA-608/708) or sent in a site’s own format are not read.
- AES-128 streams need an HTTPS page. Live DASH can only be saved from the player's stream.
- On plain HTTP pages, video addresses found inside an iframe are passed to the top page unencrypted. On HTTPS they are encrypted.
- The script never sends requests that bypass CORS to private network addresses from a public site.

Only download content you have the right to save.

## Development

The source is split into modules in `src/`. Rollup bundles them into [`src/video-yakalayici.user.js`](src/video-yakalayici.user.js), the file users install. Do not edit the bundle by hand.

| Path | Contents |
|---|---|
| `src/metadata.txt` | Userscript header; the version comes from `package.json` |
| `src/main.js` | Startup and Tampermonkey menu |
| `src/hooks.js`, `src/scan.js`, `src/frames.js`, `src/capture.js` | Finding videos: network, DOM, iframes, Media Source |
| `src/items.js`, `src/actions.js`, `src/download.js` | Matching videos to streams and downloading them |
| `src/subtitles.js` | Finding and saving subtitles |
| `src/names.js` | File names, including ones typed in the menu |
| `src/manifest/`, `src/media/` | HLS and DASH parsers, demuxers, subtitle formats and the MP4 writer |
| `src/core/` | Requests, tasks, file output, shared helpers |
| `src/ui/` | Button, menu and panel |

```sh
npm install
npm run build      # bundle the script
npm run check      # lint, types, bundle, version, translations, unit tests
npm test           # everything above plus the browser tests
```

Tests need Node 20.19+, ffmpeg and Google Chrome. The browser tests run the bundled script against generated streams, then check frame count, duration and audio/video sync with ffprobe. To run a single test: `node tests/run.mjs hls-aes`.

GitHub Actions runs all of them on every pull request and every push to `main`. On Linux, set `LC_ALL=C.UTF-8` if the system has no UTF-8 locale.

User-facing strings are written as `L('Turkish', 'English')`; `npm run check` fails if one is left untranslated.

Updates reach users only when the version increases, so bump `version` in `package.json` and run the build.

## Disclaimer

- This is an independent project. It is not affiliated with, endorsed by or sponsored by any website
  or video service it may work on. Trademarks belong to their owners.
- The script does not grant you any rights to the videos you save. Save only your own content or
  content you have permission or another legal right to save. Do not republish or sell other
  people's work without permission.
- DRM-protected video is not supported, and requests to bypass DRM will not be accepted.
- You are responsible for how you use the script, including compliance with copyright and privacy
  law and with each site's terms. Using it may breach those terms.
- The script is provided "as is", without warranty of any kind. To the extent permitted by law, the
  author is not liable for damages arising from its use.
- Rights holders can report concerns about this repository by opening an
  [issue](https://github.com/ataberkcemunal/video-downloader/issues).

## Credits

The images show [Big Buck Bunny](https://peach.blender.org/), © Blender Foundation, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).

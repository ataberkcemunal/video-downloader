# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## 1.9.3 - 2026-12-30

### Fixed
- The last row of the menu, **More**, is no longer cut off when a video has audio, subtitles and several qualities.

## [1.9.2] - 2026-12-28

### Changed
- **Put inside the video** is now on by default. If you turned it off before, turn it off once more.
- “Original Audio” is shown in your language, with the audio’s language when the site gives it.
- The download icon shows when a download is waiting for the connection.

### Fixed
- When a site’s video addresses expire during an HLS or DASH download, they are read again and the download continues.
- A connection that stays open without sending data is cut after 30 seconds and tried again.

## [1.9.1] - 2026-12-28

### Changed
- The script is now called **Video Downloader** in every language; its Turkish name was “Video Yakalayıcı”. Tampermonkey may treat it as a new script: if both appear in the list, delete the old one. Settings may not carry over.

## [1.9.0] - 2026-12-28

### Added
- **Put inside the video** saves the chosen subtitles inside the MP4 instead of as separate files. It works for videos the script builds itself (HLS, DASH and captured player streams).

### Fixed
- Downloads no longer stop with a warning sign after a few seconds of network trouble. Passing errors are retried automatically for up to 10 minutes, and right away when the connection returns.
- When a server limits requests, the download waits as long as the server asks and sends fewer requests at once.
- Playlists and direct files are also retried when a download starts.

## [1.8.0] - 2026-12-28

### Added
- Subtitles can be downloaded together with the video. Choose a language, or **All**, in the menu; the download icon uses the same choice.
- The chosen audio and subtitle languages are remembered for the next videos. If a video doesn’t have the chosen subtitle language, no subtitle is downloaded.
- **Subtitles only** saves the chosen subtitles without the video.

### Changed
- Audio and subtitles are chosen at the top of the menu, above the qualities that start the download.
- Until you choose an audio language, the one playing in the player is downloaded instead of the site’s default.
- With **Ask where to save** on, a video with subtitles asks for one folder. Files already in it are not overwritten.
- Audio languages are shown by name in your language.

## [1.7.1] - 2026-12-28

### Fixed
- Subtitles without a name are no longer all listed as “Subtitle”. Their language is recognized from the text, and files that still look alike show their file name.

## [1.7.0] - 2026-12-28

### Added
- **Subtitles** in the video menu saves a subtitle as an SRT file named after the video. It covers HLS and DASH streams, `<track>` elements, and subtitle files that the player loads or lists in its settings. When a page has several videos, files that can’t be matched to one are under **More**.

### Fixed
- The menu now closes when you click the browser’s own playback bar, a player that keeps clicks to itself, or outside an embedded player.

## [1.6.1] - 2026-12-27

### Changed
- In the settings, **Disable on this site** and **Capture player stream** show their notes in the menu instead of only in a tooltip.
- Secondary text and field borders have higher contrast, and checkboxes and scrollbars match the dark menu.
- Screen readers announce finished downloads and download progress, and read the interface in its own language.

### Fixed
- A message now appears when a finished file is incomplete, has gaps, or was saved in its original format or as separate files. Until now this warning disappeared with the download.
- Download icons in the video panel no longer look red and small, as if the download had failed, or blink during a recording.
- The tooltip on a paused live recording says that a click finishes and saves it.
- Option names in the menu are no longer cut off by the resolution and size.
- The interface is no longer mirrored on right-to-left pages.
- On narrow screens, messages no longer cover the download tag in the corner.
- Pressing Escape in the download list returns the keyboard focus to the tag.
- The video button disappears right away when the pointer leaves an embedded player or moves off a video quickly, instead of after three seconds.

## [1.6.0] - 2026-12-27

### Added
- The menu shows the resolution when a video has a single file or quality, and when it is recorded or captured from the player.
- The menu shows the length and size captured so far, or the length and estimated total size when the video’s length is known.
- Live streams served as an endless file (such as `video/webm;codecs=h264,opus`) can be recorded with **Finish and save**.
- Live streams that only the player can read can be recorded until you choose **Finish and save**, without filling the capture memory.
- If the page is closed or reloaded during a live recording, the part recorded so far is downloaded automatically (not when saving straight to a chosen file).
- A live recording finishes and saves itself when the stream stops.
- Live videos show a record icon instead of the download icon.
- At the same resolution, the version with the higher frame rate is preferred.
- H.264, H.265 and AAC inside WebM or Matroska are converted to MP4.
- Captured streams that can’t be converted to MP4, such as Vorbis or MP3, are saved in their original format.
- Live playlists keep up when the tab is in the background.
- Links not matched to a video show the best resolution listed in their playlist.

### Changed
- While a download or recording runs, the button on the video hides when the pointer leaves it. It stays visible in embedded frames, when paused and on errors.
- The button on the video keeps its icon at full strength; only its background is slightly transparent, and the icon and the arrow darken separately on hover.
- The corner button is now a label with the recording time and size, or the download percentage.
- The download button no longer appears on videos detected as DRM-protected.
- On Windows, the copied yt-dlp command uses double quotes, so it works in Command Prompt.

### Fixed
- A live playlist recording is kept when a segment can’t be read, instead of being lost.
- **Finish and save** no longer discards the file when the next segment fails at that moment.
- A live recording paused by a connection problem can be continued with **Resume**.
- DASH manifests that write their length with years and months (`P0Y0M0DT…`) open again.
- Audio and video files served with common non-standard types, such as `audio/x-m4a`, get the right extension.

### Security
- Cookies are not sent on to another site, and private network addresses are not reached, when a video address redirects there.
- Hosts written with a trailing dot, such as `localhost.`, follow the same rules as those without it.
- Page addresses can’t add commands to the copied yt-dlp command on Windows.

## [1.5.0] - 2026-12-24

### Added
- Update notice with an **Update** button when a new version is published. It can be turned off in the settings.
- **Try again** button on failed downloads.
- The download button appears when a video is tapped on touch screens, with larger targets.
- Keyboard focus and screen reader support in the panel and menus.

### Changed
- The source is split into modules and bundled with Rollup. The install address is unchanged.
- Playlists are read only when you point at a video or open the panel, so pages no longer trigger extra requests.
- The interface is added to a page only when it is needed.

### Fixed
- Captured data and in-memory videos are released once the page has closed them.
- A failed or canceled download stops its remaining requests immediately.
- Web pages returned in place of a video are reported as an error instead of being saved as `.mp4`.
- A live recording is saved when the stream's playlist disappears.
- Files without an extension in their address get one that matches their type.
- A site disabled from inside an iframe can be enabled again.
- Changing a setting no longer overwrites changes made in another tab.
- Corrupt manifests and MP4 files no longer freeze the tab.

### Security
- Cookies are no longer sent between different sites under shared suffixes such as `com.tr`, `co.uk` and `github.io`, or between IP addresses.
- On HTTPS pages, addresses found in iframes are encrypted before being passed to the top page, and forged messages are rejected.
- Public sites cannot make the script request addresses on your private network.

## [1.4.3] - 2026-12-24

### Fixed
- The download button and its menu keep their normal size inside scaled-down frames, such as design previews, where they were too small to click.

## [1.4.2] - 2026-12-24

### Fixed
- The download button no longer appears on top of sticky page headers and dialogs that cover the video. It moves below a header and hides when no room is left.

## [1.4.1] - 2026-12-24

### Changed
- The download button now sits at the top center of the video, clear of the player's own corner buttons, and stays translucent until you point at it.

### Fixed
- The download button can now be clicked on hover previews, such as those on the YouTube home page. Moving onto the button no longer closes the preview.

## [1.4.0] - 2026-12-24

### Added
- English interface. The script uses Turkish when the browser language is Turkish, and English otherwise.

## [1.3.0] - 2026-12-24

### Added
- Compact video panel, opened from the Tampermonkey menu, with live thumbnails. Hovering over a row highlights that video on the page.

## [1.2.0] - 2026-12-24

### Added
- Automatic updates from GitHub.
- Menu on each video for quality, audio track, progress and settings.

### Changed
- New icon and a smaller translucent button.

### Removed
- The large corner panel.

## [1.1.0] - 2026-12-24

### Changed
- The button on a video now downloads that video directly and shows progress in place.

### Fixed
- The button drifting away from the video while scrolling.

## [1.0.0] - 2026-12-23

### Added
- Capture of direct files, HLS, DASH and Media Source Extensions streams, plus real-time recording.
- In-browser merging of MPEG-TS, fMP4 and WebM into MP4.
- Pause, resume, retry and direct-to-disk saving.

[Unreleased]: https://github.com/ataberkcemunal/video-downloader/compare/v1.9.2...HEAD
[1.9.2]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.9.2
[1.9.1]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.9.1
[1.9.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.9.0
[1.8.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.8.0
[1.7.1]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.7.1
[1.7.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.7.0
[1.6.1]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.6.1
[1.6.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.6.0
[1.5.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.5.0
[1.4.3]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.3
[1.4.2]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.2
[1.4.1]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.1
[1.4.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.0
[1.3.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.3.0

# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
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
- Addresses found in iframes are encrypted before being passed to the top page, and forged messages are rejected.
- Public sites cannot make the script request addresses on your private network.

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

[Unreleased]: https://github.com/ataberkcemunal/video-downloader/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.0
[1.3.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.3.0

# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/ataberkcemunal/video-downloader/compare/v1.4.3...HEAD
[1.4.3]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.3
[1.4.2]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.2
[1.4.1]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.1
[1.4.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.4.0
[1.3.0]: https://github.com/ataberkcemunal/video-downloader/releases/tag/v1.3.0

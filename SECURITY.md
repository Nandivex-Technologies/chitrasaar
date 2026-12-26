# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use **Report a
vulnerability** on the repository's Security tab, or write to
support@nandivex.com. Say what you did, what happened and which version you used.

## Supported versions

Fixes are made for the latest release.

## What is in scope

Chitrasaar runs on your computer and starts yt-dlp, ffmpeg and ffprobe. Reports
of these are especially useful:

- a link or file that makes it run something it should not;
- writing outside the output folder, or replacing an existing file;
- reaching an address on your computer or private network through a link;
- a way for a video's content to change how the tools themselves behave.

Problems inside yt-dlp or ffmpeg should also be reported to those projects.
Redirects followed inside yt-dlp are a known limit, described in the README.

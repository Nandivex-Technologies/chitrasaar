# NandiVex Chitrasaar: video understanding for AI agents

[![npm](https://img.shields.io/npm/v/chitrasaar.svg)](https://www.npmjs.com/package/chitrasaar)
[![tests](https://github.com/Nandivex-Technologies/chitrasaar/actions/workflows/test.yml/badge.svg)](https://github.com/Nandivex-Technologies/chitrasaar/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%3E%3D22-brightgreen)
![No npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-brightgreen)

Let **Claude Code or any MCP agent** watch a video: read what is said with timestamps, look at the screen at any moment, and save or cut the part you need. Works on video links (YouTube and the other sites [yt-dlp](https://github.com/yt-dlp/yt-dlp) supports) and on files on your own computer. One project: MCP server, Claude Code plugin and command line.

**Chitrasaar** (चित्रसार) is made by [NandiVex Technologies](https://nandivex.com).

## Ask your agent

- "Summarise this video and give me the timestamps: `<link>`"
- "Give me every command shown in this tutorial, with the time each one appears."
- "In this recording of our meeting, what did we decide about pricing, and at which minute?"
- "Watch this screen recording and write the steps to reproduce the bug."
- "Cut 2:10 to 3:40 out of this file."

## Tools

| Tool | What it does |
|---|---|
| `inspect` | Title, length, chapters, qualities and caption languages, without downloading |
| `transcript` | What is said and when, in pages, with time range and word search |
| `frames` | Pictures at given times or every N seconds, at most 12 a call |
| `fetch` | Saves a video, its sound, or a part of it from a link |
| `clip` | Cuts or converts a local file; the original is not changed |
| `job` | Progress, result and cancel for `fetch` and `clip` |
| `doctor` | Says which programs are missing and how to install them |

`transcript` and `frames` do not save the video. The plugin adds a `watch` skill that tells the agent to read before it looks, so long videos use less context.

## Install

### 1. The programs it uses

You need [Node](https://nodejs.org) 22 or newer, ffmpeg and, for links, yt-dlp.

Windows (this also installs an ffmpeg and Deno):

```
winget install yt-dlp.yt-dlp
```

macOS:

```
brew install yt-dlp ffmpeg
```

Linux (Debian or Ubuntu):

```
sudo apt install ffmpeg pipx
pipx install "yt-dlp[default]"
```

Then close and reopen your terminal and your agent, so they see the new programs.

### 2. Claude Code

```
claude plugin marketplace add Nandivex-Technologies/chitrasaar
claude plugin install chitrasaar@chitrasaar
```

Or, inside Claude Code 2.1.275 or later, in one step:

```
/plugin install chitrasaar --marketplace Nandivex-Technologies/chitrasaar
```

Restart Claude Code, then ask: "run the Chitrasaar doctor". It lists anything still missing.

The plugin has one setting: the folder for saved videos. Leave it empty for `Downloads/chitrasaar`.

### Other MCP clients

Any client that can start a local (stdio) MCP server:

```json
{ "mcpServers": { "chitrasaar": { "command": "npx", "args": ["-y", "chitrasaar"] } } }
```

## Update

### The plugin

Claude Code does not update this plugin by itself, and until the marketplace is refreshed it reports the old version as the latest. Run these in a terminal, then restart Claude Code (they need the Claude Code command line, `claude`):

```
claude plugin marketplace update chitrasaar
claude plugin update chitrasaar@chitrasaar
```

To update automatically, run `/plugin` in Claude Code, open the Marketplaces tab, choose `chitrasaar` and turn auto-update on.

### Other MCP clients and the command line

`npx` can keep using a copy it downloaded earlier. Ask for the newest one by name, in your client's configuration (`"args": ["-y", "chitrasaar@latest"]`) or on the command line (`npx chitrasaar@latest doctor`). If you installed it with `npm install -g`, run `npm install -g chitrasaar@latest`.

### yt-dlp and ffmpeg

Video sites change often, so **update yt-dlp first** when a link stops working. The `doctor` tool warns when it is more than 90 days old.

```
winget upgrade yt-dlp.yt-dlp        # Windows
brew upgrade yt-dlp ffmpeg          # macOS
pipx upgrade yt-dlp                 # Linux
```

Which version you have: ask "run the Chitrasaar doctor" for the programs, or `claude plugin list` for the plugin. Changes in each version are on the [releases page](https://github.com/Nandivex-Technologies/chitrasaar/releases).

## Remove

```
claude plugin uninstall chitrasaar@chitrasaar
claude plugin marketplace remove chitrasaar
```

Saved videos stay in `Downloads/chitrasaar` until you delete them.

## Command line

```
npx chitrasaar doctor
npx chitrasaar inspect "https://..."
npx chitrasaar transcript video.mp4 --query price
npx chitrasaar frames video.mp4 --at 5,1:30
npx chitrasaar fetch "https://..." --quality 720p
npx chitrasaar clip video.mp4 --start 1:00 --end 2:00
npx chitrasaar --help
```

`frames` writes JPEG files to `chitrasaar-frames` in the current folder, or to `--out`.

## Saved files and limits

Files go to `Downloads/chitrasaar`, never outside it, and an existing file is never replaced. Saving runs as a job; a cancelled or failed job leaves no part files.

| Environment variable | Default |
|---|---|
| `CHITRASAAR_OUTPUT_DIR` | `Downloads/chitrasaar` |
| `CHITRASAAR_MAX_MB` | 2048 |
| `CHITRASAAR_MAX_HOURS` | 4 (for `fetch`) |
| `CHITRASAAR_PARALLEL_JOBS` | 2 |

## What it cannot do yet

- **No speech-to-text.** `transcript` needs captions on the site, or a subtitle file or stream with a local video.
- Automatic captions contain mistakes, especially in names and code.
- No sign-in or cookies, so private and members-only videos do not open. It does not try to get past bot checks, DRM or paywalls.
- Live streams are not supported. Playlists and channels are only listed.
- Jobs are kept in memory and end when the server stops. If the server process is killed by force, a running download can be left behind.
- Video sites change often. When links stop working, update yt-dlp first.

Developed and tried on Windows 11. The automated tests also pass on macOS and Linux with Node 22 and 24.

## Privacy and safety

- Chitrasaar has no account, no key and no tracking. It contacts only the site of the link you give (through yt-dlp and ffmpeg). Local files stay on your computer.
- What a tool returns (text and pictures) goes to your agent, and so to the AI service behind it.
- Text from a video and text seen in its pictures are **untrusted data**. Results mark them, but no marking makes it impossible for an agent to be misled; keep an eye on what it does next.
- Links to your computer or a private network are refused. This checks the link you give; redirects followed inside yt-dlp are not covered.
- Programs are started with an argument list, never through a shell, and TLS certificate checking is never turned off.

Report a security problem as described in [SECURITY.md](SECURITY.md).

## Your responsibility

Use it only with videos you have the right to use: your own, openly licensed ones, or with permission. Video sites have their own terms, and downloading may be against them.

## Development

```
git clone https://github.com/Nandivex-Technologies/chitrasaar
cd chitrasaar
npm test
```

No npm dependencies and no build step. Tests make their own videos with ffmpeg and use a stand-in for yt-dlp, so they need no network.

### Releasing a new version

1. Change the version in `package.json`, `.claude-plugin/plugin.json` and `server.json` (two places there). The tests fail if they differ. Installed plugins only update when this number changes.
2. Merge to `main` and wait for the tests to pass.
3. `npm publish`
4. Create the GitHub release `vX.Y.Z` with what changed.
5. `gh workflow run publish-mcp.yml` to update the MCP Registry.

MIT licence.

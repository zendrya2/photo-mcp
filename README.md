# photo-mcp

A local MCP server for managing photo libraries across phone, PC, and
cloud sources. Not a competing on-device classifier; the opposite
approach: cheap local hashing does the sorting, and the actual judgment
calls (which burst shot is best, does this screenshot match your rule
for "recipes") are left to whatever MCP-compatible LLM is driving it.
"Bring your own model" by design, not locked to one vendor's taste.

## What's here (v1)

- **Sources**: register a local folder, or a connected Android device via
  `adb`. (There's no live-device path for iOS; see [Platform notes](#platform-notes).)
- **Scanning**: walks a source, computes a perceptual hash (dHash) and
  sha256 for every photo, caches metadata in a local SQLite file so
  re-scans are incremental, not a full re-hash every time.
- **Duplicate detection**: exact (byte-identical, via sha256) and near
  (visually similar, via Hamming distance on the perceptual hash, e.g.
  the same shot resized or recompressed, or burst-shot variants).
  `get_photo_thumbnail` returns an actual image for the calling LLM to
  look at and reason over, not just a similarity score.
- **Organizing rules**: a natural-language policy store (`add_rule`,
  `list_rules`). This server stores rules as plain text and leaves
  interpreting/applying them to the calling LLM; it never embeds its own
  LLM call, since that would break the "bring your own model" point of
  building this as an MCP server in the first place.
- **Staged actions**: nothing is ever deleted or moved without going
  through `stage_action` first, then an explicit `apply_staged_action`.
  For photos from an Android device, `delete` only removes this tool's
  local cached copy; the file on the phone is left untouched by design
  (see [Platform notes](#platform-notes)).

## Install

```bash
npm install
npm run build
```

Android support also needs `adb` on PATH and USB debugging enabled on
the phone:

```bash
sudo apt install android-tools-adb   # Debian/Ubuntu
brew install android-platform-tools  # macOS
```

(Not installed automatically. `list_adb_devices` reports clearly if it's
missing instead of failing confusingly elsewhere.)

## Connect it to an MCP client

For Claude Code:

```bash
claude mcp add photo-mcp -- node /absolute/path/to/photo-mcp/dist/index.js
```

For Claude Desktop, add to its config (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "photo-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/photo-mcp/dist/index.js"]
    }
  }
}
```

Any other MCP-compatible desktop client (stdio transport) works the
same way; there's nothing Claude-specific in the server itself.

**From an Android phone**, running a real local (on-device) AI: a
desktop client spawns photo-mcp as a subprocess over stdio, which isn't
something an ordinary phone app can do. For that, run it in HTTP mode
instead:

```bash
npm run start:http
```

It listens on the LAN (default port 7319, a `/mcp` endpoint, bearer-token
authenticated) instead of stdio. See **[ANDROID.md](ANDROID.md)** for
the full walkthrough with Atomic Chat, a free open-source app that runs
real models on-device and speaks MCP.

## Tools

| Tool | What it does |
|---|---|
| `register_source` | Register a local folder or Android device as a source |
| `list_sources` | List registered sources |
| `list_adb_devices` | Check adb availability and list connected Android devices |
| `scan_source` | Index (or re-index) a source's photos |
| `find_duplicate_groups` | Exact + near-duplicate groups, by photo metadata only |
| `get_photo_thumbnail` | Actual image content for one photo, for the LLM to look at |
| `add_rule` / `list_rules` / `delete_rule` | The natural-language organizing-policy store |
| `stage_action` | Propose (not perform) a delete/move/tag |
| `list_staged_actions` | Review the queue |
| `apply_staged_action` / `reject_staged_action` | Confirm or dismiss a staged action |

## Platform notes

**Android**: via `adb`, not MTP. Needs USB debugging enabled and the
device authorized once (over USB, or `adb tcpip` for wireless). Scanning
pulls a local cache copy of each photo under `data/device-cache/`,
because computing a perceptual hash needs decoded pixels, which means
the bytes have to be on this machine at least temporarily. This is
separate from the "organized" output: applying a `move` action for a
device-sourced photo copies the cached file to the target path and
leaves the phone's copy exactly where it was.

**iOS**: there is no equivalent live-device path. Apple doesn't expose
the photo library to third-party local tools without a
Photos-framework-entitled companion app. iPhone support in practice
means registering wherever iCloud Photos has already synced to on a Mac
or PC (`kind: "local_folder"`), not a direct connection to the phone.

**On-device changes**: v1 never modifies anything on an Android device
directly, only this tool's local cache/organized copy. Rearranging
files live on someone's phone is a meaningfully bigger blast radius than
organizing a local copy, and that's a deliberate default, not a current
limitation to work around later without discussion.

## Data

Everything lives in `data/` (gitignored): `photo-mcp.db` (the photo
index and rule store) and `device-cache/` (pulled copies from Android
sources). Delete `data/` to reset everything; nothing outside it is
touched.

## Development

```bash
npm run dev         # tsx watch, for iterating on src/
npm run typecheck    # tsc --noEmit
npm test             # builds, then runs both smoke suites: test/smoke.mjs
                     # (a real client over actual stdio) and
                     # test/smoke-http.mjs (a real client over real HTTP,
                     # including the bearer-token auth path), both against
                     # generated synthetic images, not unit tests against
                     # internal functions
```

## Roadmap / explicitly not in v1

- Scheduled/automatic scanning (e.g. rescan a source nightly on its
  own). Every scan today is triggered by an explicit tool call.
- Cross-silo duplicate finding (the same photo synced across phone +
  Google Photos + an old backup folder, matched despite different
  filenames/resolutions).
- A real tags/EXIF write path for the `tag` staged-action kind (currently
  recorded in the database only, no file-level write).
- Google Photos / cloud-API sources (requires OAuth + dealing with each
  provider's API scope limits; local folders and Android were the
  deliberate v1 wedge).

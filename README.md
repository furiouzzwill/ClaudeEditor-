# Claude Editor

**A free, open-source video editor with an AI editing assistant.** Edit like you would in a traditional editor, or tell the assistant what you want ("cut the dead air", "make a 60-second vertical Short", "add a zoom and a sound effect on the best moment") and approve its plan with one click.

- **Works with huge files.** A 50 GB source is as easy as a 50 MB one. Your video never leaves your computer; the assistant only sees a compact summary.
- **Tuned for your kind of video.** Pick a video type (general, unboxing / pack opening, gaming, vlog, tutorial, sports) and the assistant edits in that style.
- **Clean animated graphics.** Outro end screens, subscribe & comment reminders, logo reveals, name tags and animated titles, using your own logo. Or describe a brand-new animation and the assistant designs it.
- **Fun effects built in.** Zooms, shakes, flashes, holo shimmer, slow motion, freeze frames, bold titles and 8 sound effects.
- **Premiere-style cutting.** Source monitor with In/Out, Insert/Overwrite, Lift/Extract, ripple and rolling edits, Q/W, J/K/L, with Premiere Pro keyboard shortcuts by default (or DaVinci Resolve's).
- **DaVinci-style color.** A Color page with Lift/Gamma/Gain/Offset wheels, primaries, curves, .cube LUTs and live scopes. What you grade is exactly what you export.
- **AI-native, over MCP.** Any MCP-capable AI can drive the editor: Claude Code, Claude Desktop, Cursor or your own agents. It can open projects, read the footage analysis, see rendered frames, edit, grade, add graphics and export, and its edits appear live in the editor and are undoable.
- **Runs locally** in your browser on Mac, Windows or Linux. You bring your own Anthropic API key for the built-in assistant.

![The editor: media pool, viewer, assistant panel and multi-track timeline](docs/screenshot.png)

> The assistant is powered by Claude, Anthropic's AI model. This is an independent open-source project, not an official Anthropic product.

## Get started

1. **Download:** on the GitHub page click **Code → Download ZIP**, then unzip it somewhere like your Documents folder. (Or `git clone` it.)
2. **Install the two tools it needs** (one time only):
   - **Node.js:** from [nodejs.org](https://nodejs.org), click the LTS button and run the installer.
   - **FFmpeg:**
     - Windows, in PowerShell: `winget install Gyan.FFmpeg`
     - Mac, after installing [Homebrew](https://brew.sh): `brew install ffmpeg`
     - Linux: `sudo apt install ffmpeg` (or your distro's equivalent)
3. **Start it:** double-click **`Start Claude Editor (Windows).bat`** or **`Start Claude Editor (Mac).command`**. The first start installs a few packages (about a minute), then your browser opens to the editor. Keep the black window open while you edit.
   - On a Mac, if it says Apple "could not verify" the file, click **Done**. Then go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. Or start it from Terminal: type `cd ` (with a space), drag the unzipped folder into the window, press Return, then run `bash "Start Claude Editor (Mac).command"`.
   - On Linux, or if you prefer the terminal: `npm install && npm start`, then open http://localhost:5317.
4. **Add your Anthropic API key** for the assistant: click ⚙ in the top right. Get a key at [console.anthropic.com](https://console.anthropic.com). API usage is billed by Anthropic to your account, separately from any Claude.ai subscription. The editor itself works without a key.

**Recommended for talking videos:** install [Whisper](https://github.com/openai/whisper) for transcripts:
- Mac: `brew install openai-whisper`
- Elsewhere: `pip install -U openai-whisper`

Then click **📝 Transcribe** on a video in the media pool. With a transcript the assistant can edit by what's said ("cut the part where I talk about pricing"), add captions, and title your key points. The first run downloads a speech model (about 140 MB).

## Use it from any AI (MCP)

While the editor is running, it serves an [MCP](https://modelcontextprotocol.io) server at `http://localhost:5317/mcp`. ⚙ Settings → *Connect an AI* shows these snippets with your paths filled in.

**Claude Code**
```bash
claude mcp add --transport http claude-editor http://localhost:5317/mcp
```

**Claude Desktop**: add to `claude_desktop_config.json` (stdio bridge):
```json
{ "mcpServers": { "claude-editor": { "command": "node", "args": ["/path/to/ClaudeEditor/bin/mcp-stdio.js"] } } }
```

**Cursor and other clients:** use the URL `http://localhost:5317/mcp` (Streamable HTTP).

Then just ask, e.g. *"Open my latest project in Claude Editor, cut the dead air, add an outro with my logo and give it a warm cinematic grade."*

| Tool | What it does |
|---|---|
| `list_projects`, `create_project`, `get_project` | Projects and the full timeline (every clip's id, timing, effects, graphics, grade) |
| `get_editing_guide` | The operation catalog plus the editing, design and color-grading guidance the built-in assistant uses |
| `import_media` | Import video, audio, logos or LUTs by path. Waits for analysis. |
| `get_media_analysis` | Silences, loud moments, scene cuts, transcript, keyframe times |
| `view_frames`, `view_media_frames`, `preview_graphic` | Rendered images of the edit (grade, titles, graphics) or of the source footage, so the AI can see what it's doing |
| `edit_timeline` | Every edit: cuts, inserts, trims, speed, freeze frames, effects, sounds, titles, graphics (templates or custom animations), color grades, markers, format |
| `undo_last_edit` | Undo the AI's last change |
| `set_video_type`, `transcribe_media`, `export_video`, `get_job` | Project style, Whisper transcripts, final render |

There is also a prompt, `edit_video`, that walks an AI through a professional editing workflow.

Edits made over MCP appear instantly in open editor windows, each as one undo step (Ctrl/Cmd+Z). If you and an AI edit at the same moment, the editor takes the AI's version and tells you. The server only listens on localhost.

## Using the assistant

1. Import your footage (**Import media → From disk** is fastest for big files) and double-click it to put it on the timeline.
2. In the Claude panel, set the **Video type**. This changes the assistant's editing style and the quick-action buttons.
3. Click a quick action or type a request. The assistant replies with a plan, such as "remove 14 pauses (38 s)", "flash + sparkle at 1:02" or "freeze frame at 2:31".
4. Review the plan and click **Apply**. Everything is undoable (Ctrl/Cmd+Z), and you can keep editing by hand.

| Video type | The assistant focuses on |
|---|---|
| General | Tight pacing, dead-air removal, effects only where they matter |
| Unboxing / pack opening | Finding the big reveals (from your reactions and the frames) and hyping them with build-up, flash, sparkle, zoom, freeze or slow-mo |
| Gaming | Clutch plays, wins, fails, reactions; cutting menus and loading screens |
| Vlog / talking head | Tight jump cuts, subtle punch-in zooms, key-point titles |
| Tutorial / screen recording | Removing mistakes and waits, step titles, chapters; minimal effects |
| Sports / action | Key plays, slow-motion replays, freeze-frame finishes |

Adding a new type means adding one entry to [`shared/presets.js`](shared/presets.js).

## Features

**Editor**
- Media pool with thumbnails and drag-and-drop; import by path (no copying) or upload
- Viewer playing every track in sync, with timecode and frame stepping
- Multi-track timeline:
  - two effects tracks (FX1/FX2)
  - titles (T1)
  - two video tracks (V2 overlays V1)
  - two audio tracks (A1/A2)
- Filmstrips and waveforms on clips
- Move, trim, blade/split, delete and ripple delete, with snapping, markers, zoom, undo/redo and autosave
- Inspector: timing, source in/out, speed, volume, fit or fill framing, title style, effect type and intensity
- Project formats: 16:9, 9:16, 4:5, 1:1 and 4K, at 23.976 to 60 fps
- Export to H.264/AAC MP4 at draft, standard or high quality, rendered from your original files

**Cutting (Premiere Pro workflow)**
- **Source monitor:** double-click a clip in the media pool. Mark In (I) and Out (O), then Insert (`,`) or Overwrite (`.`) at the playhead, or drag the picture onto the timeline. Shift+2 switches between Source and Program.
- **Timeline In/Out** (I/O, X marks a clip): Lift (`;`) leaves a gap, Extract (`'`) closes it.
- **Tools:**
  - Selection (V); Alt/Option-drag duplicates a clip
  - Razor (C)
  - Ripple edit (B): drag a clip edge, and later clips follow
  - Rolling edit (N): drag the cut between two clips
- **Q / W** ripple-trim the clip start or end to the playhead. Cmd/Ctrl+K adds an edit. ↑/↓ jump between edit points.
- **J/K/L shuttle:** press L again for 2×, 4× and 8×; J plays backwards.
- Choose the Premiere Pro or DaVinci Resolve layout under ⚙ Settings → Keyboard shortcuts, or press `?`.

**Color (DaVinci-style)**: the ◐ Color page (Shift+5)
- **Lift, Gamma, Gain and Offset color wheels**, each with a master level
- **Primaries:** exposure, contrast and pivot, saturation, temperature, tint, highlights, shadows
- **Curves** (Y, R, G, B)
- **Creative .cube LUTs** with strength. Import them like any media.
- **Scopes:** RGB parade, waveform, vectorscope (with skin-tone line) and histogram, live
- **Clip strip** to move between shots
- **Grade tools:** auto balance, bypass (Shift+D), copy and paste grades, apply to the same source or all clips
- **Ask Claude** for a look ("cinematic", "warmer", "match these clips"). It sees before/after frames of its grade and refines it before you review.
- Each grade compiles to one 3D LUT. The GPU preview and the FFmpeg export use the same table: measured within 1–2 levels out of 255 of each other.

**Animated graphics** (from the 🎬 Graphics menu, or ask the assistant: "add an outro with my logo", "add a subscribe reminder")
- **Outro / end screen:** your logo with an animated ring, a thank-you and subscribe button, plus "watch next" spaces where YouTube's end-screen cards go
- **Subscribe / comment reminder:** a card pops up, a cursor clicks Subscribe and rings the bell, with a like & comment line
- **Logo reveal:** your logo scales in with a light sweep, then your name and tagline
- **Name tag (lower third)** and **animated title** (words rise in with an accent underline)
- Import your logo (PNG, JPG, SVG or WebP) like any media. Every text, color and logo is editable in the Inspector. Templates adapt to vertical 9:16 too.
- **Brand-new animations:** choose **🎬 Graphics → ✨ Create a new animation with Claude…** and describe it, for example "a follow card for my Instagram that slides in from the right with a heart". The assistant designs it as layers (text, shapes, your logo, icons, lines) with keyframed motion. The editor renders a few frames and shows them back to the assistant to fix layout or contrast problems before you see the plan. Select it later and ask for changes ("slower", "use my brand purple").
- Graphics are drawn by the same code in the preview and the export, with bundled fonts, so what you see is exactly what you get. New animations are data, not code: nothing the assistant designs can run on your computer.

**Effects** (from the ✨ Effects and 🔊 Sounds menus, or ask the assistant)
- Zoom punch-in, camera shake, white flash, rainbow holo shimmer, blur, black & white, spotlight vignette, each with adjustable intensity
- Slow motion and speed changes (0.25× to 4×, pitch-corrected audio) and freeze frames. Later material shifts automatically to stay in sync.
- Caption and "impact" (big, bold, outlined) titles
- 8 sound effects synthesized with FFmpeg, so there's nothing to license: whoosh, sparkle chime, pop, bass boom, ka-ching, drumroll, tension riser, air horn

## How it works

```
Your video ──► FFmpeg, on your computer
                 ├─ proxy.mp4        540p copy for smooth editing
                 ├─ thumbnails, waveform
                 ├─ scene cuts, silences, loud moments
                 ├─ keyframes        one JPEG every 2 s (up to 150 per file)
                 └─ transcript       optional, with Whisper
                              │
                              ▼  summary + keyframes (a few MB at most)
                          Claude ──► edit plan (a list of typed operations)
                                          │  you review and click Apply
                                          ▼
Export ◄── FFmpeg renders the timeline from your ORIGINAL full-quality files
```

- **The assistant never receives your video file.** It gets the timeline as JSON, the analysis above and the keyframe images, and replies with a structured plan of 18 operation types (cuts, inserts, effects, sounds, slow motion, freeze frames, titles, markers, format changes…). Every plan is dry-run before you see it. If a step fails, the assistant gets one chance to fix it.
- **The footage block is prompt-cached**, so follow-up requests on the same video cost much less than the first.
- **Exports** cut each clip from the original with a fast seek, apply effects and titles in the same pass, and join the segments losslessly. Memory stays flat with hundreds of cuts.

### Measured performance (4-core Linux machine)

| Source | Import | Preparation | Sent to the assistant |
|---|---|---|---|
| 3 min, 720p | 0.09 s | 58 s | 90 keyframes + analysis (~2.5 MB) |
| 2 min, 1080p, 569 MB | 0.09 s | 33 s | 24 keyframes + analysis (~320 KB) |
| 20 min, 1080p, 1.2 GB | 0.09 s | 4 min 52 s | 140 keyframes + analysis (~1.9 MB) |

A 20-minute export with 60 cuts and a title took 9 min 6 s at standard quality, with exact output length. Machines with more cores are proportionally faster. The design targets videos up to about an hour; longer ones work, but the assistant's visual samples get sparser.

## Privacy

- Your videos stay on your computer. The local server only listens on `127.0.0.1`.
- When you use the assistant, the analysis data, keyframe images (432p stills), your timeline and your message are sent to Anthropic's API under your own API key. Nothing is sent anywhere else, and nothing is sent until you ask the assistant something.
- Your API key is stored in `data/config.json` on your computer.

## Keyboard shortcuts

The default layout follows Premiere Pro. Press `?` in the editor for the full list, or to switch to the DaVinci Resolve layout.

| Key | Action |
|---|---|
| Space / J / K / L | Play-pause / shuttle back / stop / shuttle forward |
| ← → (Shift for 1 s), ↑ ↓ | Step one frame; previous/next edit point |
| I / O / X / Alt+X | Mark In / Out / clip / clear |
| `,` / `.` | Insert / Overwrite from the Source monitor |
| `;` / `'` | Lift / Extract |
| Cmd/Ctrl+K, Q, W | Add edit; ripple trim start / end to playhead |
| V / C / B / N | Selection / Razor / Ripple / Rolling edit tool |
| S | Toggle snapping |
| Delete / Shift+Delete | Delete / ripple delete |
| F, Shift+2 | Match frame; switch Source/Program |
| Shift+4 / Shift+5 | Edit page / Color page |
| Shift+D | Bypass grades (Color page) |
| M | Add marker |
| = / − / \\ | Zoom in / out / fit |
| Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z | Undo, redo |

## Configuration

| Variable | Default | |
|---|---|---|
| `PORT` | `5317` | |
| `CLAUDE_EDITOR_DATA` | `./data` | Projects, proxies, exports, settings |
| `ANTHROPIC_API_KEY` | | Or set it in Settings |
| `FFMPEG_PATH`, `FFPROBE_PATH` | `ffmpeg`, `ffprobe` | |
| `PROXY_HEIGHT` | `540` | Proxy resolution |
| `MAX_JOBS` | `2` | Concurrent background jobs |
| `WHISPER_CMD`, `WHISPER_MODEL` | `whisper`, `base` | |
| `CLAUDE_EDITOR_FONT` | auto | `.ttf` used for titles in exports |

## Contributing

Contributions are welcome: bug reports, new graphics templates, effects, video types, translations, packaging. See [CONTRIBUTING.md](CONTRIBUTING.md) for how the code is organized and how to add things.

**Roadmap ideas:** a desktop app with an installer (Electron or Tauri, with Node and FFmpeg bundled); animated stickers and particles; transitions and audio fades; color correction and LUTs; word-level transcript editing; more tracks with mute/lock; hardware-accelerated encoding.

## License

[MIT](LICENSE). Use it, change it, share it, sell things you make with it. The bundled Inter font is under the SIL Open Font License ([public/fonts/OFL.txt](public/fonts/OFL.txt)).

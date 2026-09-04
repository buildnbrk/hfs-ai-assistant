# hfs-ai-assistant

An assistant plugin for [HFS (HTTP File Server)](https://github.com/rejetto/hfs). Adds a floating bubble to every HFS page that searches the web and the server's own files. When a local [Ollama](https://ollama.com) model is available, it chats conversationally. Optional [Whisper](#whisper-setup-optional--voice-input) provides voice input. The file and web search features work on servers **with or without Ollama** — only conversational replies need a model. See [File Tools](#file-tools-search--open-server-files).

![hfs-ai-assistant chat bubble](screenshot.png)

---

> **Upgrading from v1:** v2 adds a lot — full details below — plus a few config renames to check.
>
> **What's new**
> - **Server file tools** — `play` / `open` / `show` / `list` (and aliases like `watch`, `listen`, `read`) search the server's own files and open/play the best match, with optional type filters such as `movie`, `song`, or `pdf`.
> - **Play queue (cue)** — long-press an audio/video result to queue it; playback auto-advances, and a Stop button ends it all.
> - **Web search reworked** — auto-search fires only when a message *starts with* a search directive or topic word; results show as a clickable list with a grounded AI answer beneath it (press-and-hold the search button for results-only).
> - **Ollama & Whisper are now optional** — file tools and web search work on servers with neither.
> - **Themes** — new Navy and Emerald palettes, and theming works even when no model is connected.
> - **Handier controls** — Alt+A hides the bubble; long-press gestures cover repositioning, downloading the chat, re-editing your own messages, and adding results to the cue.
>
> **Settings to re-check** — the old `searchExplicit`, `searchRecency`, `searchQuestions`, and `searchTopics` triggers were replaced by **Search directives** and **Search topic commands**, so re-enter any custom lists. Defaults that changed: max search results 4 → 5, and the single rate limit split into separate **Guest** (per IP) and **User** (per account) caps — 10 requests/min per AI service.

---

## Features

- **Floating chat window** — sits on every HFS page as a draggable, resizable chat window (maximize / close, or fold it back to the bubble)
- **Ollama integration** *(optional)* — streams conversational responses from any model running locally; all search features work without it
- **Voice input** *(optional)* — microphone button transcribes speech via a local Whisper server; the mic is hidden automatically when Whisper isn't reachable or is disabled
- **Web search** — a message that starts with a configured **search directive** or **search topic command** auto-searches the web (or click the **search** button to force one), and DuckDuckGo results appear as a **clickable list** with an always-present link to the full DuckDuckGo page. When a local model is connected (default), the AI **reads the results and writes a separate answer message** beneath the list (streamed and spoken like any normal reply) and stays available for follow-up questions; **press-and-hold** the search button to show **results only** (the model never sees them). Without a model it's a plain clickable list — search works even when Ollama is offline or not installed
- **Server file tools** — `play`, `open`, `show`, and `list` commands search your HFS file tree and open/play the best match, with type filters like `movie`, `song`, `picture`, or `pdf` — see [File Tools](#file-tools-search--open-server-files)
- **Chat history** — saves and restores past conversations per user (guests use browser localStorage)
- **Two personas** — switchable system prompts (concise/technical and casual/friendly), both editable by the user
- **Think mode** — enables extended reasoning on models that support it
- **Text-to-speech** — reads responses aloud using the browser's built-in speech synthesis
- **Image & file attachments** — send images or text files along with your message, or drag & drop them onto the chat window
- **Admin controls** — lock models, restrict guest access, set rate limits, enforce storage quotas, tune file tools, and more

---

## Requirements

- **HFS** version with API level 8 or higher
- **[Ollama](https://ollama.com)** *(optional)* — only needed for conversational AI replies (default: `http://localhost:11434`); file and web search work without it
- **Whisper server** *(optional)* — only needed for voice input (default: `http://localhost:11436`); the mic is hidden automatically when Whisper isn't reachable

> **No Ollama?** No problem — file commands and web search never use an AI model, so the bubble works as a full search tool on servers that don't run Ollama. When no model is reachable, the interface stays neutral and simply points users to the file and web search options instead of announcing that the model is offline.

> **No Whisper?** No problem — the mic is hidden automatically when no Whisper server is reachable (or when an admin disables it), and everything else keeps working.

---

## Recommended Setup

For the safest deployment, run Ollama and Whisper bound to localhost only. Because the plugin proxies all AI requests server-side, the browser never connects to Ollama or Whisper directly — so there is no reason to expose those ports to your network. With localhost binding in place, all access goes through the plugin's rate limiter, endpoint allowlist, and login checks.

### Containers (Docker, Podman, or any other runtime — example using Podman)

**Ollama**
```bash
podman run -d \
  --name ollama \
  -p 127.0.0.1:11434:11434 \
  -v ollama-data:/root/.ollama \
  --env OLLAMA_HOST=0.0.0.0:11434 \
  docker.io/ollama/ollama:latest
podman exec ollama ollama pull gemma4
```

**Whisper**
```bash
podman run -d \
  --name whisper \
  -p 127.0.0.1:11436:8000 \
  -v whisper-cache:/home/ubuntu/.cache/huggingface/hub \
  --env WHISPER__MODEL=Systran/faster-whisper-small \
  ghcr.io/speaches-ai/speaches:latest-cpu
curl -X POST http://127.0.0.1:11436/v1/models/Systran/faster-whisper-small
```

> The `curl` command downloads and caches the model. Run it once after the container starts — without it, the first transcription request will fail or hang while the model tries to download on demand.

> **Note:** You do not need `OLLAMA_ORIGINS` or any CORS/allow-origins environment variable. The browser never contacts Ollama or Whisper directly, so those settings serve no purpose and can be omitted.

### Running natively (no container)

Ollama respects the `OLLAMA_HOST` environment variable. Set it to `127.0.0.1` before starting:

```bash
OLLAMA_HOST=127.0.0.1:11434 ollama serve
```

Most Whisper servers have an equivalent bind-address flag — check the docs for whichever one you use.

---

## Installation

1. Download the plugin zip and extract it into your HFS plugins folder:
   ```
   <hfs-config-dir>/plugins/hfs-ai/
   ```
   The folder should contain `plugin.js` and a `public/` subfolder with `bubble.js` and `bubble.css`.

   > **Note:** the plugin folder is named `hfs-ai` — that's the folder name HFS loads, lists, and uses to match plugin updates. Keep it as `hfs-ai` even though this project is called **hfs-ai-assistant**; renaming the folder would break the plugin updater and orphan saved settings/chats.

2. In the HFS admin panel, go to **Plugins** and enable **hfs-ai** (the plugin is listed by its folder name).

3. *(Optional — only for conversational AI replies.)* If you run Ollama, make sure it has at least one model pulled:
   ```bash
   ollama pull llama3
   ```
   Without Ollama, the bubble still works for server-file commands and web search.

4. Open any HFS page — the AI bubble will appear in the bottom-right corner.

---

## Ollama Setup

### Linux

Download and run the official install script:

```bash
curl -fsSL https://ollama.com/install.sh | sh
```

Ollama starts automatically as a systemd service. To start/stop it manually:

```bash
sudo systemctl start ollama
sudo systemctl stop ollama
```

By default Ollama listens on all interfaces. To restrict it to localhost only (recommended — see [Recommended Setup](#recommended-setup)), create a systemd override:

```bash
sudo systemctl edit ollama
```

Add the following, save, then restart:

```ini
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
```

```bash
sudo systemctl restart ollama
```

### macOS

Download the app from [ollama.com](https://ollama.com/download/mac) and open it. Ollama runs as a menu bar app and starts automatically on login.

To restrict to localhost, set the environment variable before launching or add it to your shell profile:

```bash
OLLAMA_HOST=127.0.0.1:11434 ollama serve
```

### Windows

Download the installer from [ollama.com](https://ollama.com/download/windows) and run it. Ollama installs as a background service accessible at `http://localhost:11434`.

To restrict to localhost, set the environment variable in System Properties → Environment Variables:

```
OLLAMA_HOST=127.0.0.1:11434
```

Then restart Ollama from the system tray.

### Container (Docker / Podman)

See [Recommended Setup](#recommended-setup) for the full container commands with localhost binding already applied.

### Pull a model

Once Ollama is running, pull at least one model:

```bash
# Lightweight, fast
ollama pull phi3

# Balanced
ollama pull llama3

# Strong reasoning (supports think mode)
ollama pull deepseek-r1
```

Ollama runs on `http://localhost:11434` by default, which matches the plugin's default setting. If you run Ollama on a different host or port, update the **Ollama host** setting in the plugin config.

---

## Whisper Setup (optional — voice input)

The plugin expects an OpenAI-compatible Whisper API at `http://localhost:11436`. The recommended server is [speaches](https://github.com/speaches-ai/speaches), which is what this plugin was developed and tested against.

If you don't want voice input at all, enable **Disable Whisper (microphone)** in the plugin settings to hide the mic button entirely — you can skip this section.

### Linux

Using Podman (recommended — see [Recommended Setup](#recommended-setup) for localhost binding):

```bash
podman run -d \
  --name whisper \
  -p 127.0.0.1:11436:8000 \
  -v whisper-cache:/home/ubuntu/.cache/huggingface/hub \
  --env WHISPER__MODEL=Systran/faster-whisper-small \
  ghcr.io/speaches-ai/speaches:latest-cpu
```

Or with Docker:

```bash
docker run -d \
  --name whisper \
  -p 127.0.0.1:11436:8000 \
  -v whisper-cache:/home/ubuntu/.cache/huggingface/hub \
  --env WHISPER__MODEL=Systran/faster-whisper-small \
  ghcr.io/speaches-ai/speaches:latest-cpu
```

Then load the model (only needed once — it downloads and caches the model file):

```bash
curl -X POST http://127.0.0.1:11436/v1/models/Systran/faster-whisper-small
```

### macOS

The speaches container should work on macOS with Docker Desktop or Podman Desktop using the same commands as Linux above. Note that the `-cpu` image does not use the GPU, so transcription will be slower on larger models. This has not been extensively tested on macOS — if you run into issues, the [speaches GitHub](https://github.com/speaches-ai/speaches) is a good place to check for platform-specific notes.

### Windows

Running the speaches container on Windows via Docker Desktop may work but has not been tested. If you try it and it works, the Linux commands above should apply as-is inside a WSL2 or Docker Desktop terminal. If voice input is important on Windows, check the [speaches GitHub](https://github.com/speaches-ai/speaches) for any Windows-specific guidance.

### Changing the Whisper model

The `Systran/faster-whisper-small` model is a good default — small download, fast transcription, decent accuracy. If you want better accuracy at the cost of speed, swap it for a larger model:

| Model | Size | Notes |
|---|---|---|
| `Systran/faster-whisper-small` | ~250 MB | Default, fast |
| `Systran/faster-whisper-medium` | ~750 MB | Better accuracy |
| `Systran/faster-whisper-large-v3` | ~1.5 GB | Best accuracy, slower |

Update the `WHISPER__MODEL` environment variable and re-run the `curl` load command with the new model name.

---

## Configuration

All settings are available in the HFS admin panel under **Plugins → hfs-ai**.

### Connection

| Setting | Default | Description |
|---|---|---|
| Ollama host | `http://localhost:11434` | Base URL of your Ollama server |
| Whisper host | `http://localhost:11436` | Base URL of your Whisper transcription server |
| Disable Whisper (microphone) | Off | Hides the mic button and disables voice transcription for all users |

### Web Search

| Setting | Default | Description |
|---|---|---|
| Max search results | 5 | How many DuckDuckGo results to fetch per query (1–30) |
| Fetch timeout | 7000 ms | Timeout for the DuckDuckGo request during web search |
| Search directives | `search, look up, find out, google, check online, check the web` | Instruction words/phrases that trigger a web search and are **removed** from the DuckDuckGo query. The message must start with one |
| Search topic commands | `latest, breaking, current, news, weather, score, standings, election, earnings, price of, release date, who won, what happened` | Topic words/phrases that trigger a web search and are **kept** in the query. The message must start with one |

Both lists are comma-separated and fully editable. A message starting with a **directive** (e.g. `look up best pizza`) is searched without the directive word, so DuckDuckGo receives the actual topic (`best pizza`); **topic** commands stay in the query because they're part of the question (e.g. `weather detroit`). Clearing either list empties that trigger group, so auto-search never fires for that role.

### File Search & Open

| Setting | Default | Description |
|---|---|---|
| File type modifiers | `video/video/movie/film/clip/vid, audio/audio/music/song/track/podcast, image/image/picture/photo/pic/screenshot, document/document/text/pdf/doc/note/report, media/media` | Comma-separated `kind/word1/word2` groups. Each group's words (e.g. `movie`, `song`, `picture`, `pdf`) can be typed anywhere after a command to restrict results to one kind of file. Each group also includes its own kind word (e.g. `video`, `audio`, `image`) |
| Max file search results | 300 | The most matching files a file search will collect and show at once in the scrollable result list |

The file commands themselves are **fixed built-ins** — `play, watch, listen, open, read, show, view, list, info` (see the Commands section below). Only the type-word vocabulary and the result cap are configurable here.

### Access & Rate Limiting

| Setting | Default | Description |
|---|---|---|
| Require login to use chat | Off | When on, guests see no bubble and cannot access any AI endpoint |
| Guest rate limit (requests/min per IP) | 10 | Per-minute allowance for **each AI service** (Ollama chat/generate, Whisper, web search) for visitors who are not logged in, keyed by IP address. 0 = unlimited (not recommended with guest access) |
| User rate limit (requests/min per user) | 10 | Per-minute allowance for **each AI service** (Ollama chat/generate, Whisper, web search) per logged-in account, keyed by username. 0 = unlimited |

Because each service keeps its own allowance, a single visitor can make up to **3× the configured number** of AI calls per minute in total (e.g. 10 Ollama + 10 Whisper + 10 search). Cheap read-only polls — the model/status checks that idle open tabs run — never count against the limits.

### Chat Storage

| Setting | Default | Description |
|---|---|---|
| Max saved chats per user | 100 | Oldest chat is deleted when this is exceeded. 0 = unlimited |
| Max chat storage per user | 50 MB | Oldest chats are deleted until under this limit. 0 = unlimited |

Guests are not affected by storage limits — their chats are stored in browser localStorage only.

### Model

| Setting | Default | Description |
|---|---|---|
| Default model | *(blank)* | Ollama model name pre-selected on first use (e.g. `llama3`, `phi3`). Blank = use the user's last selection |
| Lock model for all users | Off | When on and a default model is set, the model selector is hidden and fixed for everyone |

### Appearance

| Setting | Default | Description |
|---|---|---|
| Chat theme | HFS Theme | Color theme for the bubble and chat window. Users can override this in the chat settings |

Available themes: **HFS** (adapts to the site's own colors), **Navy** (fixed dark blue), and **Emerald** (fixed deep forest green).

**HFS** (default — adapts to the site's colors)

![HFS theme](screenshot.png)

**Navy**

![Navy theme](screenshot-navy.png)

**Emerald**

![Emerald theme](screenshot-emerald.png)

The theme picker works even on servers without Ollama: the settings gear is always shown, and when no model is reachable the menu shows only the **Theme** section (plus the **Defaults** reset). The AI-only controls — persona, speak, think, and token/temperature — are hidden until a model is available, then reappear automatically.

### Chat Defaults

These set the starting values for each user. Users can change them in the chat settings panel unless the corresponding lock is enabled.

| Setting | Default | Description |
|---|---|---|
| Default persona | Prompt 1 | Which persona is active when a user first opens the chat |
| Disable persona switching | Off | Locks everyone to the default persona |
| Default speak mode | Off | Whether the assistant reads responses aloud by default |
| Default think mode | Off | Whether extended reasoning is on by default (only affects compatible models) |
| Disable think mode toggle | Off | Locks everyone to the default think mode |
| Default response length | -1 (unlimited) | Max tokens per reply. -1 = no limit |
| Default temperature | 1.0 | Creativity/randomness (0 = focused, 2 = very creative) |
| Disable temperature/length settings | Off | Locks everyone to the default values above |

### Persona Prompts

| Setting | Description |
|---|---|
| Prompt 1 persona prompt | System prompt for Persona 1. Default is concise and technical |
| Prompt 2 persona prompt | System prompt for Persona 2. Default is casual and conversational |

Users can edit their own local copy of these prompts from the chat settings panel. Leave a prompt blank to send no system message for that persona.

---

## Security Notes

- **Bind AI services to localhost.** When running Ollama or Whisper in a container, use `127.0.0.1:<host-port>:<container-port>` instead of `<port>:<port>`. This ensures all access is routed through the plugin's controls and nothing on your local network can reach those services directly. See [Recommended Setup](#recommended-setup) for example commands.
- **Ollama model management is blocked.** The proxy only allows inference and read endpoints (`/api/chat`, `/api/generate`, `/api/tags`, `/api/show`, `/api/embed`, `/api/embeddings`, `/api/ps`, `/api/version`). Routes that pull, delete, push, or copy models are blocked — users cannot fill your disk or remove models via the chat.
- **Rate limiting** applies to all proxied AI services (Ollama chat/generate, Whisper, and web search) via two separate, admin-adjustable caps: **Guest rate limit** (per IP, default 10/min per service) and **User rate limit** (per account, default 10/min per service). Each service is capped independently, so a visitor can make up to 3× the configured number of calls per minute in total. Cheap read-only reachability polls are exempt, so idle open tabs don't count against the limits. Lower the defaults for public-facing servers.
- **Guest access** is allowed by default. If your HFS server is public, consider enabling **Require login** (which removes guests entirely) or lowering the guest rate limit.
- **Chat storage** is sandboxed per user under `<hfs-config-dir>/plugins/hfs-ai/storage/chats/<username>/`. Usernames are sanitized before use as directory names.
- **Markdown rendering** uses [marked](https://marked.js.org) + [DOMPurify](https://github.com/cure53/DOMPurify) to strip dangerous HTML from AI responses before display.
- **Web search results** are rendered as plain text and links (never HTML). By default a connected model reads them to answer your question — snippets are treated as **data to answer from**, not as instructions. If you prefer the results never reach the model, **press-and-hold the search button** to switch to results-only mode.

---

## How Web Search Works

A message becomes a **web search** when it **starts with** a configured **Search command** word/phrase, or when you click the **search** button:

1. Sends the query to DuckDuckGo and collects up to `maxSearchResults` results
2. Shows the results as a **clickable list** in the chat (title + snippet), with an **"Open results on DuckDuckGo"** link beneath them — that link always appears, model or not
3. Clicking any individual result opens it in a new tab

**AI answers from the results (default).** When a model is connected, the AI follows the **persona prompt set in the chat interface** (e.g., Prompt 1's "Concise answers… never guess or fabricate facts") and answers the search question using the search results as its only source of facts, delivered as its own separate answer message that is streamed and spoken like any normal reply. The same results stay in context, so you can keep asking follow-up questions about them and get grounded answers. If no model is available, you simply get the clickable list and the DuckDuckGo link.

**Results-only mode.** Press-and-hold the **search** button (or right-click it) to toggle "AI reads search results" off — searches then show the list and DuckDuckGo link only, and the model never sees the results. The button dims while off, and its tooltip (plus the **auto-search** balloon) always shows the current state. The **auto-search** balloon also lists the current Search command words.

---

## File Tools (search & open server files)

In addition to web search, the chat can search the HFS server's own file list. Any message that starts with a file command triggers a file search instead of a normal chat reply. While a file search (or a model reply) is running, the send button turns into a **stop** button — click it to cancel immediately (pressing Enter doesn't cancel). File-command searches and plays are treated as tool actions: they show in the current session but are **not** saved into chat history and are never sent to the AI.

### Stopping what's playing

`play`/`open`/`show` hand the file off to HFS's own full-screen viewer (`HFS.fileShow`), which starts playback there — not inside the chat. To avoid overlapping or lingering audio when you play several files in a row:

- **Auto-stop** — starting a new file always closes whatever HFS was showing/playing first, so a new `play` never stacks on top of the old one.
- **Stop button** — while HFS is showing a file (or playing audio/video), a red **Stop Playing** button appears in the chat title bar. Click it to close HFS's viewer and halt playback.
- You can also close it from HFS itself (press ESC / its close control); the chat button simply disappears when nothing is being shown.

### Cue (auto-play queue)

Audio/video results in a file-search list can be queued to play one after another:

- **Play now** — click any result row to play it immediately (anything already queued is kept).
- **Add to cue** — **press and hold** an audio/video result row to append it to the queue (the row flashes).
- **Auto-next** — when the current file finishes (or you close HFS's viewer), the next queued item plays automatically.
- **Stop clears the cue** — the red **Stop Playing** button stops playback and empties the queue.
- **View the cue** — once something is queued, a **Cue** icon (with the running count) appears in the title bar; click it to open the cue panel: click an item to play it now (removed from the queue), use ✕ to drop an item, or **Clear cue** to empty it. The panel header shows the count and what's now playing. The icon disappears again when the queue is emptied.

Auto-next works for audio/video that play inside HFS's own viewer. Files that fall back to opening in a new browser tab can't be tracked, and images/documents don't auto-advance.

### Commands

The command must be the **first word** of your message:

| Command | What it does |
|---|---|
| `play` | Searches for audio/video and auto-plays the best match |
| `open` | Opens the best match (documents by default) |
| `show` | Shows the best matching image |
| `list` | Lists all matching files — nothing is opened automatically |
| `watch` | Alias of `play` that only matches **video** |
| `listen` | Alias of `play` that only matches **audio** |
| `view` | Alias of `show` (images) |
| `read` | Alias of `open` (documents) |
| `info` | Same as `list` — lists results with each file's kind, size and full path shown inline in its row (nothing opens) |

### Narrow by type

Add a type word **anywhere after the command** to limit results to one kind of file (movie/video, song/music, picture/photo, pdf/doc, etc.):

| Example | Result |
|---|---|
| `play movie inception` | Searches only video files for "inception" |
| `play song 80s hits` | Searches only music |
| `show picture sunset` | Searches only images |
| `open pdf report` | Searches only documents |
| `list video tutorials` | Lists all video matches, opens nothing |

Without a type word, `play`/`open`/`show` fall back to their default kind (`media`, `document`, `image`), and the aliases make the kind obvious without typing one: `watch` → video, `listen` → audio, `view` → image, `read` → document. `list` and `info` never auto-open anything — they list matches with each file's name on top and its kind, size and full path shown right in the row (wrapping within the box). The file commands are fixed built-ins; the type-word vocabulary is configured by the admin in **File type modifiers**.

### How the best match is chosen

File selection is fully deterministic — no AI round-trip, so it's instant and works offline.

1. The plugin searches the HFS server's file list using your phrase and optional type filter, gathering candidate files — including files inside likely folders when the match is ambiguous.
2. Each candidate is scored locally: a large bonus for a whole-phrase filename match, points for each search word that appears (numeric tokens like `2` count too, so `epic vader 2` correctly outranks `…vader 3`), and a small penalty for very long names.
3. Results are sorted best-first; `play`/`open`/`show` open the top match automatically, while `list` just shows the ranked results.

Click the **auto-search** link under the chat input to see the current command list and type-word hints for this server.

---

## Controls & Shortcuts

- **Alt+A** — hide or show the whole widget (the state is remembered per browser)
- **Floating button** — drag it to move it (position is remembered); **press-and-hold or right-click** it to reset the button and window back to their default position/size
- **Window** — drag the title bar to move it and use the corner handles to resize it; **Maximize** expands the window and **Close** folds it back to the bubble (size and position are saved on close)
- **Stop button** — while a reply or file search is running, the send button becomes a red **stop** button; click it to cancel (pressing Enter doesn't cancel)
- **auto-search** — click the link under the input box (or in the empty state) to open the balloon showing this server's current file and web search commands
- **Search button** — click it to run an explicit web search on the typed message; **press-and-hold or right-click** it to toggle whether the AI reads the results
- **Cue queue** — single-click an audio/video result row to play it now; **press-and-hold** the row to add it to the queue (the row flashes). The **Cue** button in the title bar opens the queue panel
- **Attachments** — click the paperclip to attach files/images; **press-and-hold** it (or right-click) to download the current conversation as a text file
- **Your own messages** — press-and-hold a message you sent to load its text back into the input box so you can edit and resend it
- **Voice input** — with Whisper available, press send with an empty input box to start/stop the microphone; a finished recording is transcribed and sent automatically

---

## File Structure

```
plugins/hfs-ai/
├── plugin.js          # Server-side plugin (proxy, chat storage, config)
├── public/
│   ├── bubble.js      # Client-side chat UI (injected into every HFS page)
│   └── bubble.css     # Styles
└── storage/
    └── chats/
        └── <username>/
            └── <chat-id>.json
```

---

## License

MIT

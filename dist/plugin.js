// ── hfs-ai plugin ────────────────────────────────────────────────────────────
// Folder: <hfs-config-dir>/plugins/hfs-ai/
//
// AI assistant chat bubble for HFS with server file tools.
// Provides:
//   POST /~/ai/ollama/*      → proxies to localhost:11434 (Ollama)
//   POST /~/ai/whisper       → proxies to localhost:11436 (Whisper)
//   POST /~/ai/search        → DDG web search (returns a result list only)
//   GET  /~/ai/chats         → list user's saved chats
//   GET  /~/ai/chat/:id      → load a saved chat
//   POST /~/ai/chat/:id      → save a chat
//   DELETE /~/ai/chat/:id    → delete a chat
//
// Injects bubble.js + bubble.css into every HFS page via frontend_js/css.
// The chat can also search the server's file list and play/open/show/list
// files via commands such as "play movie inception" — the best match is
// chosen by a local filename scorer (no AI needed).
// ─────────────────────────────────────────────────────────────────────────────

exports.description = "Assistant bubble for HFS: search server files, web search, optional AI chat"
exports.version = 2.1
exports.apiRequired = 8

exports.config = {
    ollamaHost: {
        type: 'string',
        defaultValue: 'http://localhost:11434',
        label: 'Ollama host',
        helperText: 'Base URL of your Ollama server. Only needed for conversational AI replies — server file and web search work without Ollama.',
    },
    whisperHost: {
        type: 'string',
        defaultValue: 'http://localhost:11436',
        label: 'Whisper host',
        helperText: 'Base URL of your Whisper transcription server. Only needed for voice input — the mic is hidden automatically when Whisper isn\'t reachable.',
    },
    disableWhisper: {
        type: 'boolean',
        defaultValue: false,
        label: 'Disable Whisper (microphone)',
        helperText: 'When enabled, the microphone button is hidden and voice transcription is completely disabled for all users',
    },
    maxSearchResults: {
        type: 'number',
        min: 1,
        max: 30,
        defaultValue: 5,
        xs: 6,
        label: 'Max search results',
        helperText: 'How many DuckDuckGo results to fetch per query',
    },
    fetchTimeout: {
        type: 'number',
        min: 500,
        defaultValue: 7000,
        xs: 6,
        label: 'Fetch timeout',
        unit: 'ms',
        helperText: 'Timeout for web page fetches during search',
    },

    // ── Appearance ──────────────────────────────────────────────────────────
    chatTheme: {
        type: 'select',
        defaultValue: 'hfs',
        label: 'Chat theme',
        options: [
            { value: 'hfs',     label: 'HFS Theme'      },
            { value: 'navy',    label: 'Navy Theme'     },
            { value: 'emerald', label: 'Emerald Theme'  },
        ],
        helperText: 'Color theme for the AI chat bubble/panel. Users can override this in the chat settings.',
    },

    // ── Chat defaults ──────────────────────────────────────────────────────────
    requireLogin: {
        type: 'boolean',
        defaultValue: false,
        label: 'Require login to use chat',
        helperText: 'When enabled, guests see no bubble icon and cannot access the chat or the Ollama/Whisper proxy at all. When disabled, guests can chat and are identified by IP for rate limiting.',
    },
    guestRateLimit: {
        type: 'number',
        min: 0,
        defaultValue: 10,
        label: 'Guest rate limit (requests/min per IP)',
        helperText: 'Limits AI calls (Ollama, Whisper, web search) for visitors who are not logged in, keyed by their IP address. 0 = unlimited (not recommended if guest access is allowed).',
    },
    userRateLimit: {
        type: 'number',
        min: 0,
        defaultValue: 10,
        label: 'User rate limit (requests/min per user)',
        helperText: 'Limits AI calls (Ollama, Whisper, web search) per logged-in account, keyed by username. 0 = unlimited.',
    },
    maxChatsPerUser: {
        type: 'number',
        min: 0,
        defaultValue: 100,
        xs: 6,
        label: 'Max saved chats per user',
        helperText: 'When exceeded, the oldest chat is deleted to make room for a new one. 0 = unlimited.',
    },
    maxChatStorageMB: {
        type: 'number',
        min: 0,
        defaultValue: 50,
        xs: 6,
        label: 'Max total chat storage per user (MB)',
        helperText: 'When exceeded, oldest chats are deleted until under the limit. 0 = unlimited.',
    },
    defaultModel: {
        type: 'string',
        defaultValue: '',
        label: 'Default model',
        helperText: 'Ollama model name to use by default (e.g. llama3, mistral, phi3). Leave blank to use whichever model the user last selected.',
    },
    lockModel: {
        type: 'boolean',
        defaultValue: false,
        label: 'Lock model for all users',
        helperText: 'When enabled (and a Default model is set above), users cannot switch models — the model selector is hidden and fixed to the default.',
    },
    defaultPersona: {
        type: 'select',
        defaultValue: 'prompt1',
        label: 'Default persona',
        options: [
            { value: 'prompt1', label: 'Prompt 1' },
            { value: 'prompt2', label: 'Prompt 2' },
        ],
        helperText: 'Which persona is active when a user first opens the chat',
    },
    disablePersonaSwitch: {
        type: 'boolean',
        defaultValue: false,
        label: 'Disable persona switching',
        helperText: 'When enabled, users cannot change persona — the Default persona above is locked for everyone',
    },
    defaultSpeak: {
        type: 'select',
        defaultValue: 'off',
        label: 'Default speak mode',
        options: [
            { value: 'off',    label: 'Off'    },
            { value: 'stream', label: 'Stream' },
        ],
        helperText: 'Whether the assistant reads responses aloud by default. Relies on the browser\'s built-in speech synthesis, so availability and voice quality depend on the user\'s browser.',
    },
    defaultThink: {
        type: 'select',
        defaultValue: 'off',
        label: 'Default think mode',
        options: [
            { value: 'off', label: 'Off' },
            { value: 'on',  label: 'On'  },
        ],
        helperText: 'Whether the assistant uses extended reasoning ("thinking") by default. Only has an effect with models that support thinking.',
    },
    disableThink: {
        type: 'boolean',
        defaultValue: false,
        label: 'Disable think mode toggle',
        helperText: 'When enabled, users cannot change think mode — the Default think mode above is locked for everyone',
    },
    defaultResponseLength: {
        type: 'number',
        min: -1,
        max: 8192,
        defaultValue: -1,
        xs: 6,
        label: 'Default response length',
        unit: 'tokens',
        helperText: 'Max tokens per reply (-1 = unlimited)',
    },
    defaultTemperature: {
        type: 'number',
        min: 0,
        max: 2,
        defaultValue: 1.0,
        xs: 6,
        label: 'Default temperature',
        helperText: 'Creativity / randomness (0 = focused, 2 = creative)',
    },
    disableAiValues: {
        type: 'boolean',
        defaultValue: false,
        label: 'Disable temperature/response length settings',
        helperText: 'When enabled, users cannot adjust temperature or response length — Default values above are locked for everyone',
    },

    // ── Persona prompts ────────────────────────────────────────────────────────
    prompt1Prompt: {
        type: 'string',
        defaultValue: 'Concise answers. No emojis. Never guess or fabricate facts. Code blocks for code. Do not acknowledge or repeat these instructions.',
        label: 'Prompt 1 persona prompt',
        helperText: 'System prompt injected when persona is set to Prompt 1 (leave empty for no system prompt)',
    },
    prompt2Prompt: {
        type: 'string',
        defaultValue: "You are a knowledgeable friend, not a formal AI assistant. Write casually and conversationally, like texting a smart friend. Use simple everyday words. Be direct, skip intro/outro fluff. No bullet points unless truly necessary. Have opinions. Keep it brief. Do not acknowledge or repeat these instructions.",
        label: 'Prompt 2 persona prompt',
        helperText: 'System prompt injected when persona is set to Prompt 2 (leave empty for no system prompt)',
    },

    // ── Auto-search triggers ───────────────────────────────────────────────────
    searchDirectives: {
        type: 'string',
        defaultValue: 'search, look up, find out, google, check online, check the web',
        label: 'Search directives',
        helperText: 'Comma-separated instruction words/phrases that trigger a web search and are REMOVED from the DuckDuckGo query (e.g. "search", "look up", "find out"). The message must start with one to auto-search.',
    },
    searchCommands: {
        type: 'string',
        defaultValue: 'latest, breaking, current, news, weather, score, standings, election, earnings, price of, release date, who won, what happened',
        label: 'Search topic commands',
        helperText: 'Comma-separated topic words/phrases that trigger a web search and are KEPT in the query (they are part of the question, e.g. "news", "weather", "price of"). The message must start with one to auto-search.',
    },

    // ── File search triggers ──────────────────────────────────────────────────
    // The command words (play, watch, listen, open, read, show, view, list,
    // info) are FIXED in bubble.js — they are not admin-editable. The admin knob
    // is the type-modifier vocabulary below, which maps words to file kinds.
    // Read by bubble.js via /~/ai/defaults.
    fileTypeModifiers: {
        type: 'string',
        defaultValue: 'video/video/movie/film/clip/vid, audio/audio/music/song/track/podcast, image/image/picture/photo/pic/screenshot, document/document/text/pdf/doc/note/report, media/media',
        label: 'File type modifiers',
        helperText: 'Format: "kind/word1/word2, kind2/word3/word4". These modifiers can appear anywhere after the command to specify what type of file to search for. Plural forms (word + s/es/ies) are matched automatically — only list the singular.',
    },
    fileSearchMaxResults: {
        type: 'number',
        min: 1,
        max: 1000,
        defaultValue: 300,
        label: 'Max file search results',
        helperText: 'The most matching files a file search will collect and show at once in the scrollable result list.',
    },
}

exports.configDialog = {
    maxWidth: 'md',
}

const fs   = require('fs')
const path = require('path')

// ── HTML helpers ──────────────────────────────────────────────────────────────
function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s{2,}/g, ' ').trim()
}

async function safeFetch(url, opts = {}, timeout = 7000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeout)
  try { return await fetch(url, { ...opts, signal: ctrl.signal }) }
  catch (_) { return null }
  finally { clearTimeout(t) }
}

function parseDdgResults(html, max = 4) {
  const results = []
  const titleRe   = /class="result__a"[^>]*href="[^"]*uddg=([^&"]+)/g
  const titleTxtRe = /class="result__a"[^>]*>([\s\S]*?)<\/a>/g
  const snippetRe  = /result__snippet[^>]*>([\s\S]*?)<\/a>/g
  const titles = []; const snippets = []
  let m
  while ((m = titleRe.exec(html)) !== null) {
    let url; try { url = decodeURIComponent(m[1]) } catch(_) { continue }
    if (url.startsWith('http')) titles.push({ url, title: '' })
  }
  let ti = 0
  while ((m = titleTxtRe.exec(html)) !== null && ti < titles.length)
    titles[ti++].title = stripHtml(m[1]).trim()
  while ((m = snippetRe.exec(html)) !== null)
    snippets.push(stripHtml(m[1]).trim())
  for (let i = 0; i < Math.min(titles.length, max); i++)
    results.push({ ...titles[i], snippet: snippets[i] || '' })
  return results
}

// ── Ollama endpoint allowlist ──────────────────────────────────────────────────
// Only these read/inference endpoints are proxied. Model-management endpoints
// (pull/delete/push/create/copy) are blocked to prevent disk-fill, bandwidth
// abuse, or data loss via the public proxy.
const OLLAMA_ALLOWED_PREFIXES = [
  '/api/chat',
  '/api/generate',
  '/api/tags',
  '/api/show',
  '/api/embed',
  '/api/embeddings',
  '/api/ps',
  '/api/version',
]
function isOllamaPathAllowed(p) {
  // Exact path or a sub-path of an allowed prefix only — the bare
  // startsWith(prefix) form was dropped so e.g. "/api/chatxyz" cannot match
  // "/api/chat". Every real endpoint is listed explicitly below.
  return OLLAMA_ALLOWED_PREFIXES.some(prefix => p === prefix || p.startsWith(prefix + '/'))
}

// ── Simple in-memory rate limiter ──────────────────────────────────────────────
// key -> { count, windowStart }
const rateBuckets = new Map()
function rateLimited(key, maxPerMin) {
  if (!maxPerMin || maxPerMin <= 0) return false
  const now = Date.now()
  let b = rateBuckets.get(key)
  if (!b || now - b.windowStart >= 60000) {
    b = { count: 0, windowStart: now }
    rateBuckets.set(key, b)
  }
  b.count++
  return b.count > maxPerMin
}
// Periodic cleanup so the map doesn't grow unbounded
setInterval(() => {
  const now = Date.now()
  for (const [k, b] of rateBuckets) if (now - b.windowStart >= 120000) rateBuckets.delete(k)
}, 5 * 60000)


function safeUsername(username) {
  // Strip any character that could be used for path traversal or filesystem abuse.
  // Allows letters, digits, dots, hyphens, underscores, and @ (common in email-style usernames).
  return username.replace(/[^a-zA-Z0-9@._-]/g, '_').slice(0, 64)
}

function chatsDir(storageDir, username) {
  const d = path.join(storageDir, 'chats', safeUsername(username))
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true })
  return d
}

function chatPath(storageDir, username, id) {
  // sanitise id — alphanumeric + dash/underscore only
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)
  return path.join(chatsDir(storageDir, username), safe + '.json')
}

// Enforce per-user chat count and total storage quotas by deleting the
// oldest chats (by mtime) until under the limits. `currentId` is excluded
// from deletion so a chat just saved isn't immediately removed.
function enforceChatQuota(storageDir, username, currentId, maxCount, maxMB) {
  if (!maxCount && !maxMB) return
  const dir = chatsDir(storageDir, username)
  const currentFile = currentId ? chatPath(storageDir, username, currentId) : null

  let files
  try {
    files = fs.readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const full = path.join(dir, f)
        const st = fs.statSync(full)
        return { full, mtime: st.mtimeMs, size: st.size }
      })
      .sort((a, b) => a.mtime - b.mtime) // oldest first
  } catch(_) { return }

  let totalSize = files.reduce((s, f) => s + f.size, 0)
  const maxBytes = maxMB * 1024 * 1024
  let remaining = files.length  // track count separately — never mutate the array

  for (const f of files) {
    if (f.full === currentFile) continue
    const overCount = maxCount > 0 && remaining > maxCount
    const overSize  = maxMB > 0 && totalSize > maxBytes
    if (!overCount && !overSize) break
    try {
      fs.unlinkSync(f.full)
      totalSize -= f.size
      remaining--
    } catch(_) {}
  }
}

// ── JSON response helper ──────────────────────────────────────────────────────
function jsonReply(ctx, data, status = 200) {
  ctx.stop()
  ctx.status = status
  ctx.set('Content-Type', 'application/json')
  ctx.body = JSON.stringify(data)
}

// ── Plugin init ───────────────────────────────────────────────────────────────
exports.frontend_js  = 'bubble.js'
exports.frontend_css = 'bubble.css'

exports.init = function(api) {

  // Live config getters — picks up admin panel changes without restart
  const ollamaHost    = () => api.getConfig('ollamaHost')
  const whisperHost   = () => api.getConfig('whisperHost')
  const maxDdgResults = () => api.getConfig('maxSearchResults')
  const fetchTimeout  = () => api.getConfig('fetchTimeout')

  // Rate limiting: two independent admin caps — one for logged-in users (keyed
  // by username) and one for guests (keyed by IP). Each scope (ollama / whisper
  // / search) keeps its own bucket under that cap.
  const rateLimitedFor = (ctx, username, scope) => {
    const isGuest = !username
    const who     = username || ctx.ip || 'unknown'
    const max     = api.getConfig(isGuest ? 'guestRateLimit' : 'userRateLimit')
    return rateLimited(scope + ':' + (isGuest ? 'g' : 'u') + ':' + who, max)
  }

  return {
    middleware: async (ctx) => {
      const p = ctx.path

      // ── Serve chat defaults to bubble.js ─────────────────────────────────
      if (ctx.method === 'GET' && p === '/~/ai/defaults') {
        return jsonReply(ctx, {
          requireLogin:    api.getConfig('requireLogin'),
          theme:           api.getConfig('chatTheme'),
          model:           api.getConfig('defaultModel'),
          lockModel:       api.getConfig('lockModel'),
          persona:         api.getConfig('defaultPersona'),
          speak:           api.getConfig('defaultSpeak'),
          think:           api.getConfig('defaultThink'),
          numPredict:      api.getConfig('defaultResponseLength'),
          temperature:     api.getConfig('defaultTemperature'),
          prompt1Prompt:   api.getConfig('prompt1Prompt'),
          prompt2Prompt:   api.getConfig('prompt2Prompt'),
          searchDirectives: api.getConfig('searchDirectives'),
          searchCommands:  api.getConfig('searchCommands'),
          fileTypeModifiers: api.getConfig('fileTypeModifiers'),
          fileSearchMaxResults:  api.getConfig('fileSearchMaxResults'),
          disablePersonaSwitch: api.getConfig('disablePersonaSwitch'),
          disableThink:         api.getConfig('disableThink'),
          disableAiValues:      api.getConfig('disableAiValues'),
          disableWhisper:       api.getConfig('disableWhisper'),
        })
      }

      // ── Guest block ───────────────────────────────────────────────────────
      if (api.getConfig('requireLogin') && p.startsWith('/~/ai/') && p !== '/~/ai/defaults') {
        const username = api.getCurrentUsername(ctx)
        if (!username) return jsonReply(ctx, { error: 'login required' }, 401)
      }

      // ── Ollama proxy POST /~/ai/ollama/* → localhost:11434/* ──────────────
      if (p.startsWith('/~/ai/ollama/')) {
        ctx.stop()
        const ollamaPath = p.replace('/~/ai/ollama', '')

        // username used for rate-limit keying (auth already enforced by the
        // guest block above when requireLogin is on)
        const username = api.getCurrentUsername(ctx)

        // Endpoint allowlist — block model-management routes
        if (!isOllamaPathAllowed(ollamaPath)) {
          ctx.status = 403; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'endpoint not allowed' }); return
        }

        // Rate limit — cheap read-only GETs (the periodic reachability/model
        // polls) are exempt so idle open tabs don't consume the caller's budget.
        if (ctx.method !== 'GET' && rateLimitedFor(ctx, username, 'ollama')) {
          ctx.status = 429; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'rate limit exceeded' }); return
        }

        let body = ''; let ollamaTooBig = false
        await new Promise(r => {
          ctx.req.on('data', c => { body += c; if (body.length > 10 * 1024 * 1024) ollamaTooBig = true })
          ctx.req.on('end', r)
        })
        if (ollamaTooBig) { ctx.status = 413; ctx.set('Content-Type', 'application/json'); ctx.body = JSON.stringify({ error: 'request too large' }); return }

        // No timeout for Ollama — streaming responses can take a long time
        let upstream
        try {
          upstream = await fetch(ollamaHost() + ollamaPath, {
            method: ctx.method,
            headers: { 'Content-Type': 'application/json' },
            body: body || undefined,
          })
        } catch(err) {
          ctx.status = 502; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'Ollama unreachable' }); return
        }

        if (!upstream) {
          ctx.status = 502; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'Ollama unreachable' }); return
        }

        ctx.status = upstream.status
        ctx.set('Content-Type', upstream.headers.get('content-type') || 'application/json')
        ctx.set('Transfer-Encoding', 'chunked')
        ctx.body = upstream.body
        return
      }

      // ── Whisper reachability GET /~/ai/whisper ──────────────────────────
      // Lets the chat auto-hide the mic when no Whisper server is reachable.
      if (ctx.method === 'GET' && p === '/~/ai/whisper') {
        if (api.getConfig('disableWhisper')) {
          return jsonReply(ctx, { up: false, disabled: true })
        }
        const res = await safeFetch(whisperHost() + '/v1/models', {}, 3000)
        return jsonReply(ctx, { up: !!res, disabled: false })
      }

      // ── Whisper proxy POST /~/ai/whisper → localhost:11436 ───────────────
      if (ctx.method === 'POST' && p === '/~/ai/whisper') {
        ctx.stop()

        if (api.getConfig('disableWhisper')) {
          ctx.status = 403; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'Whisper is disabled by the administrator' }); return
        }

        const username = api.getCurrentUsername(ctx)

        if (rateLimitedFor(ctx, username, 'whisper')) {
          ctx.status = 429; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'rate limit exceeded' }); return
        }

        // Pipe the raw multipart body straight through to Whisper
        let upstream
        try {
          upstream = await fetch(whisperHost() + '/v1/audio/transcriptions', {
            method: 'POST',
            headers: {
              'Content-Type': ctx.get('Content-Type') || 'multipart/form-data',
            },
            body: ctx.req,
            // @ts-ignore — Node fetch supports duplex for streaming request bodies
            duplex: 'half',
          })
        } catch(err) {
          ctx.status = 502; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'Whisper unreachable' }); return
        }

        if (!upstream) {
          ctx.status = 502; ctx.set('Content-Type', 'application/json')
          ctx.body = JSON.stringify({ error: 'Whisper unreachable' }); return
        }

        ctx.status = upstream.status
        ctx.set('Content-Type', upstream.headers.get('content-type') || 'application/json')
        ctx.body = upstream.body
        return
      }

      // ── Web search POST /~/ai/search ──────────────────────────────────────
      if (ctx.method === 'POST' && p === '/~/ai/search') {
        const username = api.getCurrentUsername(ctx)
        if (rateLimitedFor(ctx, username, 'search')) {
          return jsonReply(ctx, { error: 'rate limit exceeded' }, 429)
        }

        let body = ''; let searchTooBig = false
        await new Promise(r => {
          ctx.req.on('data', c => { body += c; if (body.length > 4 * 1024) searchTooBig = true })
          ctx.req.on('end', r)
        })
        if (searchTooBig) return jsonReply(ctx, { error: 'request too large' }, 413)
        let q; try { q = JSON.parse(body).q } catch(_) {}
        if (!q) return jsonReply(ctx, { error: 'missing query' }, 400)

        const query = q.trim()
        api.log(`[hfs-ai] search: "${query.replace(/[\r\n]/g, ' ')}"`)

        const ddgRes = await safeFetch(
          `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
          { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/120', 'Accept-Language': 'en-US,en;q=0.9' } },
          fetchTimeout()
        )
        if (!ddgRes?.ok) return jsonReply(ctx, { error: 'search failed' }, 502)

        const ddgHtml = await ddgRes.text()
        const ddgResults = parseDdgResults(ddgHtml, maxDdgResults())
        api.log(`[hfs-ai] search got ${ddgResults.length} results`)

        // Sanitise result fields — strip newlines and null bytes.
        function sanitiseField(s) {
          return (s || '').replace(/[\r\n\x00]/g, ' ').trim()
        }
        const results = ddgResults.map(r => ({
          title:   sanitiseField(r.title),
          url:     sanitiseField(r.url),
          snippet: sanitiseField(r.snippet),
        }))
        return jsonReply(ctx, { results })
      }

      // ── Chats: GET /~/ai/chats ─────────────────────────────────────────────
      if (ctx.method === 'GET' && p === '/~/ai/chats') {
        const username = api.getCurrentUsername(ctx)
        // Guests: return empty list — chat works but nothing is saved
        if (!username) return jsonReply(ctx, { chats: [] })

        const dir = chatsDir(api.storageDir, username)
        let files
        try {
          files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
        } catch(_) {
          return jsonReply(ctx, { chats: [] })
        }
        const chats = files.map(f => {
          try {
            const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
            return {
              id: f.replace('.json', ''),
              title: data.title || 'Untitled chat',
              lastActive: data.lastActive,
              messageCount: (data.messages || []).filter(m => m.role !== 'system').length
            }
          } catch(_) { return null }
        }).filter(Boolean).sort((a, b) => (b.lastActive || '') > (a.lastActive || '') ? 1 : -1)

        return jsonReply(ctx, { chats })
      }

      // ── Chat: GET /~/ai/chat/:id ───────────────────────────────────────────
      const chatGetMatch = p.match(/^\/~\/ai\/chat\/([^/]+)$/)
      if (ctx.method === 'GET' && chatGetMatch) {
        const username = api.getCurrentUsername(ctx)
        if (!username) return jsonReply(ctx, { error: 'not found' }, 404)
        const id = chatGetMatch[1]
        const file = chatPath(api.storageDir, username, id)
        if (!fs.existsSync(file)) return jsonReply(ctx, { error: 'not found' }, 404)
        try {
          const data = JSON.parse(fs.readFileSync(file, 'utf8'))
          return jsonReply(ctx, data)
        } catch(_) { return jsonReply(ctx, { error: 'corrupt chat' }, 500) }
      }

      // ── Chat: POST /~/ai/chat/:id ──────────────────────────────────────────
      const chatPostMatch = p.match(/^\/~\/ai\/chat\/([^/]+)$/)
      if (ctx.method === 'POST' && chatPostMatch) {
        const username = api.getCurrentUsername(ctx)
        // Guests: silently discard the save — chat still works session-only
        if (!username) {
          let body = ''; let guestTooBig = false
          await new Promise(r => {
            ctx.req.on('data', c => { body += c; if (body.length > 2 * 1024 * 1024) guestTooBig = true })
            ctx.req.on('end', r)
          })
          if (guestTooBig) return jsonReply(ctx, { error: 'request too large' }, 413)
          return jsonReply(ctx, { ok: true, guest: true })
        }
        const id = chatPostMatch[1]
        let body = ''
        let tooBig = false
        await new Promise(r => {
          ctx.req.on('data', c => {
            body += c
            if (body.length > 2 * 1024 * 1024) tooBig = true // 2MB cap
          })
          ctx.req.on('end', r)
        })
        if (tooBig) return jsonReply(ctx, { error: 'chat too large' }, 413)
        let data; try { data = JSON.parse(body) } catch(_) { return jsonReply(ctx, { error: 'invalid json' }, 400) }
        data.lastActive = new Date().toISOString()
        const file = chatPath(api.storageDir, username, id)
        fs.writeFileSync(file, JSON.stringify(data, null, 2))
        enforceChatQuota(api.storageDir, username, id, api.getConfig('maxChatsPerUser'), api.getConfig('maxChatStorageMB'))
        api.log(`[hfs-ai] saved chat "${id}" for ${username}`)
        return jsonReply(ctx, { ok: true })
      }

      // ── Chat: DELETE /~/ai/chat/:id ────────────────────────────────────────
      const chatDelMatch = p.match(/^\/~\/ai\/chat\/([^/]+)$/)
      if (ctx.method === 'DELETE' && chatDelMatch) {
        const username = api.getCurrentUsername(ctx)
        // Guests have nothing stored, nothing to delete
        if (!username) return jsonReply(ctx, { ok: true })
        const id = chatDelMatch[1]
        const file = chatPath(api.storageDir, username, id)
        if (fs.existsSync(file)) fs.unlinkSync(file)
        return jsonReply(ctx, { ok: true })
      }
    }
  }
}

// public/bubble.js
'use strict';
(function () {

// ── Constants ───────────────────────────────────────────────────────────────
const AI               = '/~/ai'
const OLLAMA_HOST      = AI + '/ollama'
const WHISPER_URL      = AI + '/whisper'
const WHISPER_MODEL    = 'Systran/faster-whisper-small'
const SILENCE_THRESHOLD = 0.015
const SILENCE_GRACE_MS  = 1500
const IMAGE_MAX_PX     = 1280
const IMAGE_QUALITY    = 0.85
const SAVE_DEBOUNCE    = 2000
const MAX_HISTORY_MSGS = 40
const GROUND_SNIPPET   = 300   // per-result snippet length fed to the model for grounding
const LS               = localStorage
const LS_CHATS_KEY     = 'ai_guest_chats'

const LANG_EXT = {
  js: 'js', javascript: 'js', ts: 'ts', typescript: 'ts',
  py: 'py', python: 'py', html: 'html', css: 'css',
  json: 'json', sh: 'sh', bash: 'sh', yaml: 'yaml',
  yml: 'yml', md: 'md', xml: 'xml', sql: 'sql',
  csv: 'csv', txt: 'txt',
}

// ── File command system ──────────────────────────────────────────────────
// File commands are a fixed, built-in vocabulary (behavior lives in
// COMMAND_BEHAVIOR below). Admins tune the TYPE words via fileTypeModifiers.
const FILE_COMMANDS = ['play', 'watch', 'listen', 'open', 'read', 'show', 'view', 'list', 'info']
let FILE_TYPE_MODIFIERS = {
  video: ['video', 'movie', 'film', 'clip', 'vid'],
  audio: ['audio', 'music', 'song', 'track', 'podcast'],
  image: ['image', 'picture', 'photo', 'photograph', 'pic', 'img', 'screenshot', 'snapshot'],
  document: ['document', 'text', 'pdf', 'doc', 'note', 'report', 'paper', 'spreadsheet', 'presentation'],
  media: ['media'],
}
const COMMAND_BEHAVIOR = {
  play:   { autoOpen: true,  defaultKind: 'media' },
  open:   { autoOpen: true,  defaultKind: 'document' },
  show:   { autoOpen: true,  defaultKind: 'image' },
  list:   { autoOpen: false, defaultKind: null },
  // Kind-implying aliases so no type word is needed (watch = play video, etc.)
  watch:  { autoOpen: true,  defaultKind: 'video' },
  listen: { autoOpen: true,  defaultKind: 'audio' },
  view:   { autoOpen: true,  defaultKind: 'image' },
  read:   { autoOpen: true,  defaultKind: 'document' },
  // info reports the best match's path/size/kind without opening it.
  info:   { autoOpen: false, defaultKind: null },
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Common plural forms of a configured type word, so a modifier matches both
// "video" and "videos" (or "picture"/"pictures") without the admin having to
// list each form. Matching only; the help chips render "word(s)" instead.
function pluralForms(word) {
  const w = String(word || '').toLowerCase().trim()
  if (!w) return []
  const forms = [w]
  const add = form => { if (form && form !== w && !forms.includes(form)) forms.push(form) }
  if (/(s|x|z|ch|sh)$/.test(w)) add(w + 'es')          // bus -> buses, class -> classes
  else if (/[^aeiou]y$/.test(w)) add(w.slice(0, -1) + 'ies') // story -> stories
  else add(w + 's')                                     // video -> videos, photo -> photos
  return forms
}

function buildModifierPatterns() {
  const patterns = {}
  for (const [kind, words] of Object.entries(FILE_TYPE_MODIFIERS)) {
    patterns[kind] = words.map(w => ({
      re: new RegExp('\\b(?:' + pluralForms(w).map(escapeRegex).join('|') + ')\\b', 'i'),
      word: w
    }))
  }
  return patterns
}
let MODIFIER_PATTERNS = buildModifierPatterns()

// ── State ──────────────────────────────────────────────────────────────────
let ollamaModel    = (LS.getItem('ai_model') || '').replace(/:latest$/i, '')
let chatTheme      = LS.getItem('ai_theme') ?? null
// Theme keys that have a palette in bubble.css (matched via [data-ai-theme]).
// Unknown/stale values fall back to the default 'hfs' (site-matching) palette.
const AI_THEMES = ['hfs', 'navy', 'emerald']
let personaMode    = LS.getItem('ai_persona') ?? null
let speakMode      = LS.getItem('ai_speak') ?? null
let thinkMode      = LS.getItem('ai_think') ?? null
let numPredict     = LS.getItem('ai_numpredict') !== null ? parseInt(LS.getItem('ai_numpredict'), 10) : null
let temperature    = LS.getItem('ai_temp') !== null ? parseFloat(LS.getItem('ai_temp')) : null
let aiOnline       = false   // Ollama (AI chat) reachability, refreshed by checkStatus()
let whisperOnline  = false   // Whisper (voice input) reachability, refreshed by checkWhisper()

// ── Search grounding state ──────────────────────────────────────────────
// groundResults: when on (default), a model (if reachable) reads the web
// results and writes an answer beneath them; press-and-hold the search button
// toggles it. lastSearch: the most recent web search { query, results }, kept
// so plain follow-up questions can be answered against the same results.
let groundResults = LS.getItem('ai_ground') !== 'off'
let lastSearch    = null

let SRV = { persona: 'prompt1', speak: 'off', think: 'off', numPredict: -1, temperature: 1.0, theme: 'hfs' }
let SERVER_PROMPT1_PROMPT = ''
let SERVER_PROMPT2_PROMPT = ''
let PERSONA_PROMPTS = { prompt1: '', prompt2: '' }

// Auto-search triggers are split by role. "Directives" (search, look up, find
// out…) only ask for a search and are stripped from the query; "topic commands"
// (news, weather, price of…) are part of the question and are kept in it.
let SEARCH_TOPIC     = buildDefaultSearchPatterns('latest,breaking,current,news,weather,score,standings,election,earnings,price of,release date,who won,what happened')
let SEARCH_DIRECTIVE = buildDefaultSearchPatterns('search,look up,find out,google,check online,check the web')

let FILE_SEARCH_TOTAL = 300   // admin max: matches collected & shown in the result list

let panelOpen      = false
let isMaximized    = false
let winFitSaved    = null    // inline window geometry saved while a keyboard fit is active
let viewportFitQueued = false
let stableVvHeight = 0       // visual viewport height while no keyboard is up
let history        = []
let attachments    = []
let isStreaming    = false
let abortCtrl      = null
let currentChatId  = null
let chatList       = []
let saveTimer      = null
let historyOpen    = false
let userScrolledUp = false
let isGuest        = false
let uiVisible      = true
let isDragging     = false
let dragOffX = 0, dragOffY = 0
let confirmResolve = null
let editingPersona = null

// ── Cue (auto-play queue) state ─────────────────────────────────────────
let playCue        = []      // media files queued to play after the current one
let cueNow         = null    // media entry currently open in the HFS viewer
let cueMediaActive = false   // current viewer item is tracked media (advance on close/end)
let cueSuppress    = false   // ignore the next viewer-close caused by our own switch/stop
let cueSuppressT   = null
let cuePanelOpen   = false

let ttsBuffer = '', ttsQueue = [], ttsSpeaking = false, ttsActive = false
let micActive = false, micStream = null, mediaRec = null, audioChunks = []
let audioCtx = null, analyser = null, silTimer = null, speechHeard = false

// ── DOM helpers ────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id)

function on(id, ev, fn) {
  const el = $(id)
  if (el) el.addEventListener(ev, fn)
}

function escHtml(t = '') {
  return String(t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// Shared code-block markup used by both the marked renderer and the no-marked
// fallback, so the Copy/Download chrome can never drift between them.
function codeBlockHTML(safeCode, safeLang) {
  return (
    `<div class="ai-code-block"><pre><code class="language-${safeLang}">${safeCode}</code></pre>` +
    `<div class="ai-code-hdr"><span>${safeLang}</span>` +
    // No inline onclick here: the buttons are wired by a delegated click
    // listener on the messages container (see wire()). Inline handlers would be
    // stripped by DOMPurify and were also interpolating the model-controlled
    // language token into a JS string — delegation avoids both problems.
    `<button type="button" class="ai-copy-btn" data-ai-code-action="copy">Copy</button>` +
    `<button type="button" class="ai-copy-btn" data-ai-code-action="download">Download</button>` +
    `</div></div>`
  )
}

function formatBytes(b) {
  if (b < 1024) return b + ' B'
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB'
  return (b / 1048576).toFixed(1) + ' MB'
}

// ── marked.js loader ──────────────────────────────────────────────────────
let markedReady = null
let purifyReady = null

function loadDOMPurify() {
  if (purifyReady) return purifyReady
  purifyReady = new Promise(resolve => {
    if (window.DOMPurify) return resolve(true)
    const s = document.createElement('script')
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.5/purify.min.js'
    s.integrity = 'sha384-mX3+OGyRZ5x1s8ikABCJGDOuL7Vc6+V1MHk5fMIX2b/4Kl5ABqGjqYiP9CXifz'
    s.crossOrigin = 'anonymous'
    s.onload  = () => resolve(true)
    s.onerror = () => resolve(false)
    document.head.appendChild(s)
  })
  return purifyReady
}

function loadMarked() {
  if (markedReady) return markedReady
  markedReady = new Promise(resolve => {
    if (window.marked) { configureMarked(); return resolve(true) }
    const s = document.createElement('script')
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/marked/9.1.6/marked.min.js'
    s.integrity = 'sha384-s6kP3Bv0CfX7gRMQJzlZzVGz7jX5ItJg9sOHYiS5MUgQ4s1kqCOHqJJuSjLIz+'
    s.crossOrigin = 'anonymous'
    s.onload = () => { configureMarked(); resolve(true) }
    s.onerror = () => resolve(false)
    document.head.appendChild(s)
  })
  return markedReady
}

function configureMarked() {
  if (!window.marked) return
  window.marked.setOptions({
    breaks: true,
    gfm: true,
    headerIds: false,
    mangle: false,
  })
  const renderer = new window.marked.Renderer()
  renderer.code = function (code, lang) {
    return codeBlockHTML(escHtml(code), escHtml(lang || 'code'))
  }
  window.marked.use({ renderer })
}

function renderMd(text) {
  // The marked pipeline must always be paired with DOMPurify: marked passes raw
  // HTML through unsanitized, so this path is only used when BOTH libraries are
  // present. If either failed to load (blocked CDN, SRI mismatch, offline), fall
  // back to fallbackRenderMd, which escapes everything before building HTML —
  // safe to inject regardless of sanitizer availability.
  if (window.marked && window.DOMPurify) {
    try {
      return window.DOMPurify.sanitize(window.marked.parse(text))
    } catch (_) {}
  }
  return fallbackRenderMd(text)
}

function fallbackRenderMd(text) {
  const codeBlocks = []
  let html = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length
    codeBlocks.push({ lang: lang || '', code: code.replace(/\n$/, '') })
    return `\x02CB${idx}\x02`
  })
  html = escHtml(html)
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>')
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  html = html.replace(/\*(\S(?:.*?\S)?)\*/g, '<em>$1</em>')
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>')
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>')
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>')
  html = html.replace(/^[-*] (.+)$/gm, '<li>$1</li>')
  html = html.replace(/(<li>.*<\/li>\n?)+/g, m => `<ul>${m}</ul>`)
  html = html.replace(/\n/g, '<br>')
  html = html.replace(/\x02CB(\d+)\x02/g, (_, idx) => {
    const { lang, code } = codeBlocks[idx]
    return codeBlockHTML(escHtml(code), escHtml(lang || 'code'))
  })
  return html
}

// ── Code block actions ────────────────────────────────────────────────────
window.aiCopyCode = function (btn) {
  const code = btn.closest('.ai-code-block').querySelector('code')
  const text = code.textContent || ''
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text)
      .then(() => flashBtn(btn, 'Copied!', 'Copy'))
      .catch(() => copyFallback(text, btn))
  } else {
    copyFallback(text, btn)
  }
}

function copyFallback(text, btn) {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
  document.body.appendChild(ta)
  ta.focus()
  ta.select()
  try { document.execCommand('copy'); flashBtn(btn, 'Copied!', 'Copy') }
  catch (_) { flashBtn(btn, 'Failed', 'Copy') }
  document.body.removeChild(ta)
}

function flashBtn(btn, label, restore, ms = 1500) {
  btn.textContent = label
  setTimeout(() => { btn.textContent = restore }, ms)
}

window.aiDownloadCode = function (btn, lang) {
  const code = btn.closest('.ai-code-block').querySelector('code')
  const text = code.textContent || ''
  if (!lang) {
    // Delegated calls don't carry the language token; read it from the code
    // element's `language-*` class instead (never from an inline JS string).
    const m = /(?:^|\s)language-([^\s]+)/.exec(code.className || '')
    lang = m ? m[1] : ''
  }
  const ext  = LANG_EXT[(lang || '').toLowerCase()] || 'txt'
  mobileDownload(text, `code.${ext}`, 'text/plain')
}

function mobileDownload(text, filename, mime) {
  try {
    const blob = new Blob([text], { type: mime })
    const url  = URL.createObjectURL(blob)
    const a    = Object.assign(document.createElement('a'), { href: url, download: filename })
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 3000)
  } catch (err) {
    showError('Download failed: ' + err.message)
  }
}

// ── History capping ──────────────────────────────────────────────────────
function cappedHistory() {
  const sys  = history.filter(m => m.role === 'system')
  const msgs = history.filter(m => m.role !== 'system')
  const kept = msgs.slice(-MAX_HISTORY_MSGS)
  return [...sys, ...kept]
}

// ── Build HTML ────────────────────────────────────────────────────────────
function buildHTML() {
  const root = document.createElement('div')
  root.id = 'hfs-ai-root'
  root.innerHTML = `
<button id="hfs-ai-btn" title="Assistant&#10;Alt+A — Hide / Show&#10;Hold or Right-Click — Reset Position">
  <svg viewBox="0 0 24 24"><rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/><circle cx="9" cy="14" r="1.5" fill="#fff" stroke="none"/><circle cx="15" cy="14" r="1.5" fill="#fff" stroke="none"/><path d="M9 18h6"/></svg>
  <div class="ai-online-dot" id="ai-dot"></div>
</button>

<div id="hfs-ai-window">
  <div id="hfs-ai-titlebar">
    <div class="ai-window-title">
      <svg viewBox="0 0 24 24"><rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/><circle cx="9" cy="14" r="1.5" fill="#5b8af5" stroke="none"/><circle cx="15" cy="14" r="1.5" fill="#5b8af5" stroke="none"/><path d="M9 18h6"/></svg>
      <span id="hfs-ai-model-name">${escHtml(ollamaModel)}</span>
      <button class="ai-hdr-btn" id="ai-model-trigger" title="Switch Model">
        <svg class="ai-model-caret" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
    </div>
    
    <div class="ai-titlebar-actions">
      <!-- Visible while HFS is showing/playing a file (.dialog-backdrop.file-show is open) -->
      <button class="ai-hdr-btn ai-stopshow-btn" id="ai-stopplay-btn" title="Stop Playing" style="display:none">
        <svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/></svg>
      </button>
      <!-- Only shown once items are queued -->
      <button class="ai-hdr-btn" id="ai-cue-btn" title="Cue" style="display:none">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
        <span class="ai-cue-count" id="ai-cue-count">0</span>
      </button>
      <!-- Always available: appearance (theme) is configurable even without a
           model; the model-only sections are hidden while Ollama is offline. -->
      <button class="ai-hdr-btn" id="ai-settings-btn" title="Settings">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v2M12 20v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M2 12h2M20 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
      </button>
      <button class="ai-hdr-btn" id="ai-history-btn" title="Chat History">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      </button>
      <button class="ai-hdr-btn" id="ai-newchat-btn" title="New Chat">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
      </button>
    </div>
    
    <div class="ai-window-controls">
      <button class="ai-win-btn" id="ai-maximize-btn" title="Maximize">
        <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>
      </button>
      <button class="ai-win-btn" id="ai-close-btn" title="Close">
        <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
  </div>

  <!-- Model popover -->
  <div id="hfs-ai-model-pop">
    <div class="ai-model-pop-hdr">Select Model</div>
    <div id="ai-model-list"></div>
  </div>

  <!-- Settings dropdown -->
  <div class="ai-dd ai-settings-dd" id="ai-settings-dd">
    <div id="ai-persona-section">
      <div class="ai-dd-hdr">Persona</div>
      <div class="ai-dd-opt" data-persona="prompt1">
        <span class="ai-dd-label">Prompt 1</span>
        <span class="ai-dd-desc" id="ai-persona-desc-prompt1">Concise Technical</span>
        <button class="ai-prompt-edit-btn" data-edit-persona="prompt1" title="Edit prompt">✎</button>
      </div>
      <div class="ai-dd-opt" data-persona="prompt2">
        <span class="ai-dd-label">Prompt 2</span>
        <span class="ai-dd-desc" id="ai-persona-desc-prompt2">Casual Friend</span>
        <button class="ai-prompt-edit-btn" data-edit-persona="prompt2" title="Edit prompt">✎</button>
      </div>
      <div id="ai-prompt-editor" style="display:none;padding:8px;border-top:1px solid var(--ai-border);margin-top:6px">
        <div class="ai-settings-lbl" id="ai-prompt-editor-label">Edit prompt</div>
        <textarea id="ai-prompt-editor-text" rows="4" style="width:100%;box-sizing:border-box;resize:vertical;background:var(--ai-surface2);color:var(--ai-text);border:1px solid var(--ai-border);border-radius:4px;padding:6px;font-size:12px"></textarea>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button id="ai-prompt-editor-save" class="ai-btn">Save</button>
          <button id="ai-prompt-editor-reset" class="ai-btn">Reset to default</button>
          <button id="ai-prompt-editor-cancel" class="ai-btn">Cancel</button>
        </div>
      </div>
    </div>
    <div id="ai-speak-section">
      <div class="ai-dd-hdr" style="border-top:1px solid var(--ai-border);margin-top:6px;padding-top:10px">Speak</div>
      <div class="ai-dd-opt" data-speak="off"><span class="ai-dd-label">Speak Off</span><span class="ai-dd-desc">No Speaking</span></div>
      <div class="ai-dd-opt" data-speak="stream"><span class="ai-dd-label">Stream Speak</span><span class="ai-dd-desc">Reads While Generating</span></div>
    </div>
    <div id="ai-think-section">
      <div class="ai-dd-hdr" style="border-top:1px solid var(--ai-border);margin-top:6px;padding-top:10px">Think Mode</div>
      <div class="ai-dd-opt" data-think="off"><span class="ai-dd-label">Think Off</span><span class="ai-dd-desc">Standard Response</span></div>
      <div class="ai-dd-opt" data-think="on"><span class="ai-dd-label">Think On</span><span class="ai-dd-desc">Extended Reasoning</span></div>
    </div>
    <div class="ai-dd-hdr" style="border-top:1px solid var(--ai-border);margin-top:6px;padding-top:10px">Theme</div>
    <div class="ai-dd-opt" data-theme="hfs"><span class="ai-dd-label">HFS Theme</span><span class="ai-dd-desc">Match Site</span></div>
    <div class="ai-dd-opt" data-theme="navy"><span class="ai-dd-label">Navy Theme</span><span class="ai-dd-desc">Fixed Navy</span></div>
    <div class="ai-dd-opt" data-theme="emerald"><span class="ai-dd-label">Emerald Theme</span><span class="ai-dd-desc">Deep Green</span></div>
    <div id="ai-values-section">
      <div class="ai-dd-hdr" style="border-top:1px solid var(--ai-border);margin-top:6px;padding-top:10px">Settings</div>
      <div class="ai-settings-section">
        <div class="ai-settings-lbl">Response (tokens, -1 = unlimited)</div>
        <input type="number" id="ai-np-input" min="-1" max="8192" step="1"
          style="width:100%;box-sizing:border-box;background:var(--ai-surface2);color:var(--ai-text);border:1px solid var(--ai-border);border-radius:4px;padding:6px;font-size:12px">
      </div>
      <div class="ai-settings-section">
        <div class="ai-settings-lbl">Temperature (0 – 2)</div>
        <input type="number" id="ai-tmp-input" min="0" max="2" step="0.05"
          style="width:100%;box-sizing:border-box;background:var(--ai-surface2);color:var(--ai-text);border:1px solid var(--ai-border);border-radius:4px;padding:6px;font-size:12px">
      </div>
    </div>
    <div class="ai-settings-section" style="flex-direction:row;gap:6px">
      <button class="ai-proj-btn danger" onclick="aiResetDefaults()" style="flex:1">Defaults</button>
    </div>
  </div>

  <!-- Cue (play queue) panel -->
  <div class="ai-dd ai-cue-panel" id="ai-cue-panel">
    <div class="ai-dd-hdr" id="ai-cue-hdr">Cue</div>
    <div id="ai-cue-now" class="ai-cue-now" style="display:none"></div>
    <div id="ai-cue-list" class="ai-cue-list"></div>
    <div class="ai-cue-actions">
      <button class="ai-cue-btn-clear" id="ai-cue-clear-btn" style="display:none">Clear cue</button>
    </div>
  </div>

  <!-- Chat history sidebar -->
  <div id="hfs-ai-history-sidebar">
    <div class="ai-history-hdr">
      <span>Chat History</span>
      <button class="ai-hdr-btn danger" id="ai-deleteall-btn" title="Delete All Chats">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="13" height="13"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
      </button>
      <button class="ai-hdr-btn" id="ai-history-close-btn" title="Close History">
        <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
    <div id="ai-history-list"></div>
  </div>

  <!-- Attachment bar -->
  <div id="hfs-ai-attbar"></div>

  <!-- Messages -->
  <div id="hfs-ai-msgs">
    <div id="hfs-ai-empty">
      <svg viewBox="0 0 24 24"><rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/><circle cx="9" cy="14" r="1.5"/><circle cx="15" cy="14" r="1.5"/><path d="M9 18h6"/></svg>
      <div id="hfs-ai-empty-title">Assistant</div>
      <div id="hfs-ai-empty-sub">Use the file and search commands to search this server or the internet.</div>
      <button type="button" class="ai-empty-srch" onclick="event.stopPropagation(); toggleSearchBalloon()">auto-search</button>
    </div>
  </div>

  <!-- Save indicator -->
  <div id="hfs-ai-saveindicator">saving…</div>

  <!-- Error banner -->
  <div id="hfs-ai-error">
    <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
    <span id="hfs-ai-errtxt"></span>
  </div>

  <!-- Input area -->
  <div id="hfs-ai-inputarea">
    <div class="ai-input-row">
      <button class="ai-input-btn" id="ai-attach-btn" title="Attach File (Click) — Download Chat (Hold)">
        <svg viewBox="0 0 24 24"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
      </button>
      <input type="file" id="ai-file-input" multiple
        accept="image/*,.txt,.md,.json,.csv,.js,.ts,.py,.html,.css,.xml,.yaml,.yml,.sh,.log"
        style="display:none">

      <button class="ai-input-btn" id="ai-search-btn" title="Search the web">
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      </button>
      <textarea id="hfs-ai-textarea" placeholder="Message…" rows="1"></textarea>
      <button class="ai-input-btn" id="ai-mute-btn" title="Stop Speaking" style="display:none">
        <svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
      </button>
      <button id="hfs-ai-send" title="Send">
        <svg id="ai-send-icon" viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
        <svg id="ai-stop-icon" viewBox="0 0 24 24" style="display:none"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>
        <svg id="ai-mic-icon"  viewBox="0 0 24 24" style="display:none"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/></svg>
      </button>
    </div>
    <div class="ai-input-hint">
      enter=send · shift+enter=newline · <span id="ai-mic-hint">empty=mic · </span>
      <span class="ai-search-info-wrap">
        <span class="ai-search-trigger" id="ai-srch-trigger" onclick="toggleSearchBalloon()">auto-search</span>
        <div class="ai-search-balloon" id="ai-srch-balloon"></div>
      </span>
    </div>
  </div>

  <!-- Confirm dialog -->
  <div id="hfs-ai-confirm">
    <div class="ai-confirm-box">
      <div class="ai-confirm-title" id="ai-confirm-title"></div>
      <div class="ai-confirm-msg"   id="ai-confirm-msg"></div>
      <div class="ai-confirm-btns">
        <button class="ai-confirm-cancel" onclick="confirmResolve(false)">Cancel</button>
        <button class="ai-confirm-ok"     id="ai-confirm-ok" onclick="confirmResolve(true)">Confirm</button>
      </div>
    </div>
  </div>

  <!-- Drag & drop overlay -->
  <div id="hfs-ai-dropoverlay">
    <div class="ai-dropoverlay-box">
      <svg viewBox="0 0 24 24"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
      <div>Drop files to attach</div>
    </div>
  </div>
</div>`
  document.body.appendChild(root)
}

// ── Window controls ──────────────────────────────────────────────────────
function togglePanel() {
  if (isDragging) return;
  panelOpen = !panelOpen;
  const win = $('hfs-ai-window');

  if (panelOpen) {
    win.classList.add('open');

    // Restore maximized state if it was saved
    if (LS.getItem('ai_maximized') === '1') {
      isMaximized = true;
      win.classList.add('maximized');
      const btn = $('ai-maximize-btn');
      btn.innerHTML = `<svg viewBox="0 0 24 24"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="10" y1="14" x2="3" y2="21"/><line x1="21" y1="3" x2="14" y2="10"/></svg>`;
      btn.title = 'Restore';
    } else if (!isMaximized) {
      // Restore saved size/position
      const w = LS.getItem('ai_win_width');
      const h = LS.getItem('ai_win_height');
      const x = LS.getItem('ai_win_x');
      const y = LS.getItem('ai_win_y');
      if (w) win.style.width = w + 'px';
      if (h) win.style.height = h + 'px';
      if (x !== null && y !== null) {
        win.style.left = x + 'px';
        win.style.top = y + 'px';
        win.style.right = 'auto';
        win.style.bottom = 'auto';
      }
    }

    $('hfs-ai-textarea').focus();
    scheduleViewportFit();
    checkStatus();
    checkWhisper();
  } else {
    closePanel()
  }
}

function toggleMaximize(e) {
  if (e) e.stopPropagation();
  const win = $('hfs-ai-window');
  const btn = $('ai-maximize-btn');
  
  // If panel is closed, open it first
  if (!panelOpen) {
    panelOpen = true;
    win.classList.add('open');
    // Restore saved size if not maximized
    if (!isMaximized) {
      const w = LS.getItem('ai_win_width');
      const h = LS.getItem('ai_win_height');
      if (w) win.style.width = w + 'px';
      if (h) win.style.height = h + 'px';
    }
  }
  
  isMaximized = !isMaximized;
  win.classList.toggle('maximized', isMaximized);
  
  if (isMaximized) {
    btn.innerHTML = `<svg viewBox="0 0 24 24"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="10" y1="14" x2="3" y2="21"/><line x1="21" y1="3" x2="14" y2="10"/></svg>`;
    btn.title = 'Restore';
    LS.setItem('ai_maximized', '1');
  } else {
    btn.innerHTML = `<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>`;
    btn.title = 'Maximize';
    LS.removeItem('ai_maximized');
    // Restore saved size
    const w = LS.getItem('ai_win_width');
    const h = LS.getItem('ai_win_height');
    if (w) win.style.width = w + 'px';
    if (h) win.style.height = h + 'px';
  }
  scheduleViewportFit()
}

function closePanel() {
  restoreWinFit()
  panelOpen = false;
  const win = $('hfs-ai-window');
  win.classList.remove('open', 'maximized');

  // Reset states
  isMaximized = false;
  LS.removeItem('ai_maximized');

  // Save position/size
  const rect = win.getBoundingClientRect();
  LS.setItem('ai_win_width', Math.round(rect.width));
  LS.setItem('ai_win_height', Math.round(rect.height));
  LS.setItem('ai_win_x', Math.round(rect.left));
  LS.setItem('ai_win_y', Math.round(rect.top));

  // Reset maximize button
  const btn = $('ai-maximize-btn');
  btn.innerHTML = `<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>`;
  btn.title = 'Maximize';
}

// ── On-screen keyboard / visual viewport fitting ─────────────────────────
// The maximized layout fills the screen, but the ordinary floating window is
// anchored above the *layout* viewport's bottom. On mobile browsers where the
// soft keyboard shrinks only the visual viewport (iOS Safari in particular),
// that leaves the input field hidden behind the keyboard. While the keyboard
// is open we lift the window just above it and cap its height to the visible
// area; the inline geometry the user had is restored when the keyboard closes.
function restoreWinFit() {
  const win = $('hfs-ai-window')
  if (!win || !winFitSaved) return
  for (const prop of ['left', 'right', 'top', 'bottom', 'width', 'height']) {
    const saved = winFitSaved[prop]
    if (saved) win.style.setProperty(prop, saved)
    else win.style.removeProperty(prop)
  }
  winFitSaved = null
}

function scheduleViewportFit() {
  if (viewportFitQueued) return
  viewportFitQueued = true
  const run = () => {
    viewportFitQueued = false
    fitWindowToViewport()
    positionSearchBalloon()
  }
  if (window.requestAnimationFrame) requestAnimationFrame(run)
  else setTimeout(run, 16)
}

function aiInputFocused() {
  const win = $('hfs-ai-window')
  const el  = document.activeElement
  if (!win || !el || !win.contains(el)) return false
  const tag = el.tagName
  return tag === 'TEXTAREA' || tag === 'INPUT'
}

function fitWindowToViewport() {
  const win = $('hfs-ai-window')
  const vv  = window.visualViewport
  // Skip a closed/maximized window, browsers without the API, and pinch-zoom
  // (where the visual viewport is not a plain keyboard overlay).
  if (!win || !panelOpen || isMaximized || !vv || Math.abs((vv.scale || 1) - 1) > 0.01) {
    restoreWinFit()
    return
  }

  // How much of the layout viewport sits below the visible (visual) area.
  const hiddenBottom = Math.max(0, window.innerHeight - (vv.offsetTop + vv.height))
  const hiddenTop    = Math.max(0, vv.offsetTop)
  const touchDevice = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
    || (navigator.maxTouchPoints || 0) > 0
  // Only react when one of this window's own text controls raised the
  // keyboard; a keyboard opened by a field elsewhere on the page must not
  // move the chat. iOS shrinks only the visual viewport (an odd bottom gap).
  // Chrome on Android shrinks the layout viewport too, so also trust a touch
  // device once the visible height drops below the remembered full height.
  const focused = aiInputFocused()
  const anyInputFocused = (() => {
    const el = document.activeElement
    return !!(el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
  })()
  const keyboardFromViewport = hiddenBottom >= 40 || hiddenTop >= 40
  const keyboardFromFocus = touchDevice && vv.height < stableVvHeight - 60
  const keyboardOpen = focused && (keyboardFromViewport || keyboardFromFocus)

  if (!keyboardOpen) {
    // Remember the full visual height only while nothing is focused, so a
    // keyboard belonging to another field cannot overwrite the baseline.
    if (!anyInputFocused && vv.height > 0) stableVvHeight = vv.height
    restoreWinFit()
    return
  }

  // Measure the window in its normal geometry, not a previous fit. offsetHeight
  // ignores the open/close scale() transform, so the cap is based on the real
  // layout height even while the open animation is running.
  restoreWinFit()
  const baseHeight = win.offsetHeight || 0
  winFitSaved = {
    left:   win.style.getPropertyValue('left'),
    right:  win.style.getPropertyValue('right'),
    top:    win.style.getPropertyValue('top'),
    bottom: win.style.getPropertyValue('bottom'),
    width:  win.style.getPropertyValue('width'),
    height: win.style.getPropertyValue('height'),
  }

  const margin = 8
  const maxHeight = Math.max(80, vv.height - margin * 2)
  const height = Math.min(baseHeight, maxHeight)

  // Anchor the bottom edge (and so the input field) just above the keyboard,
  // and keep the window inside the visible area vertically. Horizontal
  // placement is left alone: the keyboard changes height, not width.
  win.style.setProperty('top', 'auto')
  win.style.setProperty('bottom', (hiddenBottom + margin) + 'px')
  win.style.setProperty('height', height + 'px')
}

function initViewportFit() {
  const vv = window.visualViewport
  if (vv) {
    stableVvHeight = vv.height
    vv.addEventListener('resize', scheduleViewportFit)
    vv.addEventListener('scroll', scheduleViewportFit)
  }
  const win = $('hfs-ai-window')
  if (win) {
    // Raising the soft keyboard is tied to focusing the message box. Some
    // browsers report the viewport change a little after the focus event, so
    // schedule one retry as well.
    win.addEventListener('focusin', () => {
      scheduleViewportFit()
      setTimeout(scheduleViewportFit, 300)
    })
    win.addEventListener('focusout', () => {
      scheduleViewportFit()
      setTimeout(scheduleViewportFit, 300)
    })
  }
  window.addEventListener('resize', scheduleViewportFit)
  window.addEventListener('orientationchange', scheduleViewportFit)
}

// ── Confirm dialog ──────────────────────────────────────────────────────
function askConfirm(title, msg, okLabel = 'Confirm') {
  return new Promise(resolve => {
    confirmResolve = resolve
    $('ai-confirm-title').textContent = title
    $('ai-confirm-msg').textContent   = msg
    $('ai-confirm-ok').textContent    = okLabel
    $('hfs-ai-confirm').classList.add('on')
  })
}
window.confirmResolve = function (v) {
  $('hfs-ai-confirm').classList.remove('on')
  if (confirmResolve) { confirmResolve(v); confirmResolve = null }
}

// ── Error banner ────────────────────────────────────────────────────────
function showError(msg) {
  const t = $('hfs-ai-errtxt'); if (t) t.textContent = msg
  const b = $('hfs-ai-error');  if (b) b.classList.add('on')
}
function hideError() {
  const b = $('hfs-ai-error')
  if (b) b.classList.remove('on')
}

// ── Status / model ──────────────────────────────────────────────────────
async function checkStatus() {
  // The bubble may not exist yet (or may be hidden when Require login is on and
  // the visitor is a guest) while the 30 s polling interval still runs — guard
  // every DOM access so a missing element can never throw out of this function.
  hideModelName()
  const dot = $('ai-dot')
  try {
    const r = await fetch(OLLAMA_HOST + '/api/tags', { signal: AbortSignal.timeout(6000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    aiOnline = true
    if (dot) dot.className = 'ai-online-dot on'
    hideError()
    if (!ollamaModel) {
      const d     = await r.json()
      const first = (d.models || []).map(m => m.name.replace(/:latest$/i, '')).sort()[0]
      if (first) {
        ollamaModel = first
        LS.setItem('ai_model', first)
        const nameEl = $('hfs-ai-model-name')
        if (nameEl) nameEl.textContent = first
      }
    }
    showModelName()
  } catch (_) {
    aiOnline = false
    if (dot) dot.className = 'ai-online-dot'
    hideModelName()
  } finally {
    updateEmptyState()
    applyAdminLocks()
  }
}

function showModelName() {
  const name = $('hfs-ai-model-name')
  const trig = $('ai-model-trigger')
  if (name) name.style.display = ''
  if (trig) trig.style.display = ''
}

function hideModelName() {
  const name = $('hfs-ai-model-name')
  const trig = $('ai-model-trigger')
  if (name) name.style.display = 'none'
  if (trig) trig.style.display = 'none'
}

// ── Ollama-optional (graceful fallback) ───────────────────────────────────
// The plugin works fully on servers without Ollama: server-file commands and
// web search never need a model. When no model is reachable the interface
// stays neutral — it never announces the model is offline, it only points
// users at the file and web search features that work without one.
const NO_MODEL_CONTENT = 'I can search this server and the web for you. Type a file command such as "play inception" or start with a search word such as "news", or click auto-search to see the file and web search commands.'
function updateEmptyState() {
  const sub = $('hfs-ai-empty-sub')
  if (!sub) return
  sub.textContent = aiOnline
    ? 'AI model connected. Ask me anything, or use the file and search commands to search this server or internet.'
    : 'Use the file and search commands to search this server or the internet.'
}
function showNoModelNotice(bubble) {
  bubble.style.whiteSpace = 'normal'
  bubble.innerHTML =
    '<div class="ai-web-note">I can search this server and the web for you — ' +
    'type a file command like <b>play inception</b> or start with a search word like <b>news</b>, ' +
    'or click <span class="ai-search-trigger" onclick="event.stopPropagation(); toggleSearchBalloon()">auto-search</span> ' +
    'to see the file and web search commands.</div>'
}
setInterval(checkStatus, 30000)

async function populateModels() {
  const list = $('ai-model-list')
  if (!list) return
  list.innerHTML = `<div class="ai-model-opt active"><span>${escHtml(ollamaModel)}</span></div>`
  try {
    const r = await fetch(OLLAMA_HOST + '/api/tags', { signal: AbortSignal.timeout(5000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const d      = await r.json()
    const models = (d.models || []).map(m => m.name).sort()
    list.innerHTML = models.map(n =>
      `<div class="ai-model-opt${n === ollamaModel ? ' active' : ''}" data-model="${escHtml(n)}">
        <span>${escHtml(n)}</span>
      </div>`
    ).join('')
    list.querySelectorAll('.ai-model-opt:not(.active)').forEach(el => {
      el.onclick = () => switchModel(el.dataset.model)
    })
  } catch (_) {}
}

async function switchModel(name) {
  if (SRV.lockModel) return
  $('hfs-ai-model-pop').classList.remove('open')
  if (!name || name === ollamaModel) return
  const ok = await askConfirm('Switch Model?', 'This will clear the current conversation.', 'Switch')
  if (!ok) return
  LS.setItem('ai_model', name.replace(/:latest$/i, ''))
  location.reload()
}

function toggleModelPop() {
  const p    = $('hfs-ai-model-pop')
  const open = p.classList.toggle('open')
  if (open) populateModels()
}

// ── Message rendering ────────────────────────────────────────────────────
function scrollBottom(force) {
  const box = $('hfs-ai-msgs')
  if (force || !userScrolledUp) box.scrollTop = box.scrollHeight
}

function appendUserMsg(text, atts) {
  $('hfs-ai-empty').style.display = 'none'
  const g = document.createElement('div')
  g.className = 'ai-msg-group user'
  let html = ''
  atts.forEach(a => {
    if (a.type === 'image' && a.thumbDataUrl) {
      html += `<img src="${a.thumbDataUrl}" style="max-width:200px;max-height:150px;border-radius:8px;display:block;margin-bottom:5px;border:1px solid var(--ai-border)">`
    } else {
      html += `<div class="ai-file-badge"><svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none" width="10" height="10"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>${escHtml(a.name)}</div>`
    }
  })
  g.innerHTML = `<div class="ai-msg-label">You</div><div class="ai-msg-bubble">${html}${escHtml(text)}</div>`
  g._aiText = text || ''   // plain text, used by press-and-hold "load into input"
  $('hfs-ai-msgs').appendChild(g)
  scrollBottom()
}

function appendAiMsg() {
  $('hfs-ai-empty').style.display = 'none'
  const g      = document.createElement('div')
  g.className  = 'ai-msg-group ai'
  const label  = document.createElement('div')
  label.className = 'ai-msg-label'
  label.innerHTML = `<span>${escHtml(ollamaModel)}</span>
    <button class="ai-speak-btn" title="Read Aloud" onclick="aiToggleSpeak(this)">
      <svg id="spkon"  viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="11" height="11"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
      <svg id="spkoff" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="11" height="11" style="display:none"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
    </button>`
  const bubble  = document.createElement('div')
  bubble.className = 'ai-msg-bubble'
  bubble.innerHTML = '<div class="ai-typing-bub"><div class="ai-typing-dot"></div><div class="ai-typing-dot"></div><div class="ai-typing-dot"></div><span class="ai-typing-phase">working…</span></div>'
  g.appendChild(label)
  g.appendChild(bubble)
  $('hfs-ai-msgs').appendChild(g)
  scrollBottom()

  return {
    bubble,
    finalise(text, stats, target) {
      // `target` lets the final markdown render into a nested answer element
      // (e.g. beneath a web-results list) instead of overwriting the bubble.
      const el = target || bubble
      el.innerHTML = renderMd(text)
      el.style.whiteSpace = 'normal'
      if (stats) {
        const tps = stats.eval_duration
          ? (stats.eval_count / (stats.eval_duration / 1e9)).toFixed(1)
          : null
        const bar = document.createElement('div')
        bar.className = 'ai-token-stats'
        bar.innerHTML = [
          stats.prompt_eval_count != null ? `<span>prompt <b>${stats.prompt_eval_count}</b></span>` : '',
          stats.eval_count        != null ? `<span>response <b>${stats.eval_count}</b></span>`      : '',
          tps                             ? `<span><b>${tps}</b> tok/s</span>`                       : '',
        ].filter(Boolean).join('')
        el.appendChild(bar)
      }
    },
  }
}

// ── Attachments ──────────────────────────────────────────────────────────
function resizeImg(file, cb) {
  const img = new Image()
  const url = URL.createObjectURL(file)
  img.onload = () => {
    URL.revokeObjectURL(url)
    let { naturalWidth: w, naturalHeight: h } = img
    if (w > IMAGE_MAX_PX || h > IMAGE_MAX_PX) {
      if (w >= h) { h = Math.round(h * IMAGE_MAX_PX / w); w = IMAGE_MAX_PX }
      else        { w = Math.round(w * IMAGE_MAX_PX / h); h = IMAGE_MAX_PX }
    }
    const c = document.createElement('canvas')
    c.width = w; c.height = h
    c.getContext('2d').drawImage(img, 0, 0, w, h)
    cb(c.toDataURL('image/jpeg', IMAGE_QUALITY).split(',')[1])
  }
  img.onerror = () => { URL.revokeObjectURL(url); showError('Could not load image') }
  img.src = url
}

function handleFiles(files) {
  for (const file of Array.from(files)) {
    if (file.type.startsWith('image/')) {
      if (file.size > 10 * 1024 * 1024)              { showError(`Image too large: ${file.name}`); continue }
      if (attachments.filter(a => a.type === 'image').length >= 10) { showError('Max 10 images'); break }
      resizeImg(file, b64 => {
        attachments.push({ type: 'image', name: file.name, size: formatBytes(file.size), base64: b64, mime: 'image/jpeg', thumbDataUrl: 'data:image/jpeg;base64,' + b64 })
        renderAttBar()
      })
    } else {
      if (file.size > 500 * 1024)                       { showError(`File too large: ${file.name}`); continue }
      if (attachments.filter(a => a.type === 'file').length >= 10) { showError('Max 10 files'); break }
      const reader = new FileReader()
      reader.onload  = e => { attachments.push({ type: 'file', name: file.name, size: formatBytes(file.size), content: e.target.result }); renderAttBar() }
      reader.onerror = () => showError(`Could not read file: ${file.name}`)
      reader.readAsText(file)
    }
  }
  $('ai-file-input').value = ''
}

function renderAttBar() {
  const bar = $('hfs-ai-attbar')
  if (!attachments.length) { bar.classList.remove('on'); bar.innerHTML = ''; return }
  bar.classList.add('on')
  bar.innerHTML = attachments.map((a, i) => `
    <div class="ai-att-chip">
      ${a.thumbDataUrl ? `<img src="${a.thumbDataUrl}">` : ''}
      <span class="ai-att-name" title="${escHtml(a.name)}">${escHtml(a.name)}</span>
      <span class="ai-att-size">${a.size}</span>
      <button class="ai-att-rm" onclick="removeAtt(${i})">✕</button>
    </div>`).join('') +
    `<button class="ai-att-clearall" onclick="clearAtts()">clear all</button>`
}
window.removeAtt = function (i) { attachments.splice(i, 1); renderAttBar() }
function clearAtts() { attachments = []; renderAttBar(); $('ai-file-input').value = '' }

// ── Drag & drop ─────────────────────────────────────────────────────────
function initDragDrop() {
  const win = $('hfs-ai-window')
  const overlay = $('hfs-ai-dropoverlay')
  let dragDepth = 0

  function hasFiles(e) {
    return Array.from(e.dataTransfer?.types || []).includes('Files')
  }

  function showOverlay() {
    overlay.classList.add('on')
    win.classList.add('dragover')
  }
  function hideOverlay() {
    overlay.classList.remove('on')
    win.classList.remove('dragover')
  }

  win.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth++
    showOverlay()
  })

  win.addEventListener('dragover', e => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  })

  win.addEventListener('dragleave', e => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) hideOverlay()
  })

  win.addEventListener('drop', e => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth = 0
    hideOverlay()
    const files = e.dataTransfer.files
    if (files && files.length) handleFiles(files)
  })

  // Safety: clear overlay if drag ends outside the window
  document.addEventListener('dragend', hideOverlay)
}

// ── Chat persistence ────────────────────────────────────────────────────
function genChatId() { return 'chat-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) }
function makeChatTitle(text) { return text.replace(/[^\w\s]/g, '').trim().slice(0, 50) || 'Chat' }

function detectGuest() {
  try { isGuest = !HFS.state.username } catch { isGuest = true }
}

function lsSaveChat(id, title, messages) {
  const all = lsGetAllChats()
  all[id] = { id, title, messages, lastActive: Date.now(), messageCount: messages.filter(m => m.role !== 'system').length }
  try { LS.setItem(LS_CHATS_KEY, JSON.stringify(all)) } catch (err) { showError('Storage full: ' + err.message) }
}
function lsGetAllChats() {
  try { return JSON.parse(LS.getItem(LS_CHATS_KEY) || '{}') } catch { return {} }
}
function lsGetChatList() {
  return Object.values(lsGetAllChats()).sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0))
}
function lsGetChat(id)     { return lsGetAllChats()[id] || null }
function lsDeleteChat(id)  { const all = lsGetAllChats(); delete all[id]; try { LS.setItem(LS_CHATS_KEY, JSON.stringify(all)) } catch (_) {} }
function lsDeleteAllChats(){ try { LS.removeItem(LS_CHATS_KEY) } catch (_) {} }

// Images are excluded from SAVED chats. When a chat is reloaded its user
// messages are re-rendered from text only (appendUserMsg is called with no
// attachments), so the multi-hundred-KB base64 blobs would never be shown
// again — persisting them only inflates storage and trips the server's chat
// body cap (and localStorage's quota for guests). The live in-memory session
// keeps them, so nothing about the current conversation changes — only what
// is written to disk/localStorage.
function persistableMessages(msgs) {
  return msgs.map(m => (m && m.images) ? { ...m, images: undefined } : m)
}

async function saveChat() {
  detectGuest()
  const userMsgs = history.filter(m => m.role !== 'system')
  if (!userMsgs.length) return
  if (!currentChatId) currentChatId = genChatId()
  const firstUser = userMsgs.find(m => m.role === 'user')
  const title     = firstUser ? makeChatTitle(typeof firstUser.content === 'string' ? firstUser.content : '') : 'Chat'
  const si        = $('hfs-ai-saveindicator')
  if (si) { si.classList.add('on'); setTimeout(() => si.classList.remove('on'), 1200) }
  const stored = persistableMessages(history)
  if (isGuest) {
    lsSaveChat(currentChatId, title, stored)
  } else {
    try {
      const r = await fetch(AI + '/chat/' + encodeURIComponent(currentChatId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, messages: stored }),
      })
      if (!r.ok) showError(`Save failed: HTTP ${r.status}`)
    } catch (err) {
      showError('Save failed: ' + err.message)
    }
  }
}
function schedSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveChat, SAVE_DEBOUNCE) }

// ── Chat history sidebar ─────────────────────────────────────────────────
async function loadChatList() {
  detectGuest()
  if (isGuest) {
    chatList = lsGetChatList()
    renderHistorySidebar()
    return
  }
  try {
    const r = await fetch(AI + '/chats')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const d = await r.json()
    chatList = d.chats || []
    renderHistorySidebar()
  } catch (err) {
    showError('Could not load chat list: ' + err.message)
  }
}

function renderHistorySidebar() {
  const list = $('ai-history-list')
  if (!chatList.length) {
    list.innerHTML = '<div class="ai-history-empty">No saved chats yet</div>'
    return
  }
  list.innerHTML = chatList.map(c => {
    const date   = c.lastActive ? new Date(c.lastActive).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
    const active = c.id === currentChatId ? ' active' : ''
    return `<div class="ai-history-item${active}" data-id="${escHtml(c.id)}">
      <div class="ai-history-item-body" onclick="loadChat('${escHtml(c.id)}')">
        <div class="ai-history-title">${escHtml(c.title)}</div>
        <div class="ai-history-meta">${date} · ${c.messageCount} msg${c.messageCount !== 1 ? 's' : ''}</div>
      </div>
      <button class="ai-history-del" title="Delete" onclick="deleteChat('${escHtml(c.id)}', event)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="13" height="13"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
      </button>
    </div>`
  }).join('')
}

function toggleHistorySidebar() {
  historyOpen = !historyOpen
  $('hfs-ai-history-sidebar').classList.toggle('open', historyOpen)
  if (historyOpen) loadChatList()
}

window.loadChat = async function (id) {
  if (id === currentChatId) { toggleHistorySidebar(); return }
  try {
    let data
    if (isGuest) {
      data = lsGetChat(id)
      if (!data) { showError('Chat not found'); return }
    } else {
      const r = await fetch(AI + '/chat/' + encodeURIComponent(id))
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      data = await r.json()
    }
    currentChatId = id
    history       = data.messages || []
    $('hfs-ai-msgs').querySelectorAll('.ai-msg-group').forEach(n => n.remove())
    const visible = history.filter(m => m.role !== 'system')
    $('hfs-ai-empty').style.display = visible.length ? 'none' : ''
    visible.forEach(m => {
      if (m.role === 'user') appendUserMsg(m.content, [])
      else { const { bubble, finalise } = appendAiMsg(); finalise(m.content, null) }
    })
    scrollBottom(true)
    renderHistorySidebar()
    toggleHistorySidebar()
  } catch (err) {
    showError('Could not load chat: ' + err.message)
  }
}

window.deleteChat = async function (id, e) {
  if (e) e.stopPropagation()
  const chat  = chatList.find(c => c.id === id)
  const label = chat ? `"${chat.title}"` : 'this chat'
  const ok    = await askConfirm(`Delete ${label}?`, 'This cannot be undone.', 'Delete')
  if (!ok) return
  try {
    if (isGuest) {
      lsDeleteChat(id)
    } else {
      const r = await fetch(AI + '/chat/' + encodeURIComponent(id), { method: 'DELETE' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
    }
  } catch (err) {
    showError('Delete failed: ' + err.message)
    return
  }
  if (id === currentChatId) {
    currentChatId = null
    history       = []
    $('hfs-ai-msgs').querySelectorAll('.ai-msg-group').forEach(n => n.remove())
    $('hfs-ai-empty').style.display = ''
    initHistory()
  }
  await loadChatList()
}

window.deleteAllChats = async function () {
  if (!chatList.length) return
  const ok = await askConfirm('Delete all chats?', 'This will permanently delete all saved chats and cannot be undone.', 'Delete All')
  if (!ok) return
  try {
    if (isGuest) {
      lsDeleteAllChats()
    } else {
      const errors = []
      await Promise.all(chatList.map(async c => {
        const r = await fetch(AI + '/chat/' + encodeURIComponent(c.id), { method: 'DELETE' })
        if (!r.ok) errors.push(c.id)
      }))
      if (errors.length) showError(`${errors.length} chat(s) could not be deleted`)
    }
  } catch (err) {
    showError('Delete all failed: ' + err.message)
    return
  }
  currentChatId = null
  history       = []
  $('hfs-ai-msgs').querySelectorAll('.ai-msg-group').forEach(n => n.remove())
  $('hfs-ai-empty').style.display = ''
  initHistory()
  await loadChatList()
}

// Reads an Ollama streaming response (newline-delimited JSON). `onChunk`
// receives each content piece as it arrives, `onDone` the final done frame.
// Reader/network errors propagate to the caller's existing error handling.
async function streamOllama(res, { onChunk, onDone } = {}) {
  const reader = res.body.getReader()
  const dec    = new TextDecoder()
  let partial  = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    partial += dec.decode(value, { stream: true })
    const lines = partial.split('\n')
    partial     = lines.pop()
    for (const line of lines) {
      if (!line.trim()) continue
      let j
      try { j = JSON.parse(line) } catch { continue }
      if (j.message?.content && onChunk) await onChunk(j.message.content)
      if (j.done && onDone) onDone(j)
    }
  }
}

// ── Send message ─────────────────────────────────────────────────────────
async function sendMessage(forceSearch = false) {
  const ta   = $('hfs-ai-textarea')
  const text = ta.value.trim()
  if (!text || isStreaming) return
  hideError()

  const snappedAtts = attachments.slice()
  const images      = snappedAtts.filter(a => a.type === 'image').map(a => a.base64)
  const files       = snappedAtts.filter(a => a.type === 'file')
  let textContent   = text
  if (files.length) textContent = files.map(f => `File: ${f.name}\n\`\`\`\n${f.content}\n\`\`\``).join('\n\n') + '\n\n' + textContent

  const fileMatch = matchFileCommand(text)
  const doFileSearch = !!fileMatch
  const doSearch = !doFileSearch && (forceSearch || shouldAutoSearch(text))
  // What is actually sent to DuckDuckGo (and given to the AI): a leading
  // directive like "look up" is removed; topic words like "weather" are kept.
  const searchQuery = doSearch ? stripSearchDirective(text) : text

  const userMsg = images.length ? { role: 'user', content: textContent, images } : { role: 'user', content: textContent }
  ta.value = ''; ta.style.height = 'auto'; userScrolledUp = false
  appendUserMsg(text, snappedAtts); clearAtts()

  const { bubble, finalise } = appendAiMsg()

  // File search
  if (doFileSearch) {
    isStreaming = true; setSendUI(true)
    const phase = bubble.querySelector('.ai-typing-phase')
    let results = [], errText = null
    // Wire the send button's stop action to cancel an in-progress server search.
    abortCtrl = new AbortController()
    const signal = abortCtrl.signal
    try {
      if (phase) phase.textContent = 'searching server…'
      results = await hfsFileSearch(fileMatch.rest, fileMatch.kind, signal)
      if (results.length && fileMatch.autoOpen) playEntryNow(results[0])
    } catch (err) {
      if (err && err.name === 'AbortError') {
        errText = 'Search stopped.'
      } else {
        showError('File search failed: ' + err.message)
        errText = 'File search failed: ' + err.message
      }
    } finally {
      abortCtrl = null
    }
    if (errText) { bubble.style.whiteSpace = 'normal'; bubble.textContent = errText }
    else renderFileActionResult(bubble, results, fileMatch.autoOpen)   // info behaves like list
    // File-command searches/plays are a tool action, not conversation — keep
    // them out of history so they aren't saved to chats or sent to the model.
    isStreaming = false; setSendUI(false)
    return
  }

  // Web search — fetch DuckDuckGo results only. Results are listed in the
  // chat; when a model is reachable and grounding is on, the AI then answers
  // using the results as context. With no model (or grounding off) it's a
  // plain clickable list with a DuckDuckGo link.
  let webResults = []   // structured { title, url, snippet }
  let searchError = null
  if (doSearch) {
    try {
      const sr = await fetch(AI + '/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: searchQuery }),
      })
      if (sr.ok) {
        const sd = await sr.json()
        webResults = Array.isArray(sd.results) ? sd.results : []
      } else {
        searchError = `Search failed: HTTP ${sr.status}`
      }
    } catch (err) {
      searchError = 'Search failed: ' + err.message
    }
  }

  history.push(userMsg)

  if (doSearch) {
    bubble.style.whiteSpace = 'normal'
    bubble.innerHTML = ''

    if (searchError) {
      showError(searchError)
      bubble.innerHTML = `<span style="color:#ff6b6b">${escHtml(searchError)}</span>`
      history.push({ role: 'assistant', content: searchError })
    } else if (!webResults.length) {
      const empty = document.createElement('div')
      empty.className = 'ai-web-note'
      empty.textContent = `No web results found for "${searchQuery}".`
      bubble.appendChild(empty)
      history.push({ role: 'assistant', content: `No web search results found for "${searchQuery}".` })
    } else {
      // Assistant response #1: the results list (kept available for follow-ups).
      renderWebResults(bubble, webResults, searchQuery)
      lastSearch = { query: searchQuery, results: webResults.slice() }
      const listNote = `Showed ${webResults.length} web search result${webResults.length === 1 ? '' : 's'} for "${searchQuery}".`
      history.push({ role: 'assistant', content: listNote })

      // Assistant response #2 (separate bubble): grounded AI answer when enabled.
      if (groundResults) {
        // Confirm the model is reachable so a stale cached status doesn't
        // silently skip the grounded answer.
        if (!aiOnline) {
          try {
            const pr = await fetch(OLLAMA_HOST + '/api/tags', { signal: AbortSignal.timeout(2500) })
            aiOnline = pr.ok
            if (aiOnline) updateEmptyState()
          } catch (_) { aiOnline = false }
        }
        if (aiOnline) {
          const answer = await streamGroundedAnswer(searchQuery, webResults)
          if (answer != null && answer.trim()) history.push({ role: 'assistant', content: answer })
        }
      }
    }
    schedSave()
    scrollBottom(true)
    return
  }

  // Graceful fallback for servers without Ollama: confirm the model is
  // reachable before replying, so plain messages get a helpful notice instead
  // of a raw connection error.
  if (!aiOnline) {
    let reachable = false
    try {
      const pr = await fetch(OLLAMA_HOST + '/api/tags', { signal: AbortSignal.timeout(3000) })
      reachable = pr.ok
    } catch (_) { reachable = false }
    aiOnline = reachable
    updateEmptyState()
    if (!reachable) {
      showNoModelNotice(bubble)
      history.push({ role: 'assistant', content: NO_MODEL_CONTENT })
      schedSave()
      scrollBottom(true)
      return
    }
  }

  // Normal conversation (no search requested) — stream a reply from the model.
  isStreaming = true; setSendUI(true)
  abortCtrl   = new AbortController()
  let fullResp = '', firstChunk = true
  ttsBuffer = ''; ttsQueue = []; ttsSpeaking = false; ttsActive = speakMode === 'stream'

  try {
    const chatMessages = buildChatMessages()
    const res = await fetch(OLLAMA_HOST + '/api/chat', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      signal:  abortCtrl.signal,
      body: JSON.stringify({
        model:      ollamaModel,
        messages:   chatMessages,
        stream:     true,
        think:      thinkMode === 'on',
        keep_alive: '24h',
        options:    numPredict !== -1
          ? { num_predict: numPredict, temperature }
          : { temperature },
      }),
    })

    if (!res.ok) {
      let detail = ''
      try { detail = await res.text() } catch (_) {}
      throw new Error(`Ollama error ${res.status}${detail ? ': ' + detail.slice(0, 200) : ''}`)
    }

    await streamOllama(res, {
      onChunk: async (content) => {
        if (firstChunk) {
          const ph = bubble.querySelector('.ai-typing-phase')
          if (ph) { ph.textContent = 'generating'; ph.style.color = 'var(--ai-accent)' }
          await new Promise(r => setTimeout(r, 100))
          bubble.innerHTML    = ''
          bubble.style.whiteSpace = 'pre-wrap'
          firstChunk          = false
        }
        fullResp += content
        bubble.textContent = fullResp
        bubble.appendChild(Object.assign(document.createElement('span'), { className: 'ai-stream-cursor' }))
        scrollBottom()
        if (speakMode === 'stream') feedTTS(content, false)
      },
      onDone: (j) => {
        finalise(fullResp, j)
        history.push({ role: 'assistant', content: fullResp })
        if (speakMode === 'stream') feedTTS('', true)
        schedSave()
      },
    })
  } catch (err) {
    if (err.name === 'AbortError') {
      window.speechSynthesis.cancel()
      if (fullResp) {
        finalise(fullResp, null)
        history.push({ role: 'assistant', content: fullResp })
        schedSave()
      } else {
        bubble.closest('.ai-msg-group')?.remove()
      }
    } else {
      if (err instanceof TypeError || err.message.includes('Failed to fetch')) {
        // Model became unreachable mid-reply — fall back gracefully.
        aiOnline = false
        updateEmptyState()
        showNoModelNotice(bubble)
        history.push({ role: 'assistant', content: NO_MODEL_CONTENT })
        schedSave()
      } else {
        bubble.innerHTML = `<span style="color:#ff6b6b">⚠ ${escHtml(err.message)}</span>`
        showError(err.message)
      }
    }
  } finally {
    isStreaming     = false
    setSendUI(false)
    abortCtrl       = null
    userScrolledUp  = false
    scrollBottom(true)
    checkStatus()
  }
}

// ── Search grounding helpers ─────────────────────────────────────────────
// Builds the instructions + numbered results given to the model so it can
// answer a question (or a follow-up) from the search results.
function buildResultsContext(query, results, soft) {
  const head = soft
    ? `The user recently ran a web search for "${query}" and these results are in context. Answer the user's current message normally, but if it asks about these search results, base your answer on them and cite them by number where useful. Do not invent facts that are not present in the results.`
    : `The user searched the web for "${query}". Answer their question using the search results below as your source of facts. If the results do not contain the answer, say so rather than guessing.`
  const lines = results.map((r, i) => {
    const t = (r.title || '(untitled)').trim()
    const u = (r.url || '').trim()
    const s = (r.snippet || '').trim().slice(0, GROUND_SNIPPET)
    return `[${i + 1}] ${t}\n    ${u}\n    ${s}`
  })
  return `${head}\n\nSearch results:\n${lines.join('\n')}`
}

// Messages sent to the model for a normal chat turn. When grounding is on and
// there is a recent web search, the latest results are injected as context so
// plain follow-up questions can be answered against them.
function buildChatMessages() {
  const msgs = cappedHistory().filter(m => !(m.role === 'system' && !m.content))
  if (groundResults && lastSearch && lastSearch.results && lastSearch.results.length) {
    const ctx = { role: 'system', content: buildResultsContext(lastSearch.query, lastSearch.results, true) }
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') { msgs.splice(i, 0, ctx); break }
    }
  }
  return msgs
}

// Visual/tooltip state for the search button's grounding toggle.
function applyGroundUI() {
  const btn = $('ai-search-btn')
  if (!btn) return
  btn.title = groundResults
    ? 'Search Web (click) — Show Results Only (hold)'
    : 'Search Web (click) — Let AI Read Them (hold)'
  btn.classList.toggle('off', !groundResults)
}

// Press-and-hold (or right-click) the search button toggles grounding.
window.toggleGrounding = function () {
  groundResults = !groundResults
  LS.setItem('ai_ground', groundResults ? 'on' : 'off')
  applyGroundUI()
}

// Streams a grounded answer as its OWN assistant message (a separate response
// below the results list) with Speak/stream-TTS support, exactly like a normal
// reply. Returns the answer text (or null when nothing usable was produced).
async function streamGroundedAnswer(query, results) {
  isStreaming = true; setSendUI(true)
  abortCtrl   = new AbortController()

  // The answer gets its own assistant bubble so markdown, the Speak button,
  // and stream-TTS all behave like a normal reply.
  const { bubble, finalise } = appendAiMsg()
  const phase = bubble.querySelector('.ai-typing-phase')
  if (phase) phase.textContent = 'reading results…'

  ttsBuffer = ''; ttsQueue = []; ttsSpeaking = false; ttsActive = speakMode === 'stream'
  // Tone/style come from the persona default prompt already set in the chat
  // interface; the context block below only supplies the results to answer from.
  const persona  = history.filter(m => m.role === 'system').map(m => m.content || '').join('\n\n').trim()
  const context  = buildResultsContext(query, results, false)
  const messages = [
    { role: 'system', content: [persona, context].filter(Boolean).join('\n\n') },
    { role: 'user',   content: query },
  ]

  let fullResp = '', firstChunk = true
  try {
    const res = await fetch(OLLAMA_HOST + '/api/chat', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      signal:  abortCtrl.signal,
      body: JSON.stringify({
        model:      ollamaModel,
        messages:   messages,
        stream:     true,
        think:      thinkMode === 'on',
        keep_alive: '24h',
        options:    numPredict !== -1 ? { num_predict: numPredict, temperature } : { temperature },
      }),
    })
    if (!res.ok) {
      let detail = ''
      try { detail = await res.text() } catch (_) {}
      throw new Error(`Ollama error ${res.status}${detail ? ': ' + detail.slice(0, 200) : ''}`)
    }
    await streamOllama(res, {
      onChunk: async (content) => {
        if (firstChunk) {
          const ph = bubble.querySelector('.ai-typing-phase')
          if (ph) { ph.textContent = 'generating'; ph.style.color = 'var(--ai-accent)' }
          await new Promise(r => setTimeout(r, 100))
          bubble.innerHTML = ''
          bubble.style.whiteSpace = 'pre-wrap'
          firstChunk = false
        }
        fullResp += content
        bubble.textContent = fullResp
        bubble.appendChild(Object.assign(document.createElement('span'), { className: 'ai-stream-cursor' }))
        scrollBottom()
        if (speakMode === 'stream') feedTTS(content, false)
      },
      onDone: (j) => {
        finalise(fullResp, j)
        if (speakMode === 'stream') feedTTS('', true)
      },
    })
    if (firstChunk) { bubble.closest('.ai-msg-group')?.remove(); return null }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      window.speechSynthesis.cancel()
      if (fullResp) finalise(fullResp, null)
      else bubble.closest('.ai-msg-group')?.remove()
    } else if (err instanceof TypeError || (err && err.message.includes('Failed to fetch'))) {
      aiOnline = false
      updateEmptyState()
      showNoModelNotice(bubble)
      return null
    } else {
      if (fullResp) finalise(fullResp, null)
      else bubble.innerHTML = `<span style="color:#ff6b6b">⚠ ${escHtml(err.message)}</span>`
      showError('AI answer failed: ' + err.message)
    }
  } finally {
    isStreaming = false; setSendUI(false); abortCtrl = null
    scrollBottom(true); checkStatus()
  }
  return (fullResp && fullResp.trim()) ? fullResp : null
}

function setSendUI(streaming) {
  $('ai-send-icon').style.display = streaming ? 'none' : ''
  $('ai-stop-icon').style.display = streaming ? '' : 'none'
  $('hfs-ai-send').disabled       = false
}

function handleSendStop() {
  if (isStreaming) { if (abortCtrl) abortCtrl.abort() }
  else if (!$('hfs-ai-textarea').value.trim() && !attachments.length) { if (whisperEnabled()) toggleMic() }
  else sendMessage()
}

// ── TTS ──────────────────────────────────────────────────────────────────
function getVoice() {
  const v = window.speechSynthesis.getVoices()
  return v.find(x => x.lang.startsWith('en')) || v[0] || null
}
function flushTTS() {
  if (!ttsActive || ttsSpeaking || !ttsQueue.length) {
    if (ttsActive && !ttsSpeaking && !ttsQueue.length) {
      const btn = $('ai-mute-btn')
      if (btn) btn.style.display = 'none'
    }
    return
  }
  const s = ttsQueue.shift()
  if (!s.trim()) { flushTTS(); return }
  const u = new SpeechSynthesisUtterance(s)
  const v = getVoice(); if (v) u.voice = v; u.rate = 1.0
  ttsSpeaking = true
  const btn = $('ai-mute-btn'); if (btn) btn.style.display = ''
  u.onend = u.onerror = () => { ttsSpeaking = false; flushTTS() }
  window.speechSynthesis.speak(u)
}
function feedTTS(text, flush) {
  if (!ttsActive) return
  ttsBuffer += text
  const parts = ttsBuffer.split(/(?<=[.!?])\s+/)
  if (flush) {
    parts.forEach(p => { if (p.trim()) ttsQueue.push(p) }); ttsBuffer = ''
  } else {
    for (let i = 0; i < parts.length - 1; i++) { if (parts[i].trim()) ttsQueue.push(parts[i]) }
    ttsBuffer = parts[parts.length - 1]
  }
  flushTTS()
}
function stripMd(text) {
  return text
    .replace(/```[\s\S]*?```/g, '').replace(/`[^`]+`/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1')
    .replace(/^#+\s/gm, '').trim()
}
window.aiToggleSpeak = function (btn) {
  const bubble = btn.closest('.ai-msg-group').querySelector('.ai-msg-bubble')
  const clone  = bubble.cloneNode(true)
  clone.querySelectorAll('.ai-token-stats').forEach(el => el.remove())
  const text = stripMd(clone.innerText)
  const on   = btn.querySelector('#spkon'), off = btn.querySelector('#spkoff')
  if (window.speechSynthesis.speaking) {
    window.speechSynthesis.cancel()
    document.querySelectorAll('.ai-speak-btn.on').forEach(b => {
      b.classList.remove('on')
      b.querySelector('#spkon').style.display  = ''
      b.querySelector('#spkoff').style.display = 'none'
    })
    return
  }
  const doSpeak = () => {
    const u = new SpeechSynthesisUtterance(text)
    const v = getVoice(); if (v) u.voice = v; u.rate = 1.0
    btn.classList.add('on'); on.style.display = 'none'; off.style.display = ''
    u.onend = u.onerror = () => { btn.classList.remove('on'); on.style.display = ''; off.style.display = 'none' }
    window.speechSynthesis.cancel(); window.speechSynthesis.speak(u)
  }
  window.speechSynthesis.getVoices().length
    ? doSpeak()
    : (window.speechSynthesis.onvoiceschanged = () => { window.speechSynthesis.onvoiceschanged = null; doSpeak() })
}

// ── Mic / Whisper ───────────────────────────────────────────────────────
function whisperEnabled() { return !SRV.disableWhisper && whisperOnline }
function applyWhisperUI() {
  const on = whisperEnabled()
  const h = $('ai-mic-hint'); if (h) h.style.display = on ? '' : 'none'
  const i = $('ai-mic-icon'); if (i) i.style.display = 'none'
}
async function checkWhisper() {
  if (SRV.disableWhisper) { whisperOnline = false; applyWhisperUI(); return }
  let up = false
  try {
    const r = await fetch(WHISPER_URL, { method: 'GET', signal: AbortSignal.timeout(4000) })
    const d = await r.json().catch(() => ({}))
    up = !!(d && d.up)
  } catch (_) { up = false }
  whisperOnline = up
  applyWhisperUI()
}
async function toggleMic() {
  if (!whisperEnabled()) return
  if (micActive) stopMic(false)
  else await startMic()
}
async function startMic() {
  if (!navigator.mediaDevices?.getUserMedia) return
  try { micStream = await navigator.mediaDevices.getUserMedia({ audio: true }) }
  catch (err) { showError('Microphone access denied: ' + err.message); return }
  if (speakMode === 'off' && !LS.getItem('ai_mic_speak_set')) {
    LS.setItem('ai_mic_speak_set', '1'); setSpeakMode('stream')
  }
  micActive = true; speechHeard = false; audioChunks = []
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm'
  mediaRec   = new MediaRecorder(micStream, MediaRecorder.isTypeSupported(mime) ? { mimeType: mime } : {})
  mediaRec.ondataavailable = e => { if (e.data.size > 0) audioChunks.push(e.data) }
  mediaRec.onstop = onRecStop; mediaRec.start(100)
  audioCtx  = new (window.AudioContext || window.webkitAudioContext)()
  analyser  = audioCtx.createAnalyser(); analyser.fftSize = 512
  audioCtx.createMediaStreamSource(micStream).connect(analyser)
  $('hfs-ai-send').classList.add('recording')
  $('ai-send-icon').style.display = 'none'; $('ai-mic-icon').style.display = ''
  silTimer  = setTimeout(() => { silTimer = null; stopMic(true) }, 30000)
  watchVol()
}
function watchVol() {
  if (!micActive) return
  const buf = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(buf)
  const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length)
  if (rms > SILENCE_THRESHOLD) {
    if (!speechHeard) { speechHeard = true; clearTimeout(silTimer); silTimer = null }
    else { clearTimeout(silTimer); silTimer = null }
  } else if (speechHeard && !silTimer) {
    silTimer = setTimeout(() => { silTimer = null; stopMic(true) }, SILENCE_GRACE_MS)
  }
  requestAnimationFrame(watchVol)
}
function stopMic(doTx) {
  micActive = false; clearTimeout(silTimer); silTimer = null
  if (analyser) { analyser.disconnect(); analyser = null }
  if (audioCtx) { audioCtx.close(); audioCtx = null }
  if (mediaRec && mediaRec.state !== 'inactive') { mediaRec._tx = doTx; mediaRec.stop() } else resetMic()
  if (micStream) { micStream.getTracks().forEach(t => t.stop()); micStream = null }
}
function onRecStop() {
  const doTx = mediaRec?._tx ?? false
  const mime  = mediaRec?.mimeType || 'audio/webm'
  const blob  = new Blob(audioChunks, { type: mime })
  audioChunks = []
  if (!doTx || blob.size < 512) { resetMic(); return }
  transcribe(blob, mime)
}
async function transcribe(blob, mime) {
  $('hfs-ai-send').classList.remove('recording'); $('hfs-ai-send').classList.add('transcribing')
  const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm'
  const fd  = new FormData()
  fd.append('file', blob, `rec.${ext}`); fd.append('model', WHISPER_MODEL); fd.append('response_format', 'json')
  try {
    const r = await fetch(WHISPER_URL, { method: 'POST', body: fd })
    if (!r.ok) throw new Error(`Whisper HTTP ${r.status}`)
    const d  = await r.json()
    const tx = (d.text || '').trim()
    if (tx) {
      const ta = $('hfs-ai-textarea')
      ta.value += (ta.value.length && !ta.value.endsWith(' ') ? ' ' : '') + tx;
      ta.dispatchEvent(new Event('input'));
      setTimeout(() => sendMessage(), 0)
    }
  } catch (err) {
    const down = err instanceof TypeError || err.message.includes('Failed to fetch') || err.message.includes('502')
    if (down) {
      whisperOnline = false
      applyWhisperUI()
      showError('Voice input unavailable — no Whisper server is connected.')
    } else {
      showError('Whisper failed: ' + err.message)
    }
  } finally {
    resetMic()
  }
}
function resetMic() {
  micActive = false
  $('hfs-ai-send').classList.remove('recording', 'transcribing')
  $('ai-mic-icon').style.display  = 'none'
  $('ai-send-icon').style.display = ''
}

// ── Web search (search icon → explicit in-chat search) ──────────────────
// The search icon runs an explicit web search: the typed text is searched and
// the DuckDuckGo results are listed right in the chat (no new tab). This goes
// through the normal sendMessage() web-search path with forceSearch = true, so
// the query is recorded, saved, and cleared exactly like a typed search.
window.toggleSearchBalloon = async function () {
  const b = $('ai-srch-balloon')
  if (!b) return
  // Closing: just hide — no server round-trip needed.
  if (b.classList.contains('on')) { b.classList.remove('on'); return }
  // Opening: pull the latest admin config first so the balloon always shows
  // what is currently configured, then render it.
  await refreshSearchConfig()
  buildSearchBalloon()
  b.classList.add('on')
  positionSearchBalloon()
  requestAnimationFrame(positionSearchBalloon)
  setTimeout(positionSearchBalloon, 250) // settle after the window open animation
}

// Keep the auto-search help inside the chat window. Its fixed 300px width and
// upward popup can overflow a small, non-maximized window (the window clips
// with overflow:hidden), so shrink it to the window width and cap its height
// to the space above the input, scrolling inside when the content is taller.
function positionSearchBalloon() {
  const b = $('ai-srch-balloon')
  const win = $('hfs-ai-window')
  const trigger = $('ai-srch-trigger')
  if (!b || !win || !trigger || !b.classList.contains('on')) return

  const winRect = win.getBoundingClientRect()
  const trgRect = trigger.getBoundingClientRect()
  const wrapEl = trigger.parentElement
  if (!wrapEl) return
  const wrapRect = wrapEl.getBoundingClientRect()

  const inset = 8
  const width = Math.min(300, Math.max(160, winRect.width - inset * 2))
  b.style.width = width + 'px'

  // Keep the popup within the window's horizontal bounds (rather than centred
  // on the trigger, which can sit near the right edge on a one-line hint).
  const minLeft = winRect.left + inset
  const maxLeft = Math.max(minLeft, winRect.right - inset - width)
  const center = trgRect.left + trgRect.width / 2
  const left = Math.min(Math.max(center - width / 2, minLeft), maxLeft)
  b.style.left = (left - wrapRect.left) + 'px'
  b.style.transform = 'none'

  // Never let the popup grow above the window's title bar; scroll inside
  // instead, so the window controls stay reachable.
  const bar = $('hfs-ai-titlebar')
  const topLimit = (bar ? bar.getBoundingClientRect().bottom : winRect.top) + 4
  const availH = Math.max(90, trgRect.top - topLimit - inset)
  b.style.maxHeight = availH + 'px'
  b.style.overflowY = 'auto'
  b.style.overscrollBehavior = 'contain'
}
// One-line meaning for each built-in file command, shown in the auto-search
// help balloon. Custom commands added via the admin config fall back to a
// generic description.
const FILE_COMMAND_DESC = {
  play: 'plays best audio/video match',
  open: 'opens best match (documents by default)',
  show: 'shows best image',
  list: 'lists matches, nothing opens',
  watch: 'plays best video match',
  listen: 'plays best audio match',
  view: 'shows best image',
  read: 'opens best document',
  info: 'lists matches with kind/size/path, nothing opens',
}

// Every type-modifier word from the current admin config (movie, song,
// picture, pdf, …), so users can see all the ways to narrow a file command to
// a specific kind — not just a sample. The "(s)" suffix signals that plural
// forms are accepted too, without printing a second chip for every word.
function buildTypeWordChips() {
  const chips = []
  for (const words of Object.values(FILE_TYPE_MODIFIERS)) {
    for (const w of words) chips.push(`<span class="ai-kw">${escHtml(w)}(s)</span>`)
  }
  return chips.join(' ')
}

// Shared, single-source builders for command help — used by BOTH the
// auto-search balloon and the "no model" reply message, so the whole command
// list is defined once and can never drift between the two places.
function patternChipsHTML(patterns) {
  return patterns.map(p => `<span class="ai-kw">${escHtml(p.label)}</span>`).join(' ')
}
// Compact grouped rows so the balloon stays short: related commands (and their
// aliases) share one row. Any word not covered by a group gets its own row.
const FILE_CMD_GROUPS = [
  { words: ['play', 'watch', 'listen'], desc: 'plays audio/video' },
  { words: ['open', 'read'],            desc: 'shows best documents' },
  { words: ['show', 'view'],            desc: 'shows best images' },
  { words: ['list', 'info'],            desc: 'shows a list — no auto play' },
]
function fileCommandsHelpHTML() {
  const rows = FILE_CMD_GROUPS.map(g => {
    const present = g.words.filter(w => FILE_COMMANDS.includes(w))
    if (!present.length) return ''
    // Each command word gets its own small box; the group description follows.
    const chips = present.map(w => `<span class="ai-kw">${escHtml(w)}</span>`).join(' ')
    return `<div class="ai-cmd-group">${chips}<span class="ai-cmd-desc">${escHtml(g.desc)}</span></div>`
  })
  FILE_COMMANDS.forEach(c => {
    if (!FILE_CMD_GROUPS.some(g => g.words.includes(c)))
      rows.push(`<div class="ai-cmd-group"><span class="ai-kw">${escHtml(c)}</span>` +
        `<span class="ai-cmd-desc">${escHtml(FILE_COMMAND_DESC[c] || 'file search on this server')}</span></div>`)
  })
  return rows.join('')
}
function buildSearchHelpHTML() {
  const groups = [
    { label: 'SEARCH DIRECTIVE — start with one', html: patternChipsHTML(SEARCH_DIRECTIVE) },
    { label: 'SEARCH TOPIC — start with one', html: patternChipsHTML(SEARCH_TOPIC) },
  ]
  // Only render groups that actually have triggers configured, so the balloon
  // always reflects the current admin config and never shows empty sections.
  let html = groups.filter(g => g.html).map(g => `<b>${g.label}</b>` + g.html).join('')

  // File-command quick help: what each command does, plus how to narrow by type.
  html += `<b>FILE COMMANDS — start with one</b>`
  html += fileCommandsHelpHTML()

  const typeChips = buildTypeWordChips()
  if (typeChips) {
    html += `<b>NARROW BY TYPE — add one after file command</b>${typeChips}`
  }

  html += `<div class="ai-balloon-tip">Clean keywords = better results. Leave out punctuation and extra words.</div>`
  return html
}
function buildSearchBalloon() {
  const b = $('ai-srch-balloon'); if (!b) return
  b.innerHTML = buildSearchHelpHTML()
}

// ── Auto-search keyword matching ──────────────────────────────────────
function buildDefaultSearchPatterns(csv) {
  return csv.split(',').map(s => s.trim()).filter(Boolean).map(phrase => ({
    // Anchored to the start of the message: Search command words/phrases only
    // fire when the message begins with one of them.
    re:    new RegExp('^\\s*' + phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+') + '\\b', 'i'),
    label: phrase,
  }))
}
function shouldAutoSearch(text) {
  const t = text.toLowerCase()
  return SEARCH_TOPIC.some(({ re }) => re.test(t)) || SEARCH_DIRECTIVE.some(({ re }) => re.test(t))
}

// Removes a leading "directive" phrase (search / look up / find out / …) from a
// message so it isn't sent to DuckDuckGo or given to the model. Topic commands
// (news, weather, price of, …) are left in place. Falls back to the original
// text if removing the directive would leave nothing to search.
function stripSearchDirective(text) {
  const t = text.trim()
  for (const { re } of SEARCH_DIRECTIVE) {
    const m = re.exec(t)
    if (m) {
      const rest = t.slice(m[0].length).replace(/^\s+/, '')
      return rest || text
    }
  }
  return text
}

// ── File command system ──────────────────────────────────────────────────
function matchFileCommand(text) {
  const t = text.trim()
  for (const cmd of FILE_COMMANDS) {
    const regex = new RegExp('^' + cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i')
    const match = regex.exec(t)
    if (match) {
      const rest = t.slice(match[0].length).trim()
      let kind = null
      const lowerRest = rest.toLowerCase()
      for (const [kindName, patterns] of Object.entries(MODIFIER_PATTERNS)) {
        for (const { re } of patterns) {
          if (re.test(lowerRest)) {
            kind = kindName
            break
          }
        }
        if (kind) break
      }
      if (!kind && COMMAND_BEHAVIOR[cmd]) {
        kind = COMMAND_BEHAVIOR[cmd].defaultKind
      }
      let searchQuery = rest
      for (const mod of Object.values(FILE_TYPE_MODIFIERS).flat()) {
        const forms = pluralForms(mod).map(escapeRegex).join('|')
        searchQuery = searchQuery.replace(new RegExp('\\b(?:' + forms + ')\\b', 'gi'), '')
      }
      searchQuery = searchQuery.replace(/\s+/g, ' ').trim()
      if (!searchQuery && rest) {
        searchQuery = rest
      }
      return {
        cmd: cmd,
        kind: kind,
        rest: searchQuery || '',
        autoOpen: COMMAND_BEHAVIOR[cmd] ? COMMAND_BEHAVIOR[cmd].autoOpen : false
      }
    }
  }
  return null
}

// ── File search / open / play ─────────────────────────────────────────
const FILE_STOPWORDS = new Set([
  'a','an','the','me','my','please','can','you','could','would','for','of','to','file','files',
  'video','audio','song','movie','episode','show','that','this','one','up','on','it','please,',
  'let','see','from','picture','pictures','photo','photos','photograph','photographs',
  'pic','pics','image','images','some','any'
])

function matchesKind(name, kindHint) {
  if (!kindHint) return true
  const k = fileKind(name)
  if (kindHint === 'media') return k === 'audio' || k === 'video'
  return k === kindHint
}

function extractFileQuery(rest) {
  const full = rest.toLowerCase()
    .replace(/[^\p{L}\p{N}\s._-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const words = full.split(' ').filter(w => w && !FILE_STOPWORDS.has(w))
  let title = full, qualifier = ''
  const m = FILE_QUERY_CONNECTORS.exec(full)
  if (m && m.index > 0 && m.index + m[0].length < full.length) {
    title = full.slice(0, m.index).trim()
    qualifier = full.slice(m.index + m[0].length).trim()
  }
  return { full, words, title, qualifier }
}

const FILE_QUERY_CONNECTORS = /\s+(?:by|from|in|inside|under)\s+/i

// ── Cancellable HFS file searches ─────────────────────────────────────────
// HFS.apiCall isn't abortable itself, so in-flight calls race against the
// AbortController signal (giving instant stop feedback) and the search loops
// check the signal between calls so no new requests start once cancelled.
function searchAbortError() {
  const e = new Error('Search stopped')
  e.name = 'AbortError'
  return e
}
function throwIfSearchAborted(signal) {
  if (signal && signal.aborted) throw searchAbortError()
}
function raceWithSignal(promise, signal) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(searchAbortError()); return }
    const onAbort = () => reject(searchAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v) },
      e => { signal.removeEventListener('abort', onAbort); reject(e) }
    )
  })
}

async function hfsListRaw(params, signal) {
  if (!window.HFS?.apiCall) return []
  throwIfSearchAborted(signal)
  let res
  try {
    res = await raceWithSignal(HFS.apiCall('get_file_list', params), signal)
  } catch (err) {
    if (err && err.name === 'AbortError') throw err
    console.warn('[hfs-ai] file list failed for', JSON.stringify(params), err)
    return []
  }
  return Array.isArray(res) ? res : (res?.list || res?.entries || [])
}

async function hfsSearchRaw(term, signal) {
  if (!term) return []
  throwIfSearchAborted(signal)
  const list = await hfsListRaw({ uri: '/', search: term, folders: false }, signal)
  return list.filter(e => e && e.n && !e.n.endsWith('/'))
}

async function hfsSearchFolders(term, signal) {
  if (!term) return []
  throwIfSearchAborted(signal)
  const list = await hfsListRaw({ uri: '/', search: term, folders: true }, signal)
  return list.filter(e => e && e.n && e.n.endsWith('/'))
}

function scoreFileMatch(name, full, words, qualifier) {
  const path = name.toLowerCase()
  const base = path.split('/').filter(Boolean).pop() || path
  let score = 0
  if (full) {
    if (base.includes(full)) score += 100
    else if (path.includes(full)) score += 35
  }
  for (const w of words) {
    if (base.includes(w)) score += 10
    else if (path.includes(w)) score += 4
  }
  if (qualifier) {
    const folderPath = path.slice(0, path.length - base.length)
    if (folderPath.includes(qualifier) || base.includes(qualifier)) score += 60
  }
  score -= base.length * 0.05
  return score
}

function scoreFolderMatch(path, words) {
  const p = path.toLowerCase()
  let score = 0, hits = 0
  for (const w of words) if (p.includes(w)) { score += 10; hits++ }
  if (hits > 1) score += 15 * (hits - 1)
  score -= p.length * 0.01
  return score
}

async function findMatchingFolders(words, signal) {
  if (!words.length) return []
  const merged = new Map()
  for (const w of words) {
    throwIfSearchAborted(signal)
    const res = await hfsSearchFolders(w, signal)
    for (const e of res) if (!merged.has(e.n)) merged.set(e.n, e)
  }
  return [...merged.values()]
    .map(e => ({ e, score: scoreFolderMatch(e.n, words) }))
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score)
}

function childUri(parentUri, entry) {
  if (entry.uri) {
    let u = entry.uri
    if (!/^https?:\/\//i.test(u) && !u.startsWith('/')) u = '/' + u
    const prefix = window.HFS?.prefixUrl || ''
    if (prefix && !u.startsWith(prefix)) u = prefix + u
    return u
  }
  const base = parentUri.endsWith('/') ? parentUri : parentUri + '/'
  const name = entry.n.replace(/\/$/, '').split('/').pop()
  return base + encodeURIComponent(name) + (entry.n.endsWith('/') ? '/' : '')
}

async function collectFilesRecursive(folderUri, kindHint, depth = 2, signal) {
  const list = await hfsListRaw({ uri: folderUri, folders: true }, signal)
  const files = [], subfolders = []
  for (const e of list) {
    if (!e || !e.n) continue
    const uri = childUri(folderUri, e)
    if (e.n.endsWith('/')) subfolders.push(uri)
    else files.push({ ...e, uri })
  }
  let out = files.filter(e => matchesKind(e.n, kindHint))
  if (depth > 0) {
    for (const sub of subfolders.slice(0, 5)) {
      throwIfSearchAborted(signal)
      out = out.concat(await collectFilesRecursive(sub, kindHint, depth - 1, signal))
    }
  }
  return out
}

async function hfsFileSearch(query, kindHint, signal) {
  throwIfSearchAborted(signal)
  const { full, words, title, qualifier } = extractFileQuery(query)
  const searchPhrase = qualifier ? title : full
  // Keep numeric tokens too (e.g. "2" in "epic vader 2") so a file containing
  // that exact number outranks a near-identical one ("vader 3").
  const significant = words.filter(w => w !== qualifier && (w.length >= 3 || /^\d+$/.test(w)))
  if (qualifier && qualifier.length >= 3 && !significant.includes(qualifier))
    significant.push(qualifier)
  const probeWords = significant.slice(0, 8)

  let candidates = searchPhrase ? await hfsSearchRaw(searchPhrase, signal) : []
  if (!candidates.length && probeWords.length) {
    const merged = new Map()
    for (const w of probeWords) {
      throwIfSearchAborted(signal)
      const res = await hfsSearchRaw(w, signal)
      for (const e of res) if (!merged.has(e.n)) merged.set(e.n, e)
    }
    candidates = [...merged.values()]
  }
  candidates = candidates.filter(e => matchesKind(e.n, kindHint))

  const scored = candidates.map(e => ({ e, score: scoreFileMatch(e.n, searchPhrase, significant, qualifier) }))
  const strongHit = scored.some(r => r.score >= 100)

  if (!strongHit && probeWords.length) {
    throwIfSearchAborted(signal)
    const folderHits = await findMatchingFolders(probeWords, signal)
    for (const { e: folder, score: folderScore } of folderHits.slice(0, 2)) {
      throwIfSearchAborted(signal)
      const inside = await collectFilesRecursive(fileEntryUri(folder), kindHint, 2, signal)
      for (const file of inside) {
        if (scored.some(r => r.e.n === file.n && r.e.uri === file.uri)) continue
        scored.push({ e: file, score: folderScore + Math.max(0, scoreFileMatch(file.n, searchPhrase, significant, qualifier)) })
      }
    }
  }

  if (!scored.length) return []

  // Return every collected match, up to the admin's FILE_SEARCH_TOTAL max. The
  // renderer lists them all in the scrollable result panel.
  return scored
    .sort((a, b) => b.score - a.score)
    .map(r => r.e)
    .slice(0, FILE_SEARCH_TOTAL)
}

function fileEntryUri(entry) {
  let uri = entry.uri || entry.n.split('/').map(encodeURIComponent).join('/')
  if (!/^https?:\/\//i.test(uri) && !uri.startsWith('/')) uri = '/' + uri
  const prefix = window.HFS?.prefixUrl || ''
  if (prefix && !uri.startsWith(prefix)) uri = prefix + uri
  return uri
}

const MEDIA_EXT = {
  video: ['mp4','mkv','webm','mov','avi','m4v'],
  audio: ['mp3','flac','wav','ogg','m4a','aac'],
  image: ['jpg','jpeg','png','gif','webp','avif','svg'],
  document: ['txt','pdf','doc','docx','odt','rtf','md','csv','log','epub','xls','xlsx','ppt','pptx'],
}
function fileKind(name) {
  const ext = (name.split('.').pop() || '').toLowerCase()
  for (const [kind, exts] of Object.entries(MEDIA_EXT)) if (exts.includes(ext)) return kind
  return 'other'
}

// ── Show auto-play memory (shared with the automatic-tiles plugin) ───────────
// HFS keeps the Show auto-play switch in its own component state and reports it
// to nobody, so a plugin cannot simply read it. This mirrors the automatic-tiles
// plugin exactly: watch the switch in the DOM (its aria-pressed attribute mirrors
// the state), remember a deliberate toggle in sessionStorage, and use that value
// when opening the viewer. The storage key is deliberately the SAME as the one
// automatic-tiles uses, so when both plugins are installed they agree and neither
// one fights the other. All of this is best-effort: if HFS ever changes the
// markup we quietly stop remembering and the default below still applies.
const AUTOPLAY_KEY = 'automatic-tiles/autoplay' // remembered for this browser session only
const AUTOPLAY_SELECTOR = '.file-show .bar .controls > div > button'

function readAutoPlay() {
  try {
    const stored = sessionStorage.getItem(AUTOPLAY_KEY)
    return stored === null ? false : stored === '1' // off until you ask for it
  } catch (_) {
    return false // storage unavailable (e.g. private mode): keep the default
  }
}

function storeAutoPlay(on) {
  try { sessionStorage.setItem(AUTOPLAY_KEY, on ? '1' : '0') } catch (_) {}
}

// The auto-play switch is the first button of that group; the optional seconds
// button is second.
function autoPlayButton(node) {
  try {
    const button = node?.closest?.('button')
    if (!button?.matches(AUTOPLAY_SELECTOR)) return
    return button.parentElement?.querySelector('button') === button ? button : undefined
  } catch (_) {
    return undefined // unexpected markup: stay quiet
  }
}

// Read the new value only once HFS has re-rendered the switch.
function rememberAutoPlay(button) {
  setTimeout(() => {
    try { storeAutoPlay(button.getAttribute('aria-pressed') === 'true') } catch (_) {}
  }, 0)
}

// Only a deliberate toggle is recorded, so merely opening a Show (which may well
// start with auto-play off) never overwrites the remembered choice.
function watchAutoPlayToggle() {
  const listen = (ev, fn) => {
    if (window.HFS?.domOn) HFS.domOn(ev, fn)
    else document.addEventListener(ev, fn, true)
  }
  listen('click', ev => {
    const button = autoPlayButton(ev.target)
    if (button) rememberAutoPlay(button)
  })
  listen('keydown', ev => {
    if (String(ev.key).toLowerCase() !== 'a' || ev.ctrlKey || ev.metaKey || ev.altKey) return
    const button = document.querySelector(AUTOPLAY_SELECTOR) // only there while a Show is open
    if (button) rememberAutoPlay(button)
  })
}

// ── Playback stop helpers (HFS file-show overlay) ────────────────────────────
// HFS.fileShow() opens a full-screen dialog overlay (`.dialog-backdrop.file-show`)
// and STACKS a new dialog on every call without closing the previous one, so an
// earlier file keeps playing underneath. These helpers close the open overlay(s)
// (HFS.dialogLib.closeDialog() unmounts the dialog, which removes the
// <audio>/<video> element and stops playback).

function hfsFileShowOpen() {
  return !!document.querySelector('.dialog-backdrop.file-show')
}

async function stopHfsPlayback() {
  const dl = window.HFS?.dialogLib
  // Primary path: HFS's own closeDialog() removes the top dialog (which unmounts
  // the media element). HFS may stack helper dialogs (e.g. its "click here to
  // play" prompt) above the show, so close repeatedly until no show remains.
  if (dl?.closeDialog) {
    let stopped = false
    for (let i = 0; i < 12 && hfsFileShowOpen(); i++) {
      dl.closeDialog()
      stopped = true
      await new Promise(r => setTimeout(r, 120)) // let HFS settle dialogs/history
    }
    updateStopPlayBtn()
    return stopped
  }
  // Fallback: HFS closes its file-show when ESC is pressed twice while it is
  // focused, so mimic that. Works even if dialogLib hasn't been exposed yet.
  if (hfsFileShowOpen()) {
    for (let i = 0; i < 3 && hfsFileShowOpen(); i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await new Promise(r => setTimeout(r, 80))
    }
  }
  updateStopPlayBtn()
  return false
}

// Expose for the inline title-bar button and for other scripts/tests.
window.stopHfsPlayback = stopHfsPlayback

function updateStopPlayBtn() {
  const b = $('ai-stopplay-btn')
  if (!b) return
  b.style.display = hfsFileShowOpen() ? '' : 'none'
}

// Keep the Stop button in sync with HFS's own overlay (user may also close it
// with ESC/clicks, which the chat can't know about otherwise). Also watches for
// the overlay closing or the media ending, so the cue can auto-advance.
function watchFileShow() {
  updateStopPlayBtn()
  let wasOpen = hfsFileShowOpen()
  let timer = 0
  const obs = new MutationObserver(() => {
    clearTimeout(timer)
    timer = setTimeout(onTick, 60) // debounce the frequent DOM churn
  })
  function onTick() {
    const open = hfsFileShowOpen()
    updateStopPlayBtn()
    if (open) {
      wireCueMediaEnded()
    } else if (wasOpen) {
      // The viewer went away (media ended and HFS closed it, or the user
      // closed it) — treat the current item as finished.
      onCueItemFinished()
    }
    wasOpen = open
  }
  obs.observe(document.body, { childList: true, subtree: true })
}

// Opens a file via HFS's own viewer. Returns true when it played/showed inside
// HFS (so the cue can auto-advance on close/end) and false when it fell back
// to opening in a new tab (no end detection possible there).
async function openOrPlayEntry(entry) {
  const uri  = fileEntryUri(entry)
  const kind = fileKind(entry.n)
  try {
    if (window.HFS?.DirEntry && window.HFS?.fileShow) {
      const de = new HFS.DirEntry(entry.n, entry)
      if (de.uri !== uri) {
        try { de.uri = uri } catch (_) {}
        if (de.uri !== uri)
          throw new Error(`DirEntry.uri is read-only — using plain link instead`)
      }
      if (!HFS.isShowSupported || HFS.isShowSupported(de)) {
        // Auto-stop whatever HFS is currently showing before stacking a new
        // file-show on top of it (prevents overlapping/lingering playback).
        await stopHfsPlayback()
        // Use the same remembered Show auto-play choice that automatic-tiles
        // applies: off until the user turns it on in HFS's viewer.
        const ok = HFS.fileShow(de, { startPlaying: readAutoPlay() })
        if (ok !== false) { updateStopPlayBtn(); return true }
      }
    }
  } catch (err) {
    console.warn('[hfs-ai] fileShow failed, falling back to plain link', err)
  }
  window.open(uri, '_blank')
  return false
}

// ── Cue (auto-play queue) ─────────────────────────────────────────────────
// A simple "next up" playlist for files played through HFS's own viewer.
// Clicking a result plays it now, "+" adds it to the queue, Stop clears the
// queue, and closing (or finishing) the current media auto-plays the next one.

function cueAdd(entry) {
  // Dedupe by file name/path: search results often lack a `uri` property
  // (it's derived later), so comparing uri would treat every item as a
  // duplicate of the first and cap the cue at one entry.
  if (playCue.some(c => c.n === entry.n)) return
  playCue.push(entry)
  cueRenderAll()
}

function cueClear() {
  playCue = []
  cueNow = null
  cueMediaActive = false
  cueRenderAll()
}

function cueSuppressFor(ms) {
  cueSuppress = true
  clearTimeout(cueSuppressT)
  cueSuppressT = setTimeout(() => { cueSuppress = false }, ms)
}

// Play an entry immediately. If it is media shown inside the HFS viewer, mark
// it as the cued "now playing" item so finishing it advances the queue.
async function playEntryNow(entry) {
  cueSuppressFor(1200)   // ignore the transient viewer close while switching
  const kind = fileKind(entry.n)
  const isMedia = kind === 'audio' || kind === 'video'
  const ok = await openOrPlayEntry(entry)
  if (ok && isMedia) {
    cueNow = entry
    cueMediaActive = true
  } else {
    cueNow = null
    cueMediaActive = false
  }
  cueRenderAll()
  return ok
}

// Called when the current viewer closes or its media ends (and it wasn't our
// own Stop / programmatic switch, which cueSuppress covers).
function onCueItemFinished() {
  if (cueSuppress) return
  if (!cueMediaActive) return   // nothing tracked (image/doc or external tab)
  playNextCued()
}

// Play the next queued item, skipping any that can't open in HFS's viewer.
async function playNextCued() {
  while (playCue.length) {
    const next = playCue.shift()
    cueRenderAll()
    const ok = await playEntryNow(next)
    if (ok) return true
  }
  cueNow = null
  cueMediaActive = false
  cueRenderAll()
  return false
}

// Stop playback and clear the cue (the interface Stop button).
function cueStopAll() {
  cueSuppressFor(1200)
  cueClear()
  stopHfsPlayback()
}

// Attach a one-shot 'ended' listener to HFS's media element so a track that
// finishes advances the cue even if HFS leaves its dialog open afterwards.
function wireCueMediaEnded() {
  const box = document.querySelector('.dialog-backdrop.file-show')
  if (!box) return
  const media = box.querySelector('audio, video')
  if (!media || media._cueWired) return
  media._cueWired = true
  media.addEventListener('ended', onCueItemFinished, { once: true })
}

// Show the cue button only once items are queued, and render the cue panel
// when it is open.
function cueRenderAll() {
  const cueBtn = $('ai-cue-btn')
  if (cueBtn) cueBtn.style.display = playCue.length ? '' : 'none'
  const badge = $('ai-cue-count')
  if (badge) {
    badge.textContent = String(playCue.length)
    badge.classList.toggle('on', playCue.length > 0)
  }
  if (!cuePanelOpen) return
  const hdr = $('ai-cue-hdr')
  if (hdr) hdr.textContent = playCue.length ? `Cue (${playCue.length})` : 'Cue'

  const nowEl = $('ai-cue-now')
  if (nowEl) {
    if (cueNow) {
      nowEl.style.display = ''
      nowEl.innerHTML = 'Now: <b>' + escHtml(cueNow.n.split('/').pop()) + '</b>'
    } else {
      nowEl.style.display = 'none'
    }
  }

  const listEl = $('ai-cue-list')
  if (listEl) {
    listEl.innerHTML = ''
    if (!playCue.length) {
      const empty = document.createElement('div')
      empty.className = 'ai-cue-empty'
      empty.textContent = 'Nothing queued.'
      listEl.appendChild(empty)
    } else {
      playCue.forEach((entry, i) => {
        const item = document.createElement('div')
        item.className = 'ai-cue-item'
        const nm = document.createElement('span')
        nm.className = 'ai-cue-item-name'
        nm.textContent = entry.n.split('/').pop()
        nm.title = entry.n
        nm.onclick = () => { playCue.splice(i, 1); playEntryNow(entry) }
        item.appendChild(nm)
        const rm = document.createElement('button')
        rm.type = 'button'
        rm.className = 'ai-cue-item-rm'
        rm.textContent = '✕'
        rm.title = 'Remove from cue'
        rm.onclick = () => { playCue.splice(i, 1); cueRenderAll() }
        item.appendChild(rm)
        listEl.appendChild(item)
      })
    }
  }

  const clearBtn = $('ai-cue-clear-btn')
  if (clearBtn) clearBtn.style.display = playCue.length ? '' : 'none'
}

function toggleCuePanel() {
  cuePanelOpen = !cuePanelOpen
  const p = $('ai-cue-panel')
  if (!p) return
  p.classList.toggle('open', cuePanelOpen)
  if (cuePanelOpen) cueRenderAll()
}

// ── Web search results (clickable list) ────────────────────────────────────
// Renders DuckDuckGo results inside the chat as a clickable list. Searches are
// list-only — no AI reply is generated underneath the results.
function webDomain(u) {
  try { return new URL(u).hostname.replace(/^www\./i, '') } catch (_) { return u }
}

function renderWebResults(bubble, results, query) {
  bubble.innerHTML = ''
  bubble.style.whiteSpace = 'normal'

  const wrap = document.createElement('div')
  wrap.className = 'ai-web-results'
  const hdr = document.createElement('div')
  hdr.className = 'ai-web-hdr'
  hdr.textContent = `Search results (${results.length})`
  wrap.appendChild(hdr)

  results.forEach(r => {
    const url = (r && typeof r.url === 'string' && r.url) ? r.url : '#'
    const row = document.createElement('div')
    row.className = 'ai-web-row'
    row.title = url

    const title = document.createElement('div')
    title.className = 'ai-web-title'
    title.textContent = (r && r.title) || url
    row.appendChild(title)

    // Source/domain line — judged at a glance, no extra fetch required.
    const source = document.createElement('div')
    source.className = 'ai-web-source'
    source.textContent = url.startsWith('http') ? webDomain(url) : url
    row.appendChild(source)

    if (r && r.snippet) {
      const sn = document.createElement('div')
      sn.className = 'ai-web-snippet'
      sn.textContent = r.snippet
      row.appendChild(sn)
    }

    // Full URL as a subtle second line.
    const urlLine = document.createElement('div')
    urlLine.className = 'ai-web-url'
    urlLine.textContent = url
    row.appendChild(urlLine)

    // textContent + plain links: untrusted titles/snippets can't inject markup.
    row.onclick = () => { window.open(url, '_blank', 'noopener,noreferrer') }
    wrap.appendChild(row)
  })
  bubble.appendChild(wrap)

  // Always offer to open the full DuckDuckGo results page for the query.
  if (query) {
    const more = document.createElement('a')
    more.className = 'ai-web-more'
    more.href = 'https://duckduckgo.com/?q=' + encodeURIComponent(query)
    more.target = '_blank'
    more.rel = 'noopener,noreferrer'
    more.textContent = 'Open results on DuckDuckGo →'
    bubble.appendChild(more)
  }
}

function renderFileActionResult(container, results, autoOpen = true) {
  container.innerHTML = ''
  container.style.whiteSpace = 'normal'
  if (!results.length) {
    container.textContent = 'No matching files found on the server.'
    return
  }

  const header = document.createElement('div')
  header.className = 'ai-file-header'
  container.appendChild(header)

  const list = document.createElement('div')
  list.className = 'ai-file-results'
  container.appendChild(list)

  function setActive(entry) {
    if (!autoOpen) {
      header.innerHTML = `Found <b>${results.length}</b> matching file${results.length === 1 ? '' : 's'}`
      return
    }
    const name = entry.n.split('/').pop()
    const kind = fileKind(entry.n)
    const verb = (kind === 'audio' || kind === 'video') ? 'Playing' : 'Opened'
    const size = entry.s != null ? ` (${(entry.s / 1024 / 1024).toFixed(1)} MB)` : ''
    header.innerHTML = `${verb}: <b>${escHtml(name)}</b>${size}`
    list.querySelectorAll('.ai-file-result').forEach(row =>
      row.classList.toggle('active', row.dataset.n === entry.n))
  }

  function addRow(entry) {
    const row = document.createElement('div')
    row.className  = 'ai-file-result'
    row.dataset.n   = entry.n

    // File name on top; kind · size and the full path are shown right inside
    // the row (they wrap within the box), so no hover is needed on any device.
    const nameEl = document.createElement('div')
    nameEl.className = 'ai-file-result-name'
    nameEl.textContent = entry.n.split('/').pop()
    row.appendChild(nameEl)

    const kind = fileKind(entry.n)
    const metaEl = document.createElement('div')
    metaEl.className = 'ai-file-result-meta'
    metaEl.textContent = entry.s != null ? `${kind} · ${formatBytes(entry.s)}` : kind
    row.appendChild(metaEl)

    const pathEl = document.createElement('div')
    pathEl.className = 'ai-file-result-path'
    pathEl.textContent = entry.n
    row.appendChild(pathEl)

    // A quick click plays the file now. Long-pressing a media row adds it to
    // the cue instead (and suppresses the click that would otherwise play it).
    let didHold = false
    if (kind === 'audio' || kind === 'video') {
      row.classList.add('ai-cueable')
      let holdTimer = null, sx = 0, sy = 0
      const cancelHold = () => { clearTimeout(holdTimer); holdTimer = null }
      row.addEventListener('pointerdown', e => {
        if (e.button !== 0) return
        cancelHold(); didHold = false
        sx = e.clientX; sy = e.clientY
        holdTimer = setTimeout(() => {
          holdTimer = null
          didHold = true
          cueAdd(entry)
          row.classList.add('cue-flash')
          setTimeout(() => row.classList.remove('cue-flash'), 500)
        }, 600)
      })
      row.addEventListener('pointermove', e => {
        if (holdTimer && (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8)) cancelHold()
      })
      row.addEventListener('pointerup', cancelHold)
      row.addEventListener('pointercancel', cancelHold)
      row.addEventListener('pointerleave', cancelHold)
    }
    row.addEventListener('click', () => {
      if (didHold) { didHold = false; return }
      playEntryNow(entry)
      setActive(entry)
    })
    // Suppress the native context menu (desktop right-click and some Android
    // long-presses) so it can't fight the long-press-to-cue gesture.
    row.addEventListener('contextmenu', e => e.preventDefault())
    list.appendChild(row)
  }

  results.forEach(addRow)
  setActive(results[0])
}


// ── Persona ──────────────────────────────────────────────────────────────
function updatePersonaDescs() {
  const trunc = s => {
    if (!s) return ''
    s = s.trim().replace(/\s+/g, ' ')
    return s.length > 60 ? s.slice(0, 57) + '…' : s
  }
  const std = $('ai-persona-desc-prompt1'); if (std) std.textContent = trunc(PERSONA_PROMPTS.prompt1) || '(empty)'
  const hum = $('ai-persona-desc-prompt2');    if (hum) hum.textContent = trunc(PERSONA_PROMPTS.prompt2)    || '(empty)'
}
function setPersona(m) {
  personaMode = m; LS.setItem('ai_persona', m)
  document.querySelectorAll('[data-persona]').forEach(el => el.classList.toggle('sel', el.dataset.persona === m))
  $('ai-settings-btn').classList.toggle('active', m !== 'prompt1' || speakMode !== 'off')
  $('ai-settings-dd').classList.remove('open')
  const prompt = PERSONA_PROMPTS[m] || ''
  if (history.length && history[0].role === 'system') history[0].content = prompt
}
function openPromptEditor(m) {
  editingPersona = m
  $('ai-prompt-editor-label').textContent = `Edit ${m === 'prompt2' ? 'Prompt 2' : 'Prompt 1'} prompt`
  $('ai-prompt-editor-text').value        = PERSONA_PROMPTS[m] || ''
  $('ai-prompt-editor').style.display     = 'block'
  $('ai-settings-dd').classList.add('open')
}
function closePromptEditor() { editingPersona = null; $('ai-prompt-editor').style.display = 'none' }
function savePromptEditor() {
  if (!editingPersona) return
  const val = $('ai-prompt-editor-text').value
  PERSONA_PROMPTS[editingPersona] = val
  if (editingPersona === 'prompt1') SERVER_PROMPT1_PROMPT = val;
  LS.setItem(editingPersona === 'prompt1' ? 'ai_prompt_prompt1' : 'ai_prompt_prompt2', val)
  if (personaMode === editingPersona && history.length && history[0].role === 'system') history[0].content = val
  updatePersonaDescs(); closePromptEditor()
}
function resetPromptEditor() {
  if (!editingPersona) return
  const def = editingPersona === 'prompt1' ? SERVER_PROMPT1_PROMPT : SERVER_PROMPT2_PROMPT
  PERSONA_PROMPTS[editingPersona] = def
  LS.removeItem(editingPersona === 'prompt1' ? 'ai_prompt_prompt1' : 'ai_prompt_prompt2')
  if (personaMode === editingPersona && history.length && history[0].role === 'system') history[0].content = def
  $('ai-prompt-editor-text').value = def
  updatePersonaDescs()
}

// ── Theme ─────────────────────────────────────────────────────────────────
function setTheme(t) {
  chatTheme = t; LS.setItem('ai_theme', t)
  document.querySelectorAll('[data-theme]').forEach(el => el.classList.toggle('sel', el.dataset.theme === t))
  applyTheme()
  $('ai-settings-dd').classList.remove('open')
}
function applyTheme() {
  const root = $('hfs-ai-root')
  if (!root) return
  const t = AI_THEMES.includes(chatTheme) ? chatTheme : 'hfs'
  root.setAttribute('data-ai-theme', t)
}

// ── Speak ─────────────────────────────────────────────────────────────────
function setSpeakMode(m, userAction = false) {
  speakMode = m; LS.setItem('ai_speak', m)
  if (m === 'off' && userAction) LS.setItem('ai_mic_speak_set', '1')
  window.speechSynthesis.cancel()
  document.querySelectorAll('[data-speak]').forEach(el => el.classList.toggle('sel', el.dataset.speak === m))
  $('ai-settings-btn').classList.toggle('active', personaMode !== 'prompt1' || m !== 'off')
  $('ai-settings-dd').classList.remove('open')
}

// ── Think mode ───────────────────────────────────────────────────────────
function setThinkMode(m) {
  thinkMode = m; LS.setItem('ai_think', m)
  document.querySelectorAll('[data-think]').forEach(el => el.classList.toggle('sel', el.dataset.think === m))
  $('ai-settings-dd').classList.remove('open')
}

// ── Settings sliders ─────────────────────────────────────────────────────
function initSettingsSliders() {
  const npi = $('ai-np-input'); if (!npi) return
  npi.value    = numPredict
  npi.onchange = () => {
    let v = parseInt(npi.value, 10)
    if (isNaN(v) || v < -1) v = -1; if (v > 8192) v = 8192
    npi.value = v; numPredict = v; LS.setItem('ai_numpredict', v)
  }
  const tpi = $('ai-tmp-input'); if (!tpi) return
  tpi.value    = temperature
  tpi.onchange = () => {
    let v = parseFloat(tpi.value)
    if (isNaN(v) || v < 0) v = 0; if (v > 2) v = 2
    tpi.value = v; temperature = v; LS.setItem('ai_temp', v)
  }
}

// ── Admin locks ──────────────────────────────────────────────────────────
function applyAdminLocks() {
  // Persona/Speak/Think/Values only matter while a model is reachable, so they
  // are hidden when Ollama is offline; admin locks can additionally remove some
  // of them. Theme and the Defaults reset are always shown, keeping appearance
  // configurable even on AI-less servers.
  const on = aiOnline
  const show = (id, visible) => { const el = $(id); if (el) el.style.display = visible ? '' : 'none' }
  show('ai-persona-section', on && !SRV.disablePersonaSwitch)
  show('ai-speak-section',   on)
  show('ai-think-section',   on && !SRV.disableThink)
  show('ai-values-section',  on && !SRV.disableAiValues)
  applyWhisperUI()
  if (SRV.lockModel) {
    const t = $('ai-model-trigger'); if (t) { t.style.cursor = 'default'; t.title = '' }
    const c = document.querySelector('.ai-model-caret'); if (c) c.style.display = 'none'
  }
}

// ── Init history with persona system prompt ────────────────────────────
function initHistory() {
  const prompt = PERSONA_PROMPTS[personaMode] || ''
  history = [{ role: 'system', content: prompt }]
}

// ── Chat controls ────────────────────────────────────────────────────────
window.aiResetDefaults = async function () {
  $('ai-settings-dd').classList.remove('open')
  const ok = await askConfirm('Reset to defaults?', 'This will reset persona, speak, temperature, and response length to their default values.', 'Reset')
  if (!ok) return
  ;['ai_persona','ai_speak','ai_think','ai_numpredict','ai_temp','ai_mic_speak_set','ai_prompt_prompt1','ai_prompt_prompt2','ai_ground']
    .forEach(k => LS.removeItem(k))
  PERSONA_PROMPTS.prompt1 = SERVER_PROMPT1_PROMPT
  PERSONA_PROMPTS.prompt2    = SERVER_PROMPT2_PROMPT
  updatePersonaDescs()
  personaMode = SRV.persona ?? 'prompt1'
  speakMode   = SRV.speak       ?? 'off'
  thinkMode   = SRV.think       ?? 'off'
  numPredict  = SRV.numPredict  ?? -1
  temperature = SRV.temperature ?? 1.0
  groundResults = true; applyGroundUI()
  setPersona(personaMode); setSpeakMode(speakMode); setThinkMode(thinkMode); initSettingsSliders()
}

window.aiDownloadConvo = function () {
  if (!history.length) return
  const lines = history.filter(m => m.role !== 'system')
    .map(m => `[${m.role === 'user' ? 'You' : ollamaModel}]\n${m.content}`)
  mobileDownload(lines.join('\n\n---\n\n'), `${ollamaModel}-${Date.now()}.txt`, 'text/plain')
}

// ── Drag: floating button with long-press support ──────────────────────────
function initDrag() {
  const btn = $('hfs-ai-btn')
  const sx  = LS.getItem('ai_btn_x'), sy = LS.getItem('ai_btn_y')
  if (sx !== null && sy !== null) {
    btn.style.right = btn.style.bottom = 'auto'
    btn.style.left  = sx + 'px'; btn.style.top = sy + 'px'
  }
  
  let longPressTimer = null
  let isLongPress = false
  
  btn.addEventListener('pointerdown', e => {
    if (e.button !== 0) return
    
    // Start long press timer
    isLongPress = false
    longPressTimer = setTimeout(() => {
      isLongPress = true
      // Reset positions on long press
      resetPositions(e)
      if (navigator.vibrate) navigator.vibrate(30)
    }, 600)
    
    const rect = btn.getBoundingClientRect()
    dragOffX = e.clientX - rect.left; dragOffY = e.clientY - rect.top; isDragging = false
    
    function onMove(e) {
      // Cancel long press on move
      clearTimeout(longPressTimer)
      
      const dx = Math.abs(e.clientX - (rect.left + dragOffX)), dy = Math.abs(e.clientY - (rect.top + dragOffY))
      if (!isDragging && (dx > 4 || dy > 4)) isDragging = true
      if (!isDragging) return
      let x = Math.max(0, Math.min(window.innerWidth  - btn.offsetWidth,  e.clientX - dragOffX))
      let y = Math.max(0, Math.min(window.innerHeight - btn.offsetHeight, e.clientY - dragOffY))
      btn.style.right = btn.style.bottom = 'auto'
      btn.style.left  = x + 'px'; btn.style.top = y + 'px'
    }
    
    function onUp() {
      clearTimeout(longPressTimer)
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup',   onUp)
      if (isDragging) {
        LS.setItem('ai_btn_x', parseInt(btn.style.left))
        LS.setItem('ai_btn_y', parseInt(btn.style.top))
        setTimeout(() => { isDragging = false }, 0)
      }
    }
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup',   onUp)
  })

  // Right-click resets position
  btn.addEventListener('contextmenu', e => {
    e.preventDefault()
    resetPositions(e)
    if (navigator.vibrate) navigator.vibrate(30)
  })
}
// ── Reset positions ──────────────────────────────────────────────────────────
function resetPositions(e) {
  if (e) e.preventDefault()
  // Clear all position/size storage
  ;['ai_btn_x','ai_btn_y','ai_win_x','ai_win_y','ai_win_width','ai_win_height'].forEach(k => LS.removeItem(k))
  
  const btn = $('hfs-ai-btn')
  const win = $('hfs-ai-window')
  
  // Reset button position
  btn.style.left = btn.style.top = btn.style.right = btn.style.bottom = ''
  
  // Reset window position and size
  if (win) {
    restoreWinFit()
    win.style.left = win.style.top = win.style.right = win.style.bottom = ''
    win.style.width = ''
    win.style.height = ''
    // If maximized, restore to normal
    if (isMaximized) {
      isMaximized = false
      win.classList.remove('maximized')
      const maxBtn = $('ai-maximize-btn')
      if (maxBtn) {
        maxBtn.innerHTML = `<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>`
        maxBtn.title = 'Maximize'
      }
    }
  }
  scheduleViewportFit()
  
  // Show a brief feedback
  const btnEl = $('hfs-ai-btn')
  if (btnEl) {
    btnEl.style.transform = 'scale(0.9)'
    setTimeout(() => { btnEl.style.transform = '' }, 300)
  }
}

// ── Drag: window titlebar ──────────────────────────────────────────────
function initWindowDrag() {
  const win    = $('hfs-ai-window')
  const titlebar = $('hfs-ai-titlebar')
  let wdragOffX = 0, wdragOffY = 0, wdragging = false
  
  titlebar.addEventListener('pointerdown', e => {
    if (e.button !== 0) return
    if (e.target.closest('button,input,select,#ai-model-trigger')) return
    if (isMaximized) {
      // Restore from maximize before dragging
      toggleMaximize(e)
      // Recalculate after restore
      const rect = win.getBoundingClientRect()
      wdragOffX = e.clientX - rect.left
      wdragOffY = e.clientY - rect.top
    } else {
      const rect = win.getBoundingClientRect()
      wdragOffX = e.clientX - rect.left
      wdragOffY = e.clientY - rect.top
    }
    wdragging = false
    titlebar.style.cursor = 'grabbing'
    
    function onMove(e) {
      const dx = Math.abs(e.clientX - (parseInt(win.style.left) + wdragOffX || 0))
      const dy = Math.abs(e.clientY - (parseInt(win.style.top) + wdragOffY || 0))
      if (!wdragging && (dx > 4 || dy > 4)) wdragging = true
      if (!wdragging) return
      
      let x = Math.max(0, Math.min(window.innerWidth - win.offsetWidth, e.clientX - wdragOffX))
      let y = Math.max(0, Math.min(window.innerHeight - win.offsetHeight, e.clientY - wdragOffY))
      win.style.right = win.style.bottom = 'auto'
      win.style.left = x + 'px'
      win.style.top = y + 'px'
    }
    function onUp() {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      titlebar.style.cursor = ''
      if (wdragging) {
        LS.setItem('ai_win_x', parseInt(win.style.left))
        LS.setItem('ai_win_y', parseInt(win.style.top))
      }
    }
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
  })
}

// ── Window resizing ─────────────────────────────────────────────────────
function initResize() {
  const win = $('hfs-ai-window')
  const MIN_W = 320, MIN_H = 400

  // Creates a corner resize grip. `move(dx, dy, startRect)` receives the
  // pointer delta since pointerdown plus the window's starting rect so each
  // corner can keep the opposite corner anchored.
  function makeHandle(extraCls, glyph, move) {
    const handle = document.createElement('div')
    handle.className = 'ai-resize-handle' + (extraCls ? ' ' + extraCls : '')
    handle.innerHTML = glyph
    win.appendChild(handle)

    let resizing = false
    let startX, startY, startRect

    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return
      if (isMaximized) return
      resizing = true
      startRect = win.getBoundingClientRect()
      startX = e.clientX
      startY = e.clientY
      handle.style.opacity = '0.5'

      function onMove(e) {
        if (!resizing) return
        move(e.clientX - startX, e.clientY - startY, startRect)
      }
      function onUp() {
        resizing = false
        handle.style.opacity = '1'
        if (!isMaximized) {
          const rect = win.getBoundingClientRect()
          LS.setItem('ai_win_width', Math.round(rect.width))
          LS.setItem('ai_win_height', Math.round(rect.height))
        }
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
      }
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
    })
  }

  // Bottom-right grip: the top-left corner stays anchored while the window
  // grows/shrinks toward the bottom-right.
  makeHandle('br', '◢', (dx, dy, r) => {
    const newW = Math.max(MIN_W, r.width + dx)
    const newH = Math.max(MIN_H, r.height + dy)
    win.style.width  = newW + 'px'
    win.style.height = newH + 'px'
  })

  // Top-left grip: the bottom-right corner stays anchored while the window
  // grows/shrinks toward the top-left, moving the left/top edges too.
  makeHandle('tl', '◤', (dx, dy, r) => {
    const right  = r.right
    const bottom = r.bottom
    let newW = Math.max(MIN_W, right - (r.left + dx))
    let newH = Math.max(MIN_H, bottom - (r.top + dy))
    win.style.right = win.style.bottom = 'auto'
    win.style.left  = (right - newW) + 'px'
    win.style.top   = (bottom - newH) + 'px'
    win.style.width  = newW + 'px'
    win.style.height = newH + 'px'
  })
}

// ── Alt+A visibility toggle ────────────────────────────────────────────
function toggleUIVisibility() {
  uiVisible = !uiVisible
  const root = $('hfs-ai-root')
  if (!uiVisible) {
    root.style.display = 'none'
    LS.setItem('ai_ui_hidden', '1')
  } else {
    root.style.display = ''
    LS.removeItem('ai_ui_hidden')
  }
}

function restoreUIVisibility() {
  if (LS.getItem('ai_ui_hidden') === '1') {
    uiVisible = false
    $('hfs-ai-root').style.display = 'none'
  }
}
document.addEventListener('keydown', e => {
  if (e.altKey && e.key.toLowerCase() === 'a') { e.preventDefault(); toggleUIVisibility() }
})

// When the chat window is open, keep keyboard input inside the chat
// interface so it does not bubble up to the HFS server page and trigger
// its keyboard shortcuts. The chat's own global shortcut (Alt+A) is
// handled here first so it keeps working while the panel is open.
document.addEventListener('keydown', e => {
  if (!panelOpen) return
  const win = $('hfs-ai-window')
  // Only intercept keys that originate inside the chat window
  if (!win || !win.contains(e.target)) return
  // Preserve the chat's own global shortcuts
  if (e.altKey && e.key.toLowerCase() === 'a') { e.preventDefault(); toggleUIVisibility(); return }
  // Stop the key from reaching HFS server page handlers
  e.stopPropagation()
})

// ── Wire all events ─────────────────────────────────────────────────────
function wire() {
  on('hfs-ai-btn',        'click', togglePanel)
  on('ai-close-btn',      'click', closePanel)
  on('hfs-ai-btn', 'contextmenu', resetPositions)
  on('ai-maximize-btn',   'click', (e) => toggleMaximize(e))
  on('ai-history-btn',    'click', toggleHistorySidebar)
  on('ai-deleteall-btn',  'click', deleteAllChats)
  on('ai-history-close-btn','click', toggleHistorySidebar)
  on('ai-newchat-btn', 'click', () => {
    history = []; currentChatId = null; attachments = []; lastSearch = null; renderAttBar()
    $('hfs-ai-msgs').querySelectorAll('.ai-msg-group').forEach(n => n.remove())
    $('hfs-ai-empty').style.display = ''
    if (historyOpen) { historyOpen = false; $('hfs-ai-history-sidebar').classList.remove('open') }
    initHistory()
  })
  on('ai-model-trigger','click', () => { if (!SRV.lockModel) toggleModelPop() })
  on('hfs-ai-send', 'click', handleSendStop)

  // Paperclip
  ;(function () {
    const btn = $('ai-attach-btn')
    let holdTimer = null, didHold = false
    async function triggerDownload() {
      if (!history.filter(m => m.role !== 'system').length) return
      const ok = await askConfirm('Download chat?', 'Save the current conversation as a text file.', 'Download')
      if (!ok) return
      aiDownloadConvo()
      btn.classList.add('active'); setTimeout(() => btn.classList.remove('active'), 800)
    }
    btn.addEventListener('click', () => { if (didHold) { didHold = false; return } $('ai-file-input').click() })
    btn.addEventListener('contextmenu', e => { e.preventDefault(); triggerDownload() })
    btn.addEventListener('pointerdown', e => {
      if (e.button !== 0) return
      didHold = false
      holdTimer = setTimeout(() => { didHold = true; triggerDownload() }, 600)
    })
    const cancelHold = () => { clearTimeout(holdTimer); holdTimer = null }
    btn.addEventListener('pointerup',    cancelHold)
    btn.addEventListener('pointerleave', cancelHold)
  })()

  // Search — click runs an explicit web search whose results are listed in the
  // chat; press-and-hold (or right-click) toggles whether the AI reads them.
  ;(function () {
    const btn = $('ai-search-btn')
    let holdTimer = null, didHold = false
    const cancelHold = () => { clearTimeout(holdTimer); holdTimer = null }
    btn.addEventListener('click', () => { if (didHold) { didHold = false; return } sendMessage(true) })
    btn.addEventListener('contextmenu', e => { e.preventDefault(); window.toggleGrounding() })
    btn.addEventListener('pointerdown', e => {
      if (e.button !== 0) return
      didHold = false
      holdTimer = setTimeout(() => {
        didHold = true; window.toggleGrounding()
        btn.classList.add('active'); setTimeout(() => btn.classList.remove('active'), 300)
      }, 600)
    })
    btn.addEventListener('pointerup',    cancelHold)
    btn.addEventListener('pointerleave', cancelHold)
    applyGroundUI()
  })()

  on('ai-file-input', 'change', e => handleFiles(e.target.files))
// Settings button - direct handler
document.getElementById('ai-settings-btn').addEventListener('click', function(e) {
  e.stopPropagation();
  const dd = document.getElementById('ai-settings-dd');
  dd.classList.toggle('open');
  if (dd.classList.contains('open')) {
    initSettingsSliders();
  }
});
  on('ai-mute-btn','click', () => {
    window.speechSynthesis.cancel()
    ttsActive = false; ttsQueue = []; ttsBuffer = ''; ttsSpeaking = false
    $('ai-mute-btn').style.display = 'none'
    document.querySelectorAll('.ai-speak-btn.on').forEach(b => {
      b.classList.remove('on')
      b.querySelector('#spkon').style.display  = ''
      b.querySelector('#spkoff').style.display = 'none'
    })
  })
  on('ai-stopplay-btn', 'click', e => {
    e.stopPropagation()
    cueStopAll()
  })
  on('ai-cue-clear-btn', 'click', e => {
    e.stopPropagation()
    cueClear()
  })
  on('ai-cue-btn', 'click', e => {
    e.stopPropagation()
    toggleCuePanel()
  })

  document.querySelectorAll('[data-persona]').forEach(el => el.addEventListener('click', () => setPersona(el.dataset.persona)))
  document.querySelectorAll('[data-edit-persona]').forEach(el =>
    el.addEventListener('click', e => { e.stopPropagation(); openPromptEditor(el.dataset.editPersona) })
  )
  $('ai-prompt-editor-save').addEventListener('click',   e => { e.stopPropagation(); savePromptEditor() })
  $('ai-prompt-editor-reset').addEventListener('click',  e => { e.stopPropagation(); resetPromptEditor() })
  $('ai-prompt-editor-cancel').addEventListener('click', e => { e.stopPropagation(); closePromptEditor() })
  $('ai-prompt-editor-text').addEventListener('click',   e => e.stopPropagation())

  document.querySelectorAll('[data-speak]').forEach(el => el.addEventListener('click', () => setSpeakMode(el.dataset.speak, true)))
  document.querySelectorAll('[data-think]').forEach(el => el.addEventListener('click', () => setThinkMode(el.dataset.think)))
  document.querySelectorAll('[data-theme]').forEach(el => el.addEventListener('click', () => setTheme(el.dataset.theme)))

  const ta = $('hfs-ai-textarea')
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage() } })
  ta.addEventListener('input',   () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 150) + 'px' })

  // Press-and-hold on one of your own messages loads its text into the input
  // box so you can tweak it, then press Enter to resend.
  ;(function () {
    const list = $('hfs-ai-msgs')
    if (!list) return
    let holdTimer = null, holdGroup = null, sx = 0, sy = 0
    const cancelHold = () => { clearTimeout(holdTimer); holdTimer = null; holdGroup = null }
    list.addEventListener('pointerdown', e => {
      const g = e.target.closest('.ai-msg-group.user')
      if (!g || isStreaming) return
      if (e.target.closest('button, a, textarea')) return
      cancelHold()
      holdGroup = g
      sx = e.clientX; sy = e.clientY
      holdTimer = setTimeout(() => {
        if (!holdGroup) return
        const group = holdGroup
        holdGroup = null
        const text = group._aiText || ''
        const inp  = $('hfs-ai-textarea')
        if (!inp || !text) return
        inp.value = text
        inp.style.height = 'auto'
        inp.style.height = Math.min(inp.scrollHeight, 150) + 'px'
        inp.focus()
        inp.setSelectionRange(inp.value.length, inp.value.length)
        group.classList.add('ai-resend-on')
        setTimeout(() => group.classList.remove('ai-resend-on'), 500)
      }, 600)
    })
    list.addEventListener('pointermove', e => {
      if (holdGroup && (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8)) cancelHold()
    })
    list.addEventListener('pointerup',    cancelHold)
    list.addEventListener('pointercancel', cancelHold)
    list.addEventListener('pointerleave', cancelHold)
  })()

  $('hfs-ai-msgs').addEventListener('scroll', () => {
    const b = $('hfs-ai-msgs'); userScrolledUp = (b.scrollHeight - b.scrollTop - b.clientHeight) > 80
  })

  // Code-block Copy/Download — handled by delegation on the messages container.
  // DOMPurify strips inline onclick attributes from AI-rendered HTML, so a
  // delegated listener (attached to the container, not to generated markup) is
  // the only wiring that survives sanitization.
  $('hfs-ai-msgs').addEventListener('click', e => {
    const btn = e.target.closest('.ai-copy-btn')
    if (!btn) return
    if (btn.dataset.aiCodeAction === 'copy') aiCopyCode(btn)
    else if (btn.dataset.aiCodeAction === 'download') aiDownloadCode(btn)
  })

  // Close popovers on outside click
  document.addEventListener('click', e => {
    if (!e.target.closest('#hfs-ai-model-pop')        && !e.target.closest('#ai-model-trigger'))
      $('hfs-ai-model-pop').classList.remove('open')
    if (!e.target.closest('#ai-settings-dd'))
      $('ai-settings-dd').classList.remove('open')
    if (!e.target.closest('.ai-search-info-wrap'))
      $('ai-srch-balloon').classList.remove('on')
    if (!e.target.closest('#hfs-ai-history-sidebar') && !e.target.closest('#ai-history-btn'))
      if (historyOpen) { historyOpen = false; $('hfs-ai-history-sidebar').classList.remove('open') }
    if (!e.target.closest('#ai-cue-panel') && !e.target.closest('#ai-cue-btn'))
      if (cuePanelOpen) { cuePanelOpen = false; $('ai-cue-panel').classList.remove('open') }
  })

  setPersona(personaMode); setSpeakMode(speakMode); setThinkMode(thinkMode)
  document.querySelectorAll('[data-theme]').forEach(el => el.classList.toggle('sel', el.dataset.theme === chatTheme))
}

// ── Boot: fetch server defaults ────────────────────────────────────────
async function fetchDefaults() {
  try {
    const d = await fetchDefaultsJSON()
    SRV = d

    if (d.prompt1Prompt !== undefined) {
      SERVER_PROMPT1_PROMPT     = d.prompt1Prompt
      PERSONA_PROMPTS.prompt1   = d.prompt1Prompt
    }
    if (d.prompt2Prompt !== undefined) {
      SERVER_PROMPT2_PROMPT      = d.prompt2Prompt
      PERSONA_PROMPTS.prompt2    = d.prompt2Prompt
    }

    applySearchDefaults(d)

    const stdOvr = LS.getItem('ai_prompt_prompt1'), humOvr = LS.getItem('ai_prompt_prompt2')
    if (stdOvr !== null) PERSONA_PROMPTS.prompt1 = stdOvr
    if (humOvr !== null) PERSONA_PROMPTS.prompt2    = humOvr

  } catch (_) {}

  if (personaMode === null) personaMode = SRV.persona ?? 'prompt1'
  if (speakMode   === null) speakMode   = SRV.speak        ?? 'off'
  if (thinkMode   === null) thinkMode   = SRV.think        ?? 'off'
  if (numPredict  === null) numPredict  = SRV.numPredict   ?? -1
  if (temperature === null) temperature = SRV.temperature  ?? 1.0

  if (SRV.disablePersonaSwitch) personaMode = SRV.persona ?? 'prompt1'
  if (SRV.disableThink)         thinkMode   = SRV.think      ?? 'off'
  if (SRV.disableAiValues)      { numPredict = SRV.numPredict ?? -1; temperature = SRV.temperature ?? 1.0 }

  if (!ollamaModel && SRV.model) ollamaModel = SRV.model.replace(/:latest$/i, '')
  if (SRV.lockModel && SRV.model) {
    ollamaModel = SRV.model.replace(/:latest$/i, '')
    LS.setItem('ai_model', ollamaModel)
  }
  if (chatTheme === null) chatTheme = SRV.theme ?? 'hfs'
}

// ── Search/file config helpers ────────────────────────────────────────────
// Shared by fetchDefaults (boot) and refreshSearchConfig (balloon open), so
// the balloon always shows the admin's current configuration. Empty string
// values intentionally produce empty trigger sets, letting empty/disabled
// groups be hidden instead of showing stale defaults.
function applySearchDefaults(d) {
  // File commands are fixed built-ins (see FILE_COMMANDS) and are never
  // overridden from the server; only the type-modifier vocabulary is.
  if (d.fileTypeModifiers) {
    const groups = d.fileTypeModifiers.split(',').map(s => s.trim())
    const newModifiers = {}
    for (const group of groups) {
      const parts = group.split('/').map(s => s.trim())
      if (parts.length >= 2) {
        const kind = parts[0].toLowerCase()
        const words = parts.slice(1)
        newModifiers[kind] = words
      }
    }
    if (Object.keys(newModifiers).length) {
      FILE_TYPE_MODIFIERS = newModifiers
      MODIFIER_PATTERNS = buildModifierPatterns()
    }
  }
  const toPatterns = str => buildDefaultSearchPatterns(str)
  if (d.searchCommands  !== undefined) SEARCH_TOPIC = toPatterns(d.searchCommands)
  if (d.searchDirectives !== undefined) SEARCH_DIRECTIVE = toPatterns(d.searchDirectives)
  if (d.fileSearchMaxResults !== undefined && d.fileSearchMaxResults > 0) FILE_SEARCH_TOTAL = Math.max(1, Math.min(d.fileSearchMaxResults, 1000))
}

async function fetchDefaultsJSON() {
  const r = await fetch(AI + '/defaults', { signal: AbortSignal.timeout(4000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

// Re-pulls the latest admin search/file config so the balloon reflects
// server-side changes without a page reload. Fails silently to the
// last-known configuration (e.g. a transient network blip).
async function refreshSearchConfig() {
  try {
    applySearchDefaults(await fetchDefaultsJSON())
  } catch (_) {}
}

// ── Login / logout watcher ─────────────────────────────────────────────
function watchLoginTransition() {
  function getLabelText() { return document.querySelector('#login-button .label')?.textContent.trim() || null }
  function isLoginLabel(t) { return !t || t.toLowerCase() === 'login' }
  let lastWasGuest = isLoginLabel(getLabelText())

  function onTransition() {
    const nowGuest = isLoginLabel(getLabelText())
    if (nowGuest === lastWasGuest) return
    lastWasGuest = nowGuest
    if (!$('hfs-ai-root')) { if (!nowGuest) init(); return }
    detectGuest(); currentChatId = null; history = []
    $('hfs-ai-msgs').querySelectorAll('.ai-msg-group').forEach(n => n.remove())
    $('hfs-ai-empty').style.display = ''
    loadChatList()
  }

  const nav = document.querySelector('nav, header, #hfs-menu, body')
  new MutationObserver(onTransition).observe(nav || document.body, { subtree: true, childList: true, characterData: true })
}

// ── Main init ────────────────────────────────────────────────────────────
async function init() {
  watchAutoPlayToggle()
  await Promise.all([fetchDefaults(), loadMarked(), loadDOMPurify()])
  if (SRV.requireLogin && !HFS?.state?.username) { watchLoginTransition(); return }
  buildHTML()
  restoreUIVisibility()
  applyTheme()
  updatePersonaDescs()
  wire()
  applyAdminLocks()
  initDrag()
  initWindowDrag()
  initResize()
  initViewportFit()
  initDragDrop()
  initHistory()
  detectGuest()
  loadChatList()
  checkStatus()
  checkWhisper()
  watchLoginTransition()
  watchFileShow()
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
else init()

})();

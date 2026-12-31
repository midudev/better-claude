import { atom, memberOf, read, update } from 'claude-code'
import type { Elements, EngineInterface, EventOf, ImageSource, Register, RenderElement } from 'claude-code'

import { fit, parseBmp, toCells } from './pixels'
import type { Pixels } from './pixels'
import { LINUX, MACOS, OPEN_FILE, WINDOWS, WINDOWS_CONVERT, powershell } from './window'
import type { Picture, Shown } from '../types'

type Engine = EngineInterface
type RenderOf<C extends string> = Extract<EventOf['ui.render'], { component: C, surface: 'terminal' }>
type Bounds = { columns: number; rows: number }
type Ui = Elements['terminal']

// A transcript row: a card floats over the rows above the end of one.
type Row = RenderOf<'UserMessage' | 'AssistantMessage' | 'ToolUse' | 'ToolResult' | 'ToolGroup' | 'CommandOutput' | 'TurnDuration' | 'InfoNotice'>
type OnScreen = NonNullable<Row['props']['onScreen']>

const draft = atom({ plugin: 'image-preview', key: 'draft' } as const, [] as number[])
const pictures = atom({ plugin: 'image-preview', key: 'pictures' } as const, {} as Record<string, Picture>)
const shown = atom({ plugin: 'image-preview', key: 'shown' } as const, null as Shown | null)
const hosting = atom({ plugin: 'image-preview', key: 'hosting' } as const, false)

const TOKEN = /\[Image #(\d+)\]/g
const NOT_STORED = 'not stored in this session'
// The longest side a picture is shrunk to before it is sampled into cells, eight points a cell across.
const SOURCE_PIXELS = 800
const MAX_COLUMNS = 160
const MAX_ROWS = 48
// What the screen keeps under the transcript (the band's row, the prompt and its lines), and above
// its first row (the logo); the fewest rows a card is worth floating in, from the band's chips and
// from a sent prompt's.
const BOTTOM_ROWS = 7
const HEADER_ROWS = 4
const MIN_FLOAT_ROWS = 10
const MIN_CARD_ROWS = 6
// What a card adds around the picture: the border, and the caption under it.
const CARD_COLUMNS = 2
const CARD_ROWS = 3
// Under a sent prompt the engine lists its images, one a row, each after `  ⎿  `; the prompt's own
// first line starts after `❯ `, on the row after the blank one above it.
const LISTED_AT = 5
const PROMPT_AT = 2
const WAIT_MS = 200
// Pasting an image puts its placeholder in the box with no edit event: the box is looked at this often.
const POLL_MS = 500
const WAIT_TRIES = 15
// The longest side of the picture a terminal is sent to draw itself, and the most bytes it may take.
const VIEW_PIXELS = 1024
const VIEW_BYTES = 2 * 1024 * 1024
// The longest side of the picture in a window of its own, in points, and the most seconds it stays.
const WINDOW_SIZE = 800
const WINDOW_LIFE = 120
// How long after a card is drawn the terminal is asked whether it draws its picture, and how often.
const CHECK_MS = 100
const CHECK_TRIES = 20

/** The ids of the `[Image #N]` placeholders in a text, each once, in order. */
export function idsIn (text: string) {
  if (!text.includes('[Image #')) return []
  const ids = new Set<number>()
  for (const match of text.matchAll(TOKEN)) ids.add(Number(match[1]))
  return [...ids]
}

const sameIds = (a: readonly number[], b: readonly number[] = []) => a.length === b.length && a.every((id, i) => id === b[i])

const sizeOf = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

// How the terminal draws the picture itself: Ghostty and kitty read the file; one Claude Code was
// told draws pictures (CLAUDE_CODE_FORCE_TERMINAL_IMAGES) is sent its bytes; any other gets it in
// colored cells. One found not to read the file is sent the bytes; one found to draw no picture,
// none. Whether the terminal was seen drawing one, and whether it is being asked now.
let graphics: 'none' | 'file' | 'bytes' = 'none'
let isDrawing = false
let isChecking = false
// Whether a card may open in a window of its own here: the option on, a person at the terminal,
// not over SSH.
let canWindow = false
let sessionId: string | undefined
let folder: string | undefined
let listing: Promise<Map<string, string>> | undefined
let making: { path: string; done: Promise<void> } | undefined
// Claude Code's temp folder for every session of this user.
let temp: string | undefined
type Platform = 'macos' | 'linux' | 'windows' | 'other'
// The system the session runs on: what converts, opens and shows a picture there.
let platform: Promise<Platform> | undefined
type Tool = 'sips' | 'magick' | 'convert' | 'powershell'
type Command = { argv: string[]; env?: Record<string, string> }
// The converters each system is tried with, in order: sips on macOS, ImageMagick, and on Windows
// PowerShell's System.Drawing (there `convert` is the system's disk tool, never ImageMagick's).
const TOOLS: Record<Platform, Tool[]> = { macos: ['sips', 'magick', 'convert'], linux: ['magick', 'convert'], windows: ['magick', 'powershell'], other: ['magick', 'convert'] }
// The converter that worked here.
let tool: Tool | undefined
let windowsMagick: Promise<string | undefined> | undefined
// Where a card opens in a window of its own, by the pointer: the system whose program shows it.
// Unset, the terminal draws the card. And the window open now, if any.
let windowing: Platform | undefined
let window: { id: number; isOpen: boolean } | undefined
// The pictures read, shrunk, by id; the cells drawn of them, by id and size.
const thumbs = new Map<number, Pixels>()
let loading = new Set<number>()
const failed = new Set<number>()
const withoutWindow = new Set<number>()
const cells = new Map<string, string>()
// The PNG bytes, base64, sent to a terminal that is not known to read files, by id.
const views = new Map<number, string>()
// Each transcript row drawn, by requestId: which it is, when first drawn, whether in the batch the
// session (or a reload) starts by drawing, and which of its rows show. Whether that batch is still
// coming in. How many times a row was added or moved, and how many when the card opened. And the
// screen's height, as the last drawing said.
type Noted = { component: Row['component']; seen: number; isBatch: boolean; onScreen: OnScreen | null | undefined }
const rows = new Map<string, Noted>()
let seenRows = 0
let cachedOrder: Map<string, number> | undefined
let cachedOrderSeen = -1
// The module loads as the session starts or reloads, and the engine draws every row right after.
let isBatching = true
let seenAtLastLook = 0
let moves = 0
let movesShown = 0
let screenRows = 40
let draftIds: number[] = []
let hasShown = false
let poll: { cancel: () => void } | undefined

/** The system the session runs on, asked once. */
function platformOf ($: Engine) {
  platform ??= (async (): Promise<Platform> => {
    if ((await $.env.get('OS')) === 'Windows_NT') return 'windows'
    const name = (await $.process.run(['uname', '-s']).catch(() => undefined))?.stdout.trim()
    return name === 'Darwin' ? 'macos' : name === 'Linux' ? 'linux' : 'other'
  })()
  return platform
}

// Whether the session runs under WSL: Linux, on a Windows desktop.
let wsl: Promise<boolean> | undefined

/**
 * Whether the session runs under WSL, asked once. There the session is Linux, but the desktop, the
 * pointer and the viewer are Windows': the picture is converted, shown and opened by Windows' own.
 */
function wslOf ($: Engine) {
  wsl ??= (async () => (await platformOf($)) === 'linux' && (await $.env.get('WSL_DISTRO_NAME')) !== undefined)()
  return wsl
}

/**
 * Use the system PowerShell on Windows. In WSL its variables cross over through
 * WSLENV, the paths among them (/p) turned into their Windows form.
 */
async function crossing ($: Engine, command: Command): Promise<Command> {
  if (command.argv[0] !== 'powershell') return command
  if (!(await wslOf($))) {
    const configured = await $.env.get('SystemRoot')
    const root = configured && /^[a-z]:[\\/]/i.test(configured) ? configured.replace(/[\\/]+$/, '') : 'C:\\Windows'
    const program = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
    return { ...command, argv: [program, ...command.argv.slice(1)] }
  }
  const names = Object.keys(command.env ?? {}).map(name => (/^IMAGE_PREVIEW_(FILE|OUT)$/.test(name) ? `${name}/p` : name))
  const inherited = await $.env.get('WSLENV')
  return { argv: ['powershell.exe', ...command.argv.slice(1)], env: { ...command.env, WSLENV: [inherited, ...names].filter(Boolean).join(':') } }
}

/** Forgets what was read in another session: after /clear the ids start again from 1. */
async function follow ($: Engine) {
  const id = await $.session.id()
  if (id === sessionId) return
  // The rows drawn so far are this session's, unless another came before it.
  if (sessionId !== undefined) {
    rows.clear()
    cachedOrder = undefined
    cachedOrderSeen = -1
    isBatching = true
    seenAtLastLook = 0
    seenRows = 0
    moves++
  }
  sessionId = id
  // The new conversation's list of the draft is empty, whatever the box still holds.
  draftIds = []
  loading = new Set()
  folder = undefined
  listing = undefined
  making = undefined
  thumbs.clear()
  failed.clear()
  withoutWindow.clear()
  cells.clear()
  views.clear()
  await Promise.all([update($, pictures, () => ({})), update($, draft, () => [])])
  await change($, () => null)
}

/**
 * Claude Code's temp folder: `<CLAUDE_CODE_TMPDIR or /tmp>/claude-<uid>`. Windows has no uid: there
 * it is `<CLAUDE_CODE_TMPDIR or the system's temp folder>\claude`.
 */
async function tempFolder ($: Engine) {
  if ((await platformOf($)) !== 'windows') {
    const base = ((await $.env.get('CLAUDE_CODE_TMPDIR')) || '/tmp').replace(/\/+$/, '')
    return `${base}/claude-${(await $.process.run(['id', '-u'])).stdout.trim()}`
  }
  // The system's temp folder as Node finds it: %TEMP%, %TMP%, or the one in Windows' own folder.
  const system = (await $.env.get('TEMP')) || (await $.env.get('TMP')) || `${(await $.env.get('SystemRoot')) || 'C:\\Windows'}\\temp`
  const base = ((await $.env.get('CLAUDE_CODE_TMPDIR')) || system).replace(/[\\/]+$/, '')
  return `${base}/claude`
}

/**
 * Claude Code's temp folder for this session, where a pasted image is stored as
 * `images/<N>.<ext>`: `<temp folder>/<project path, dashed>/<session id>`.
 */
async function sessionFolder ($: Engine) {
  if (folder) return folder
  const [id, root, project, cwd] = await Promise.all([$.session.id(), temp ?? tempFolder($), $.session.root(), $.session.cwd()])
  temp = root
  const names = new Set([project, cwd].map(path => path.replace(/[^a-zA-Z0-9]/g, '-')))
  for (const name of names) {
    if (await $.fs.exists(`${root}/${name}/${id}/images`)) return remember(name)
  }
  // A project path too long for a folder name gets a hash after it: look for the session instead.
  for (const entry of await $.fs.list(root).catch(() => [])) {
    if (entry.kind === 'dir' && !entry.isLink && (await $.fs.exists(`${root}/${entry.name}/${id}/images`))) {
      return remember(entry.name)
    }
  }
  return undefined

  function remember (name: string) {
    const path = `${root}/${name}/${id}`
    if (sessionId === id) folder = path
    return path
  }
}

async function isDirectory ($: Engine, path: string) {
  const stat = await $.fs.stat(path).catch(() => undefined)
  return stat?.kind === 'dir' && !stat.isLink
}

// isLink describes only the last component. Recheck the parents on a click too:
// the folder can have changed since the thumbnail was made.
async function hasImages ($: Engine, session: string) {
  const project = session.slice(0, session.lastIndexOf('/'))
  return temp !== undefined && await isDirectory($, temp) && await isDirectory($, project) &&
    await isDirectory($, session) && await isDirectory($, `${session}/images`)
}

async function imageFiles ($: Engine) {
  const files = new Map<string, string>()
  const found = await sessionFolder($)
  if (found && await hasImages($, found)) {
    // Clicks open the original in its associated application, even if conversion failed.
    for (const { name, kind, isLink } of await $.fs.list(`${found}/images`).catch(() => [])) {
      if (kind !== 'file' || isLink) continue
      const id = /^(\d+)\.(?:png|jpe?g|gif|webp)$/i.exec(name)?.[1]
      if (id && !files.has(id)) files.set(id, `${found}/images/${name}`)
    }
  }
  return files
}

// Pasted together, the images share one directory lookup. A retry must see newly written files.
async function fileOf ($: Engine, id: number) {
  const pending = listing ??= imageFiles($)
  try {
    return (await pending).get(String(id))
  } finally {
    if (listing === pending) listing = undefined
  }
}

// A bare executable name on Windows can resolve in the project. Look only in
// absolute directories from PATH, falling back to the built-in converter.
async function findMagick ($: Engine) {
  const path = await $.env.get('PATH') ?? await $.env.get('Path') ?? ''
  for (const part of path.split(';')) {
    const dir = part.trim().replace(/^"|"$/g, '').replace(/[\\/]+$/, '')
    if (!/^[a-z]:[\\/]/i.test(dir)) continue
    const program = `${dir}\\magick.exe`
    if (await $.fs.exists(program).catch(() => false)) return program
  }
  return undefined
}

/** Runs the first converter that works here, and remembers it. */
async function convert ($: Engine, file: string, out: string, format: 'bmp' | 'png', side?: string) {
  await checkOutput($, out)
  // Under WSL, Windows' PowerShell converts where ImageMagick is not installed.
  const system = await platformOf($)
  const tools = (await wslOf($)) ? [...TOOLS.linux, 'powershell' as const] : TOOLS[system]
  for (const name of tool ? [tool, ...tools.filter(name => name !== tool)] : tools) {
    const { argv, env } = await crossing($, shrink(name, file, out, format, side))
    if (system === 'windows' && name === 'magick') {
      const program = await (windowsMagick ??= findMagick($))
      if (!program) continue
      argv[0] = program
    }
    const result = await $.process.run(argv, env && { env }).catch(() => undefined)
    if (result?.exitCode === 0) {
      tool = name
      return true
    }
  }
  return false
}

/**
 * How `tool` writes `file` as `format` to `out`, its longest side `side` pixels (`n` stretched or
 * shrunk to it, `n>` only shrunk; none, as it is).
 */
function shrink (tool: Tool, file: string, out: string, format: 'bmp' | 'png', side?: string): Command {
  if (tool === 'sips') return { argv: ['sips', '-s', 'format', format, ...(side ? ['-Z', side.replace('>', '')] : []), file, '--out', out] }
  if (tool === 'powershell') {
    return { argv: powershell(WINDOWS_CONVERT), env: { IMAGE_PREVIEW_FILE: file, IMAGE_PREVIEW_OUT: out, IMAGE_PREVIEW_FORMAT: format, ...(side && { IMAGE_PREVIEW_SIZE: side.replace('>', '') }) } }
  }
  const size = side && `${side.replace('>', '')}x${side}`
  return { argv: [tool, file, ...(size ? ['-resize', size] : []), `${format === 'bmp' ? 'BMP3' : 'PNG'}:${out}`] }
}

/** Makes the mod's cache folder. */
async function createFolder ($: Engine, path: string) {
  const command: Command = (await platformOf($)) === 'windows'
    ? await crossing($, { argv: powershell('New-Item -ItemType Directory -Force -ErrorAction Stop -Path $env:IMAGE_PREVIEW_OUT | Out-Null'), env: { IMAGE_PREVIEW_OUT: path } })
    : { argv: ['mkdir', '-p', path] }
  const result = await $.process.run(command.argv, { env: command.env })
  if (result.exitCode !== 0) throw new Error('could not create the preview folder')
}

function makeFolder ($: Engine, path: string) {
  if (making?.path === path) return making.done
  const done = createFolder($, path).catch(error => {
    if (making?.done === done) making = undefined
    throw error
  })
  making = { path, done }
  return done
}

// Converters write outside the engine's filesystem API. Refuse a redirected cache or
// destination, including a dangling link. Only a genuinely missing output may be created.
async function checkOutput ($: Engine, out: string) {
  const cache = out.slice(0, out.lastIndexOf('/'))
  if (!folder || cache !== `${folder}/image-preview` || !await isDirectory($, cache)) throw new Error('invalid preview folder')
  const stat = await $.fs.stat(out, { resolve: true }).catch(error => {
    if (!/ failed: ENOENT$/.test(String(error))) throw error
  })
  if (stat && (stat.isLink || stat.kind !== 'file')) throw new Error('invalid preview file')
}

async function decode ($: Engine, file: string, out: string): Promise<Pixels> {
  const isConverted = await convert($, file, out, 'bmp', String(SOURCE_PIXELS))
  if (!isConverted) throw new Error('needs sips (macOS), ImageMagick or PowerShell (Windows) to read it')
  const { base64 } = await $.fs.read(out, { as: 'bytes' })
  return parseBmp(Uint8Array.fromBase64(base64))
}

/** A PNG of the picture for the terminal to draw itself: the file, or a copy converted beside the cache. */
async function pngOf ($: Engine, file: string, out: string) {
  if (file.endsWith('.png')) return file
  return (await convert($, file, out, 'png')) ? out : undefined
}

/** The picture shrunk to a PNG, base64, for a terminal sent the bytes: none past what one may take. */
async function viewOf ($: Engine, file: string, out: string) {
  const isConverted = await convert($, file, out, 'png', `${VIEW_PIXELS}>`)
  if (!isConverted || (await $.fs.stat(out)).size > VIEW_BYTES) return undefined
  return (await $.fs.read(out, { as: 'bytes' })).base64
}

/** Reads image `id` once: its file, then its pixels, shrunk; the drawings that wait on it redraw. */
async function load ($: Engine, id: number) {
  if (thumbs.has(id) || loading.has(id) || failed.has(id)) return
  const loadingIn = loading
  loading.add(id)
  let picture: Picture
  try {
    // The engine writes the file just after the paste puts the placeholder in the box.
    let file = await fileOf($, id)
    for (let tries = 0; !file && tries < WAIT_TRIES; tries++) {
      await $.clock.sleep(WAIT_MS)
      if (loading !== loadingIn) return
      file = await fileOf($, id)
    }
    if (loading !== loadingIn) return
    if (!file || !folder) throw new Error(NOT_STORED)

    withoutWindow.delete(id)
    const cache = `${folder}/image-preview`
    await makeFolder($, cache)
    const pixels = await decode($, file, `${cache}/${id}.bmp`)
    if (loading !== loadingIn) return
    let png: string | undefined
    if (graphics === 'file') png = await pngOf($, file, `${cache}/${id}.png`)
    if (graphics === 'bytes') {
      const view = await viewOf($, file, `${cache}/${id}.view.png`)
      if (view && loading === loadingIn) {
        views.set(id, view)
        png = `${cache}/${id}.view.png`
      }
    }
    const { size } = await $.fs.stat(file)
    if (loading === loadingIn) thumbs.set(id, pixels)
    const format = file.slice(file.lastIndexOf('.') + 1)
    picture = { file, format, bytes: size, width: pixels.width, height: pixels.height, ...(png && { png }) }
  } catch (error) {
    if (loading === loadingIn) failed.add(id)
    picture = { error: error instanceof Error ? error.message : String(error) }
  } finally {
    loadingIn.delete(id)
  }
  if (loading !== loadingIn) return
  // Read in the background: a module unloaded meanwhile has no state to write to.
  await update($, pictures, all => ({ ...all, [id]: picture })).catch(() => undefined)
}

async function fileFor ($: Engine, id: number) {
  const session = sessionId
  const picture = (await read($, pictures))[id]
  const cached = picture && !('error' in picture) ? picture.file : undefined
  if (cached && (!folder || !await hasImages($, folder))) return undefined
  const file = cached ?? await fileOf($, id)
  if (!file) return undefined
  const stat = await $.fs.stat(file).catch(() => undefined)
  if (stat?.kind !== 'file' || stat.isLink || session !== await $.session.id()) return undefined
  return file
}

/** Opens image `id` in the system's viewer: Preview on macOS, the desktop's own elsewhere. */
async function openImage ($: Engine, id: number) {
  const file = await fileFor($, id)
  if (!file) return
  const system = await platformOf($)
  // On Windows, and under WSL, the file is handed to its app by the shell: `explorer <file>` would
  // leave a new Explorer process behind (`/factory,…`, ~170 MB) on every click. Under WSL the path
  // crosses over in its Windows form.
  if (system === 'windows' || (await wslOf($))) {
    const { argv, env } = await crossing($, { argv: powershell(OPEN_FILE), env: { IMAGE_PREVIEW_FILE: system === 'windows' ? file.replaceAll('/', '\\') : file } })
    await $.process.run(argv, env && { env }).catch(() => undefined)
    return
  }
  const argv = system === 'macos' ? ['open', '-a', 'Preview', file] : ['xdg-open', file]
  await $.process.run(argv).catch(() => undefined)
}

/** The system whose program shows a card in a window of its own here, if any can. */
async function windowSystem ($: Engine): Promise<Platform | undefined> {
  // Under WSL the window is Windows', by the pointer: not WSLg's, which cannot tell where it is.
  if (await wslOf($)) return 'windows'
  const system = await platformOf($)
  if (system === 'macos' || system === 'windows') return system
  if (system !== 'linux' || !(await $.env.get('DISPLAY'))) return undefined
  // Isolated (-I), here and for the window: Python must not import from the folder the session is in.
  const tk = await $.process.run(['python3', '-I', '-c', 'import tkinter']).catch(() => undefined)
  return tk?.exitCode === 0 ? 'linux' : undefined
}

/** The program that shows image `id` in a window of its own here, and what it is told. */
async function windowCommand ($: Engine, id: number): Promise<Command | undefined> {
  const file = await fileFor($, id)
  if (!file) return undefined
  const env = { IMAGE_PREVIEW_FILE: file, IMAGE_PREVIEW_SIZE: String(WINDOW_SIZE), IMAGE_PREVIEW_LIFE: String(WINDOW_LIFE) }
  if (windowing === 'macos') return { argv: ['osascript', '-l', 'JavaScript', '-e', MACOS], env }
  if (windowing === 'windows') return crossing($, { argv: powershell(WINDOWS), env })
  // Tk reads a PNG: the picture shrunk to one, once.
  if (!folder) return undefined
  const cache = `${folder}/image-preview`
  const out = `${cache}/${id}.window.png`
  if (await $.fs.exists(out)) await checkOutput($, out)
  else {
    await makeFolder($, cache)
    if (!(await convert($, file, out, 'png', `${WINDOW_SIZE}>`))) return undefined
  }
  return { argv: ['python3', '-I', '-c', LINUX], env: { ...env, IMAGE_PREVIEW_FILE: out } }
}

/**
 * Shows image `id` in a window of its own till `closeWindow`. The program says `.` ten times a
 * second, so the loop wakes to see it was closed, and leaving the loop ends the program. One that
 * ends without having shown a window says the system shows none: the card goes back to the terminal.
 */
async function openWindow ($: Engine, id: number) {
  if (window?.id === id && window.isOpen) return
  closeWindow()
  const opening = { id, isOpen: true }
  window = opening
  const command = await windowCommand($, id).catch(() => undefined)
  if (!opening.isOpen) return
  if (!command) {
    // Missing or still being written. The next image can still use the window.
    withoutWindow.add(id)
    await change($, now => now?.edge === 'window' && now.id === id ? placeFor(id, now.target) : now)
    return
  }
  let isShown = false
  let said = ''
  try {
    for await (const { text } of $.process.spawn(command)) {
      if (said.length < 2000) said += text.slice(0, 2000 - said.length)
      if (!isShown && /^shown\r?$/m.test(said)) isShown = true
      if (!opening.isOpen) break
    }
  } catch (error) {
    said += error instanceof Error ? error.message : String(error)
  }
  if (window === opening) window = undefined
  if (isShown || !opening.isOpen) return
  $.ui.log(`image-preview: no window (${said.replace(/\.\n/g, '').trim().slice(0, 300) || 'the program could not start'}); the terminal draws the cards`, { to: 'debug' })
  windowing = undefined
  await change($, now => (now?.edge === 'window' ? placeFor(now.id, now.target) : now))
}

function closeWindow () {
  if (window) window.isOpen = false
  window = undefined
}

/** What the terminal is sent to draw image `id` itself: the PNG's name or its bytes; none for cells. */
function sourceOf (picture: Exclude<Picture, { error: string }>, id: number): ImageSource | undefined {
  if (!picture.png) return undefined
  if (graphics === 'file') return { file: picture.png, format: 'png' }
  const view = views.get(id)
  return graphics === 'bytes' && view ? { png: view } : undefined
}

/**
 * The picture of image `id` in a bordered card, as large as the bounds allow, its caption under it.
 * It floats over the transcript, which shows through any cell it leaves unwritten: every line is
 * written to the card's width, spaces and all.
 */
function card ({ Box, Image, Raster, Text }: Ui, all: Record<string, Picture>, id: number, bounds: Bounds) {
  const label = `[Image #${id}]`
  const picture = all[id]
  const line = (text: string, width: number) => <Text dimColor wrap="truncate-end">{text.padEnd(width)}</Text>
  if (!picture || (!('error' in picture) && !thumbs.has(id))) return line(`${label} loading…`, bounds.columns)
  if ('error' in picture) return line(`${label} no preview: ${picture.error}`, bounds.columns)

  const { columns, rows } = fit(picture.width, picture.height, bounds.columns - CARD_COLUMNS, bounds.rows - CARD_ROWS)
  const source = sourceOf(picture, id)
  const key = `${id}:${columns}x${rows}`
  let painted = cells.get(key)
  if (!source && painted === undefined) {
    painted = toCells(thumbs.get(id)!, columns, rows)
    // A resize produces a new raster. Keep recent sizes without retaining every drag step.
    if (cells.size >= 32) cells.delete(cells.keys().next().value!)
    cells.set(key, painted)
  }
  const caption = `${label} ${picture.format.toUpperCase()} · ${sizeOf(picture.bytes)}`
  // A picture narrower than its caption is centered, the rows beside it written blank.
  const width = Math.max(columns, Math.min(caption.length, bounds.columns - CARD_COLUMNS))
  const side = (n: number) => n > 0 && <Text>{Array.from({ length: rows }, () => ' '.repeat(n)).join('\n')}</Text>
  const left = Math.floor((width - columns) / 2)
  return (
    <Box key={`card-${id}`} flexDirection="column" borderStyle="round" borderDimColor flexShrink={0} width={width + CARD_COLUMNS}>
      <Box flexDirection="row">
        {side(left)}
        {source
          ? <Image key={`image-${id}`} source={source} columns={columns} rows={rows} alt={label} />
          : <Raster key={`image-${id}`} columns={columns} rows={rows} cells={painted!} />}
        {side(width - columns - left)}
      </Box>
      {line(caption, width)}
    </Box>
  )
}

const sameShown = (a: Shown | null, b: Shown | null) =>
  a === b || (a !== null && b !== null && a.id === b.id && a.target === b.target && a.host === b.host && a.rows === b.rows && a.edge === b.edge)

let changing = Promise.resolve()

/**
 * Opens, moves or closes (null) the card, one change at a time, each `next` handed the card the one
 * before left: the pointer leaving one chip and coming onto the next are two changes, in either
 * order. The row the card leaves and the one it joins draw again.
 */
function change ($: Engine, next: (now: Shown | null) => Shown | null) {
  const run = changing.then(async () => {
    const last = await read($, shown)
    const to = next(last)
    movesShown = moves
    hasShown = to !== null
    if (sameShown(last, to)) return
    await update($, shown, () => to)
    if (last?.host && last.host !== to?.host) await update($, memberOf(hosting, { requestId: last.host }), () => false)
    if (to?.host && to.host !== last?.host) await update($, memberOf(hosting, { requestId: to.host }), () => true)
    if (to?.edge === 'window') void openWindow($, to.id)
    else closeWindow()
  })
  changing = run.catch(() => undefined)
  return run
}

/** Closes the card a chip of the band opened, if one did. */
const closeChipCard = (now: Shown | null) => (now && !isFromPrompt(now) ? null : now)

const isFromPrompt = (now: Shown) => /\/(sent|token):/.test(now.target)

/** Where the card a target opened goes: a target is `<site>/<chip key>`, the site a sent prompt's for its chips. */
const placeFor = (id: number, target: string) => placeOf(id, target, /\/chip:/.test(target) ? undefined : target.slice(0, target.indexOf('/')))

/**
 * Asks whether the terminal draws the picture of the card just drawn under `requestId`: sent to
 * it again, the surface takes it, or says the Image draws its `alt` there. A terminal that cannot
 * read the file (one in a sandbox, with a /tmp of its own, as Ghostty in a Flatpak) or that draws
 * no picture at all steps down, till it draws one. Asked once a session, one card at a time.
 */
async function check ($: Engine, requestId: string, id: number) {
  if (isDrawing || isChecking || graphics === 'none') return
  isChecking = true
  try {
    for (let tries = 0; tries < CHECK_TRIES; tries++) {
      // The card is there once its drawing is.
      await $.clock.sleep(CHECK_MS)
      const [now, all] = await Promise.all([read($, shown), read($, pictures)])
      const picture = all[id]
      const source = now?.id === id && now.edge !== 'window' && picture && !('error' in picture) ? sourceOf(picture, id) : undefined
      if (!source) return
      const { deny } = await $.ui.blit({ requestId, key: `image-${id}`, source })
      if (deny === undefined) {
        isDrawing = true
        return
      }
      // Not drawn yet, or the terminal not yet asked whether it reads files: asked again.
      if (!/\balt\b/.test(deny)) continue
      $.ui.log(`image-preview: the terminal does not draw the ${'file' in source ? 'file' : 'bytes'} (${deny.slice(0, 300)})`, { to: 'debug' })
      await stepDown($)
      tries = 0
    }
  } finally {
    isChecking = false
  }
}

/**
 * One step down from what the terminal does not draw: from the PNG's name to its bytes, which a
 * terminal that cannot read the file still draws; from the bytes to a window of its own, or cells.
 */
async function stepDown ($: Engine) {
  if (graphics === 'file') {
    graphics = 'bytes'
    const loadingIn = loading
    const session = folder
    if (!session || !await hasImages($, session) || loadingIn !== loading) return
    const cache = `${session}/image-preview`
    const sent: Record<string, Picture> = {}
    for (const [key, picture] of Object.entries(await read($, pictures))) {
      if ('error' in picture) continue
      const source = await $.fs.stat(picture.file).catch(() => undefined)
      if (loadingIn !== loading) return
      if (source?.kind !== 'file' || source.isLink) continue
      const out = `${cache}/${key}.view.png`
      const view = await viewOf($, picture.file, out).catch(() => undefined)
      if (loading !== loadingIn) return
      if (view) views.set(Number(key), view)
      sent[key] = view ? { ...picture, png: out } : picture
    }
    await update($, pictures, all => ({ ...all, ...sent }))
    return
  }
  graphics = 'none'
  windowing = canWindow ? await windowSystem($) : undefined
  $.ui.invalidate('ui.render')
  await change($, now => (now && now.edge !== 'window' ? placeFor(now.id, now.target) : now))
}

/** Notes a transcript row, and which of its rows show: before anything is awaited, so in the transcript's order. */
function note (e: Row) {
  if (e.viewport && e.viewport.rows !== screenRows) {
    screenRows = e.viewport.rows
    moves++
  }
  const onScreen = e.props.onScreen
  const row = rows.get(e.requestId)
  if (!row) {
    rows.set(e.requestId, { component: e.component, seen: seenRows++, isBatch: isBatching, onScreen })
    moves++
  } else if (row.onScreen?.first !== onScreen?.first || row.onScreen?.last !== onScreen?.last || row.onScreen?.of !== onScreen?.of) {
    row.onScreen = onScreen
    moves++
  }
}

/**
 * The rows in the transcript's order, as best known. A row drawn as it came is in place. The batch
 * a start or a reload draws comes in two runs, the sent prompts apart from the rest (each run in
 * order): each prompt is put back at the start of a turn, the row after a turn's duration line,
 * the newest prompt at the newest turn.
 */
function transcriptOrder () {
  if (cachedOrder && cachedOrderSeen === seenRows) return cachedOrder
  const bySeen = (a: [string, Noted], b: [string, Noted]) => a[1].seen - b[1].seen
  const batch = [...rows].filter(([, row]) => row.isBatch).sort(bySeen)
  const notices = batch.filter(([, row]) => row.component === 'InfoNotice')
  const prompts = batch.filter(([, row]) => row.component === 'UserMessage')
  const others = batch.filter(([, row]) => row.component !== 'InfoNotice' && row.component !== 'UserMessage')
  const starts = [0, ...others.flatMap(([, row], i) => (row.component === 'TurnDuration' && i + 1 < others.length ? [i + 1] : []))]
  const before = new Map<number, string[]>()
  prompts.forEach(([id], i) => {
    const at = starts[Math.max(0, starts.length - (prompts.length - i))]!
    before.set(at, [...(before.get(at) ?? []), id])
  })
  const ordered = [...notices.map(([id]) => id), ...others.flatMap(([id], i) => [...(before.get(i) ?? []), id])]
  if (others.length === 0) ordered.push(...prompts.map(([id]) => id))
  const order = new Map(ordered.map((id, i) => [id, i]))
  for (const [id, row] of rows) if (!row.isBatch) order.set(id, ordered.length + row.seen)
  cachedOrder = order
  cachedOrderSeen = seenRows
  return order
}

/**
 * Where the card of image `id` floats, from what the transcript's rows said of themselves; it never
 * covers the chip that opened it, and covers only rows drawn before the one it stands on (a row drawn
 * after paints over it).
 *
 * From the band's chip: over the rows above the end of the lowest row on screen; in the band
 * itself where too few rows show. From the list under a sent prompt (`prompt`, its requestId): over
 * the rows above the prompt, or over those under its list, whichever holds more; none where neither
 * holds a card. The rows counted are the rows the mod knows of, so a count is never too high.
 */
function placeOf (id: number, target: string, prompt?: string): Shown | null {
  if (windowing && !withoutWindow.has(id)) return { id, target, host: null, rows: 0, edge: 'window' }
  const order = transcriptOrder()
  const showing = [...rows]
    .filter(([, row]) => !!row.onScreen)
    .map(([id, row]) => [id, { order: order.get(id)!, onScreen: row.onScreen! }] as const)
  // A row first drawn late (as one scrolled into view) still has its place where it is cut: the row
  // cut at the top is the first on screen, the one cut at the foot the last.
  const placeOn = ({ order, onScreen }: { order: number; onScreen: OnScreen }) =>
    onScreen.first > 0 ? -Infinity : onScreen.last < onScreen.of - 1 ? Infinity : order
  showing.sort((a, b) => placeOn(a[1]) - placeOn(b[1]) || a[1].order - b[1].order)
  const room = screenRows - BOTTOM_ROWS
  const lowest = showing.at(-1)
  const top = showing[0]?.[1]
  // A row off the screen, or the first on it cut, is a transcript that fills the screen.
  const isFull = top !== undefined && (top.onScreen.first > 0 || [...rows.values()].some(row => row.onScreen === null))
  const count = (list: typeof showing) => list.reduce((sum, [, row]) => sum + row.onScreen.last - row.onScreen.first + 1, 0)

  if (prompt === undefined) {
    // One row kept free: the count of the rows above is a guess.
    const above = !lowest ? 0 : (isFull ? room : Math.min(room, HEADER_ROWS + count(showing))) - 1
    return above >= MIN_FLOAT_ROWS
      ? { id, target, host: lowest![0], rows: above, edge: 'last' }
      : { id, target, host: null, rows: 0, edge: 'last' }
  }
  const at = showing.findIndex(([requestId]) => requestId === prompt)
  if (at === -1) return null
  const message = showing[at]![1].onScreen
  // Above: the rows before it that show, the logo's in a short transcript, and its own blank first row.
  const above = message.first > 0 ? 0 : Math.min(room, count(showing.slice(0, at)) + (isFull ? 0 : HEADER_ROWS) + 1)
  // Under: the rows after it, between its list and the foot of the lowest.
  const under = Math.min(room, count(showing.slice(at + 1)))
  if (Math.max(above, under) < MIN_CARD_ROWS) return null
  return above >= under
    ? { id, target, host: prompt, rows: above, edge: 'first' }
    : { id, target, host: lowest![0], rows: under, edge: 'last' }
}

/**
 * Keeps the open card in step with the transcript. A sent prompt's list moves with it, and a chip
 * that moves from under a resting pointer says nothing: its card closes when anything moves (a move
 * of the pointer opens it again). The band's chips stay put: their card follows the lowest row.
 */
async function settle ($: Engine) {
  if (seenRows === seenAtLastLook) isBatching = false
  seenAtLastLook = seenRows
  if (!hasShown || moves === movesShown) return
  await change($, now => !now ? null : !isFromPrompt(now) ? placeFor(now.id, now.target) : moves === movesShown ? now : null)
}

/** A transcript row, drawn with the open card where it holds it: out of the flow, so it moves nothing. */
async function float ($: Engine, e: Row, drawn: RenderElement, overlays: RenderElement[] = []) {
  const now = (await read($, memberOf(hosting, e))) ? await read($, shown) : null
  const onScreen = e.props.onScreen
  const isHost = now !== null && now.host === e.requestId && !!onScreen
  if (!isHost && overlays.length === 0) return drawn
  const ui = $.ui.resolve(e)
  const { Box } = ui
  let floating: RenderElement | undefined
  if (isHost) {
    const bounds = { columns: Math.max(8, Math.min(MAX_COLUMNS, (e.viewport?.columns ?? 80) - 4)), rows: Math.min(MAX_ROWS, now.rows) }
    // On the last row of this one that shows (the rest are past the screen's edge), or ending on
    // its first, the blank row above a message.
    const bottom = now.edge === 'last' ? onScreen.of - 1 - onScreen.last : onScreen.of - 1
    floating = (
      <Box key={`float-${now.id}`} position="absolute" bottom={bottom} left={0}>
        {card(ui, await read($, pictures), now.id, bounds)}
      </Box>
    )
    void check($, e.requestId, now.id).catch(() => undefined)
  }
  return (
    <Box flexDirection="column">
      {drawn}
      {overlays}
      {floating}
    </Box>
  )
}

/** Keeps the band's list of the draft's images in step with the prompt box. */
async function track ($: Engine, text: string) {
  await follow($)
  const ids = idsIn(text)
  if (!sameIds(ids, draftIds)) {
    draftIds = ids
    await update($, draft, () => ids)
    if (hasShown) await change($, closeChipCard)
  }
  for (const id of ids) void load($, id)
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    poll?.cancel()
    poll = undefined
    const result = await next(e)
    const [program, term, kittyWindow, forceImages, sshConnection, sshTty, herdr, herdrApp] = await Promise.all([
      $.env.get('TERM_PROGRAM'),
      $.env.get('TERM'),
      $.env.get('KITTY_WINDOW_ID'),
      $.env.get('CLAUDE_CODE_FORCE_TERMINAL_IMAGES'),
      $.env.get('SSH_CONNECTION'),
      $.env.get('SSH_TTY'),
      $.env.get('HERDR_ENV'),
      $.env.get('HC_TERMINAL_ID')
    ])
    // Herdr, in a terminal or as an app, says it is Ghostty but draws no picture: only its label.
    const isHerdr = herdr !== undefined || herdrApp !== undefined
    const isNative = !isHerdr && (program === 'ghostty' || term === 'xterm-ghostty' || term === 'xterm-kitty' || kittyWindow !== undefined)
    const isForced = /^(1|true|yes|on)$/i.test(forceImages ?? '')
    graphics = isNative ? 'file' : isForced ? 'bytes' : 'none'
    isDrawing = false
    // Where the terminal cannot draw the picture itself, a card opens in a window of its own, by
    // the pointer, on the desktop the session runs on: not over SSH, where that is another machine's.
    const isRemote = sshConnection !== undefined || sshTty !== undefined
    canWindow = options.window !== false && e.isInteractive && !isRemote
    windowing = canWindow && graphics === 'none' ? await windowSystem($) : undefined
    // A reload starts with an empty cache: read again what is in the box.
    await follow($)
    const [initialDraft, initialShown, box] = await Promise.all([read($, draft), read($, shown), $.prompt.read()])
    draftIds = initialDraft
    hasShown = initialShown !== null
    await track($, box.text)
    if (e.isInteractive) {
      // A look that fails (the module unloading under it) waits for the next.
      poll = $.clock.every(POLL_MS, () => {
        void $.prompt.read().then(box => track($, box.text)).then(() => settle($)).catch(() => undefined)
      })
    }
    return result
  })

  // A /clear or a /resume goes on in this process with no session.start after it: the box is still
  // looked at, and the next look finds the new session (see follow).
  on('session.end', ($, e, next) => {
    if (e.reason !== 'clear' && e.reason !== 'resume') {
      poll?.cancel()
      poll = undefined
    }
    closeWindow()
    return next(e)
  })

  // Typing closes the card a chip opened: the box may grow and move the chip from under the pointer.
  on('prompt.edit', async ($, e, next) => {
    const box = await next(e)
    if (hasShown) await change($, closeChipCard)
    await track($, box.text)
    return box
  })

  on('prompt.submit', async ($, e, next) => {
    const result = await next(e)
    if (e.origin.kind !== 'composer') return result
    draftIds = []
    await update($, draft, () => [])
    await change($, () => null)
    for (const id of idsIn(e.text)) void load($, id)
    return result
  }).catch(($, e, next) => next(e))

  // A chip says when the pointer comes onto it (or moves on it) and when it leaves: its card opens
  // and closes. Clicked, it opens the image in the system's viewer.
  on('ui.message', async ($, e, next) => {
    const result = await next(e)
    const chip = /^(chip|sent|token):(\d+)$/.exec(e.element)
    if (!chip) return result
    const target = `${e.requestId}/${e.element}`
    const data = e.data as { isOver?: unknown; isClicked?: unknown } | null
    // Clicked, the image opens in its viewer, over which a card left open would stand.
    if (data?.isClicked === true) {
      void openImage($, Number(chip[2])).catch(() => undefined)
      await change($, () => null)
      return result
    }
    const isOver = data?.isOver === true
    await change($, now => (!isOver ? (now?.target === target ? null : now) : now?.target === target ? now : placeFor(Number(chip[2]), target)))
    return result
  })

  // Every transcript row is noted in one hook, so rows drawn again together (as after a reload) are
  // noted in the transcript's order. A sent prompt: under it the engine lists its images, `⎿ [Image #N]`
  // a row; each gets a chip of its own over it, unpainted, so the engine's row shows as it was and
  // the pointer on it opens the card.
  on('ui.render', { component: ['UserMessage', 'AssistantMessage', 'ToolUse', 'ToolResult', 'ToolGroup', 'CommandOutput', 'TurnDuration', 'InfoNotice'] }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.viewport?.isFullscreen === false) return next(e)
    note(e)
    if (e.component !== 'UserMessage') return float($, e, await next(e))
    const ids = e.props.origin.kind === 'composer' ? idsIn(e.props.text) : []
    if (ids.length === 0) return float($, e, await next(e))
    const all = await read($, pictures)
    for (const id of ids) if (!all[id]) void load($, id)
    const drawn = await next(e)
    // The engine lists the images it was sent, in the order pasted: each one stored, read or not.
    const listed = ids.filter(id => { const picture = all[id]; return picture && !('error' in picture && picture.error === NOT_STORED) })
    listed.sort((a, b) => a - b)
    const { Box, Client } = $.ui.resolve(e)
    const overlays: RenderElement[] = []
    listed.forEach((id, i) => {
      if ('error' in all[id]!) return
      overlays.push(
        <Box key={`listed-${id}`} position="absolute" bottom={-1 - i} left={LISTED_AT}>
          <Client key={`sent:${id}`} module="./chip.tsx" width={`[Image #${id}]`.length} height={1} />
        </Box>
      )
    })
    // The rows the engine lists the images in take the pointer but not a click, which stays the
    // engine's: a click opens an image from its `[Image #N]` in the prompt's first line, where the
    // place of each can be told (before the line wraps, after text one cell a character).
    const line = e.props.text.split('\n', 1)[0]!
    const width = (e.viewport?.columns ?? 80) - 1
    const placed = new Set<number>()
    for (const match of line.matchAll(TOKEN)) {
      const id = Number(match[1])
      const at = PROMPT_AT + match.index
      const picture = all[id]
      if (placed.has(id) || !picture || 'error' in picture || !/^[\u0020-\u02ff]*$/.test(line.slice(0, match.index)) || at + match[0].length > width) continue
      placed.add(id)
      overlays.push(
        <Box key={`token-${id}`} position="absolute" top={1} left={at}>
          <Client key={`token:${id}`} module="./chip.tsx" width={match[0].length} height={1} />
        </Box>
      )
    }
    return float($, e, drawn, overlays)
  })

  // Above the prompt: the draft's images, each a chip that opens its card while the pointer is on
  // it. The card floats over the transcript; where too few of its rows show, the band holds it.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Off fullscreen the terminal reports no pointer: nothing could be hovered.
    if (e.surface !== 'terminal' || e.props.hasSurvey || e.viewport?.isFullscreen === false) return next(e)
    const [ids, now] = await Promise.all([read($, draft), read($, shown)])
    const inBand = now && now.host === null && now.edge !== 'window' ? now.id : undefined
    if (ids.length === 0 && inBand === undefined) return next(e)
    if (e.viewport) screenRows = e.viewport.rows

    const ui = $.ui.resolve(e)
    const { Box, Client, Text } = ui
    const below: RenderElement = await next(e)
    const bounds = {
      columns: Math.max(8, Math.min(MAX_COLUMNS, e.props.bodyColumns)),
      // Without the row the band keeps for its `n more`, under which the chips would be hidden.
      rows: Math.max(4, Math.min(MAX_ROWS, e.props.maxRows - 1, e.props.scroll.bodyRows - 1))
    }
    if (inBand !== undefined) void check($, e.requestId, inBand).catch(() => undefined)
    return (
      <Box flexDirection="column">
        {below}
        {inBand !== undefined && card(ui, await read($, pictures), inBand, bounds)}
        {ids.length > 0 && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {ids.map(id => <Client key={`chip:${id}`} module="./chip.tsx" props={{ label: `[Image #${id}]` }} />)}
            <Text dimColor wrap="truncate-end">hover to preview · click to open</Text>
          </Box>
        )}
      </Box>
    )
  })

  // A band taller than its room shows its first rows and hides the rest under `n more`. The chips
  // are there to be hovered, so their row goes first, whatever other mods draw.
  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) => {
    const { rows } = e.props
    const at = rows.findIndex(row => row.plugin === 'image-preview' || row.plugin.startsWith('image-preview@'))
    if (at < 1) return next(e)
    return next({ ...e, props: { ...e.props, rows: [rows[at]!, ...rows.filter((_, i) => i !== at)] } })
  })
}

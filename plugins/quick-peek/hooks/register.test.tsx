// Mod tests, run against the engine itself: `claude plugin test .`
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { excerptOf, indexText, languageOf, tokenize } from './code'
import { blocks, inline, items, wrap } from './markdown'
import { lineOf, nameOf, pathOfSpan, pathsIn, resolve } from './paths'
import { SHELL_HELPER_FILE, explorer } from './window'

const VIDEO = '/Users/ana/videos/borrador.mp4'
const FOLDER = '/Users/ana/videos'
const README = '/project/app/README.md'
const SOURCE = '/project/app/src/app.ts'
const HIDDEN = '/project/app/.github/workflows/ci.yml'
const CODE = ['import { run } from \'./run\'', '', '// Starts it', 'export async function start (port: number) {', '  const server = await run(port)', '  return server', '}', ''].join('\n')
const SCREEN = { columns: 60, rows: 40, isFullscreen: true }

/**
 * Everything beneath the mod: the session, the files that are there, the programs it runs, the
 * window's program, and what the engine draws.
 */
function world (on: On, { system = 'Darwin', env = {}, cwd = '/project/app' }: { system?: string; env?: Record<string, string>; cwd?: string } = {}) {
  const clock = mock.clock(on, { now: 0 })
  mock.env(on, { HOME: '/Users/ana', ...env })
  const there: Record<string, 'file' | 'dir'> = { [VIDEO]: 'file', [FOLDER]: 'dir', [README]: 'file', [SOURCE]: 'file', [HIDDEN]: 'file' }
  const runs: string[][] = []
  // The variables each run was given, in the order of `runs`.
  const runEnvs: Record<string, string>[] = []
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: cwd }))
  on('session.root', () => ({ value: '/project/app' }))
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    runEnvs.push({ ...e.init?.env })
    const stdout = e.argv[0] === 'uname' ? `${system}\n` : e.argv[0] === 'wslpath' ? 'C:\\Users\\ana\\videos\\borrador.mp4\n' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.stat', ($, e) => {
    const kind = there[e.path]
    if (!kind) return { deny: `ENOENT: ${e.path}` }
    return { value: { kind, size: e.path === SOURCE ? CODE.length : 12 * 1024 * 1024, mtimeMs: 0, isLink: false } }
  })
  const reads: string[] = []
  on('fs.read', ($, e) => {
    reads.push(e.path)
    return e.path === SOURCE ? { value: CODE } : { deny: `ENOENT: ${e.path}` }
  })
  // Pointer actions wait for background work. Signal when the stream opens so the
  // test can leave the link without waiting for its own preview to end first.
  let ready!: () => void
  const shown = new Promise<void>(resolve => { ready = resolve })
  const windows: { env: Record<string, string>; isEnded: boolean }[] = []
  on('process.spawn', async function * ($, e) {
    const opened = { env: { ...e.env }, isEnded: false }
    windows.push(opened)
    try {
      yield { stream: 'stdout' as const, text: 'shown\n' }
      ready()
      for (;;) {
        await clock.sleep(100)
        yield { stream: 'stdout' as const, text: '.\n' }
      }
    } finally {
      opened.isEnded = true
    }
  })
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine" />
  })
  return { clock, runs, runEnvs, windows, reads, shown }
}

const startSession = ($: Engine) => $.session.start({ cwd: '/project/app', surface: 'terminal', isInteractive: true })
const reply = ($: Engine, text: string, viewport: { columns: number; rows: number; isFullscreen: boolean } = SCREEN) =>
  $.ui.mount({ plugin: 'quick-peek', surface: 'terminal', component: 'AssistantMessage', requestId: 'a-1', props: { text, isFirstOfReply: true }, viewport })

// The terminal shows a card over the path, not a window by the pointer.
const cards = { options: { window: false } }

test('finds absolute, home, relative and bare paths, and cuts what a sentence adds', () => {
  const found = (text: string) => pathsIn(text).map(({ start, end, target }) => [text.slice(start, end), target])
  expect(found('Lo dejé en /Users/ana/x.mp4. Y en ~/notas.md, ¿vale?')).toEqual([['/Users/ana/x.mp4', '/Users/ana/x.mp4'], ['~/notas.md', '~/notas.md']])
  expect(found('Mira src/app.ts:42 y README.md (la raíz).')).toEqual([['src/app.ts:42', 'src/app.ts'], ['README.md', 'README.md']])
  expect(found('see https://example.com/a/b.html and/or 1/2')).toEqual([['and/or', 'and/or'], ['1/2', '1/2']])
  expect(found('a word, then this')).toEqual([])
  // A hidden folder or file starts with a dot; an ellipsis, a number or `..x` names none.
  expect(found('Ver .github/ci.yml, .env.local y ./.agents/a.md.')).toEqual([['.github/ci.yml', '.github/ci.yml'], ['.env.local', '.env.local'], ['./.agents/a.md', './.agents/a.md']])
  expect(found('Y entonces... .5 o ..x/y')).toEqual([])
  expect(pathOfSpan('.github/workflows/ci.yml:3')).toBe('.github/workflows/ci.yml')
  expect(pathOfSpan('~/My Videos/a b.mp4')).toBe('~/My Videos/a b.mp4')
  expect(pathOfSpan('npm run build')).toBeUndefined()
  expect(resolve('../b/./c.txt', '/project/app', '/Users/ana')).toBe('/project/b/c.txt')
  expect(resolve('~/x', '/project/app', '/Users/ana')).toBe('/Users/ana/x')
})

test('from a Windows folder a path lands on a Windows path; the form Git Bash writes names its drive', () => {
  const app = 'C:\\Users\\ana\\app'
  const home = 'C:\\Users\\ana'
  expect(resolve('README.md', app, home)).toBe('C:\\Users\\ana\\app\\README.md')
  expect(resolve('src/app.ts', 'C:/Users/ana/app', home)).toBe('C:\\Users\\ana\\app\\src\\app.ts')
  expect(resolve('../b/./c.txt', app, home)).toBe('C:\\Users\\ana\\b\\c.txt')
  expect(resolve('~/My Videos/a b.mp4', app, home)).toBe('C:\\Users\\ana\\My Videos\\a b.mp4')
  expect(resolve('~/x', app, undefined)).toBeUndefined()
  expect(resolve('~/x', app, '/c/Users/ana')).toBe('C:\\Users\\ana\\x')
  expect(resolve('/c/Users/ana/x.mp4', 'D:\\app', home)).toBe('C:\\Users\\ana\\x.mp4')
  expect(resolve('/Users/ana/x.mp4', 'D:\\app', home)).toBe('D:\\Users\\ana\\x.mp4')
  expect(resolve('../../../..', app, home)).toBe('C:\\')
  expect(resolve('D:\\videos\\a.mp4', app, home)).toBe('D:\\videos\\a.mp4')
  expect(resolve('C:/Users/ana/../eva/x.mp4', 'D:\\app', home)).toBe('C:\\Users\\eva\\x.mp4')
  expect(pathsIn('Mira C:/Users/ana/x.ts:12, y https://a.com/b.').map(({ target }) => target)).toEqual(['C:/Users/ana/x.ts'])
  expect(pathOfSpan('C:/Users/ana/My Videos/a b.mp4')).toBe('C:/Users/ana/My Videos/a b.mp4')
  // Elsewhere a path from the root stays one.
  expect(resolve('/c/Users/ana', '/project/app', '/Users/ana')).toBe('/c/Users/ana')
})

test('a Windows path is called by its last part, and its language known by it', () => {
  expect(['C:\\Users\\ana\\app\\README.md', 'C:/Users/ana/app/src/app.ts', 'D:\\', '/Users/ana/a\\b.txt'].map(nameOf)).toEqual(['README.md', 'app.ts', '', 'a\\b.txt'])
  expect(['C:\\Users\\ana\\app\\Dockerfile', 'C:\\Users\\ana.b\\app\\.env.local'].map(path => languageOf(path)?.name)).toEqual(['Dockerfile', 'Environment'])
})

test('on Windows, the running shell is asked through PowerShell, never a new Explorer: a file selected, a folder opened', () => {
  const file = 'C:\\Users\\ana\\My Videos\\a, b.mp4'
  const { argv, env } = explorer(file, false)
  expect(argv.slice(0, -1)).toEqual(['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'])
  // The script, as `-EncodedCommand` takes it: UTF-16LE, base64.
  const bytes = Uint8Array.fromBase64(argv.at(-1)!)
  const script = String.fromCharCode(...bytes.filter((_, i) => i % 2 === 0))
  expect(script).toContain('SHOpenFolderAndSelectItems')
  expect(script).toContain('Shell.Application')
  // `explorer.exe <path>` leaves an Explorer process behind on every click: it is started only
  // where the shell cannot be asked, PowerShell held to its constrained language among them.
  expect(script.match(/Start-Process[^\n]*/g)).toEqual(['Start-Process explorer.exe -WindowStyle Normal -ArgumentList $arguments'])
  expect(script).toContain("if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { Start-Explorer }")
  // The window is found by its folder as the shell writes it, shown without waiting on a thread
  // that may hang, and the program ends by a deadline.
  expect(script).toContain('$shell.NameSpace($folder).Self.Path')
  expect(script).toContain('ShowWindowAsync(window')
  expect(script).not.toMatch(/\bShowWindow\(/)
  expect(script).toContain('[QuickPeekShell]::Deadline(')
  // The helper's file is named by what it holds, and every path is taken as written.
  expect(SHELL_HELPER_FILE).toMatch(/^quick-peek-shell-[0-9a-f]{8}\.dll$/)
  expect(script).toContain(`Join-Path $env:TEMP '${SHELL_HELPER_FILE}'`)
  expect(script).not.toMatch(/(Test-Path|Add-Type|Invoke-Item|Remove-Item) (-Path )?\$/)
  // Opening is asked as '1' alone: another value left in the environment selects.
  expect(script).toContain("$isOpening = $env:QUICK_PEEK_OPEN -eq '1'")
  expect(env).toEqual({ QUICK_PEEK_PATH: file, QUICK_PEEK_OPEN: '0' })
  expect(explorer('C:\\Users\\ana\\My Videos', true).env).toEqual({ QUICK_PEEK_PATH: 'C:\\Users\\ana\\My Videos', QUICK_PEEK_OPEN: '1' })
})

test('a path with a line names it; a file of code or text is known by its name, and its lines are tokens', () => {
  expect(lineOf('src/app.ts:42')).toBe(42)
  expect(lineOf('src/app.ts:42:7.')).toBe(42)
  expect(lineOf('src/app.ts')).toBeUndefined()
  expect(['a.ts', 'b.tsx', 'c.html', 'd.css', 'e.json', 'f.md', 'Dockerfile', '.env.local', 'g.svg', 'h.mp4'].map(path => languageOf(path)?.name)).toEqual(['TypeScript', 'TypeScript JSX', 'HTML', 'CSS', 'JSON', 'Markdown', 'Dockerfile', 'Environment', undefined, undefined])
  expect(tokenize('const a = "x" // y', languageOf('a.js')!.grammar)).toEqual([[['k', 'const'], ['', ' a = '], ['s', '"x"'], ['', ' '], ['c', '// y']]])
  expect(tokenize('<a href="/x">hi</a>', languageOf('a.html')!.grammar)[0]).toEqual([['', '<'], ['k', 'a'], ['', ' '], ['a', 'href'], ['', '='], ['s', '"/x"'], ['', '>hi</'], ['k', 'a'], ['', '>']])
  expect(tokenize('.card { color: #fff; }', languageOf('a.css')!.grammar)[0]).toEqual([['t', '.card'], ['', ' { '], ['a', 'color'], ['', ': '], ['n', '#fff'], ['', '; }']])
  // A block comment that spans lines is a comment on each.
  expect(tokenize('/* a\nb */ x', languageOf('a.ts')!.grammar)).toEqual([[['c', '/* a']], [['c', 'b */'], ['', ' x']]])
})

test('a preview shows the first lines, or those around the one named, that one marked and the shared indent cut', () => {
  const ts = languageOf(SOURCE)!
  expect(excerptOf(indexText(CODE), ts, undefined, 3, true)).toMatchObject({ language: 'TypeScript', count: 7, first: 1, mark: 0, source: "import { run } from './run'\n\n// Starts it" })
  const around = excerptOf(indexText(CODE), ts, 5, 3, true)!
  expect(around).toMatchObject({ first: 4, mark: 5, source: 'export async function start (port: number) {\n  const server = await run(port)\n  return server' })
  expect(excerptOf(indexText('    a\n\tb\n      c'), ts, undefined, 5, true)!.source).toBe('  a\nb\n    c')
  // Past its end, the line names nothing; a file with a NUL, or none, shows no lines.
  expect(excerptOf(indexText(CODE), ts, 99, 3, true)).toMatchObject({ first: 1, mark: 0 })
  expect(excerptOf(indexText('G\u0000\u0000x'), ts, undefined, 3, true)).toBeUndefined()
  expect(excerptOf(indexText('\n  \n'), ts, undefined, 3, true)).toBeUndefined()
})

test('wraps as the engine does: a path that does not fit moves down; one longer than a row is cut after a folder', () => {
  const rows = (text: string, width: number) => wrap([{ text, style: {}, link: 0 }], width).map(row => row.map(run => run.text).join(''))
  expect(wrap(inline('see **this** and /a/very/long/path'), 16).map(row => row.map(run => run.text))).toEqual([['see ', 'this', ' and /a/'], ['very/long/path']])
  expect(rows('/Users/ana/videos/borrador-final.mp4', 20)).toEqual(['/Users/ana/videos/', 'borrador-final.mp4'])
  expect(rows('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij'])
})

test('cuts a reply into blocks: a list of another kind is a list of its own; a fence stays whole', () => {
  const text = 'Intro:\n\n- a\n- b\n\n1. uno\n2. dos\n\n```\n/Users/ana/x\n\n```\nfin'
  expect(blocks(text).map(block => [block.kind, block.gap])).toEqual([['paragraph', 0], ['list', 1], ['list', 1], ['other', 1], ['paragraph', 0]])
  const [first] = items('- **A**: x\n  - nested\n- B\n  more')
  expect(first).toMatchObject({ text: '**A**: x', children: [{ text: 'nested' }] })
  expect(items('- B\n  more')[0]!.text).toBe('B\nmore')
})

test('a path that leads somewhere is a link; the blocks without one are the engine\'s Markdown', async ($, on) => {
  world(on)
  await startSession($)
  const ui = await reply($, `## Hecho\n\nEl vídeo: \`${VIDEO}\`\n\nY ${FOLDER}/nada.mp4 no está.\n\n- uno\n- dos con README.md`)
  expect(await ui.find({ key: 'engine' })).toBeUndefined()
  expect(await ui.find({ type: 'Markdown', text: '## Hecho' })).toBeDefined()
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ type: 'Client', props: { props: { label: VIDEO, path: VIDEO } } })
  expect(await ui.find({ type: 'Text', text: 'El vídeo: ' })).toBeDefined()
  // A path that is not there stays as written: its paragraph is the engine's.
  expect(await ui.find({ type: 'Markdown', text: /nada\.mp4 no está/ })).toBeDefined()
  expect(await ui.find({ key: 'path:1:0' })).toMatchObject({ props: { props: { label: 'README.md', path: README } } })
  expect(await ui.find({ type: 'Text', text: '-' })).toBeDefined()
})

test('after a `cd` into a folder of the project, a relative path leads from there or else from the project', async ($, on) => {
  world(on, { cwd: '/project/app/src' })
  await startSession($)
  const ui = await reply($, 'Mira `src/app.ts`, app.ts y README.md')
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ props: { props: { label: 'src/app.ts', path: SOURCE } } })
  expect(await ui.find({ key: 'path:1:0' })).toMatchObject({ props: { props: { label: 'app.ts', path: SOURCE } } })
  expect(await ui.find({ key: 'path:2:0' })).toMatchObject({ props: { props: { label: 'README.md', path: README } } })
})

test('a path into a hidden folder of the project is a link, in plain text or in backticks', async ($, on) => {
  world(on)
  await startSession($)
  const ui = await reply($, 'El flujo está en .github/workflows/ci.yml y en `.github/workflows/ci.yml:3`')
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ props: { props: { label: '.github/workflows/ci.yml', path: HIDDEN } } })
  expect(await ui.find({ key: 'path:1:0' })).toMatchObject({ props: { props: { path: HIDDEN } } })
})

test('a reply naming no path that is there is the engine\'s, and so is one off fullscreen', async ($, on) => {
  world(on)
  await startSession($)
  const missing = await reply($, 'Nada que ver en /no/existe.txt')
  expect(await missing.find({ key: 'engine' })).toBeDefined()
  await missing.unmount()
  expect(await (await reply($, `Mira ${VIDEO}`, { ...SCREEN, isFullscreen: false })).find({ key: 'engine' })).toBeDefined()
})

test('a path a row cannot hold is drawn in parts, each its own link', async ($, on) => {
  world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`, { ...SCREEN, columns: 22 })
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ props: { props: { label: '/Users/ana/', path: VIDEO } } })
  expect(await ui.find({ key: 'path:0:1' })).toMatchObject({ props: { props: { label: 'videos/borrador.mp4', path: VIDEO } } })
})

test('the pointer on a path opens its preview by the pointer; off it, the preview closes', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  const entering = ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await Promise.race([w.shown, entering])
  expect(w.windows).toHaveLength(1)
  expect(w.windows[0]!.env).toMatchObject({ QUICK_PEEK_FILE: VIDEO })
  // A video is no code: no lines, its thumbnail shows.
  expect(w.windows[0]!.env.QUICK_PEEK_CODE).toBeUndefined()
  expect(w.windows[0]!.isEnded).toBe(false)
  const leaving = ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await Promise.all([entering, leaving, w.clock.advance(300)])
  expect(w.windows[0]!.isEnded).toBe(true)
})

test('a file of code shows its lines in the window, around the line its path names', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, 'El arranque está en `src/app.ts:5`.')
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ props: { props: { label: 'src/app.ts:5', path: SOURCE, line: 5 } } })
  const entering = ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await Promise.race([w.shown, entering])
  expect(w.windows).toHaveLength(1)
  const code = JSON.parse(w.windows[0]!.env.QUICK_PEEK_CODE!)
  expect(code).toMatchObject({ language: 'TypeScript', count: 7, first: 1, mark: 5 })
  expect(code.lines[4]).toEqual([['', '  '], ['k', 'const'], ['', ' server = '], ['k', 'await'], ['', ' '], ['f', 'run'], ['', '(port)']])
  expect(code.source).toBeUndefined()
  const leaving = ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await Promise.all([entering, leaving, w.clock.advance(300)])
  expect(w.windows[0]!.isEnded).toBe(true)
})

test('a click shows the path in Finder; an alt-click opens it', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.resize({ columns: VIDEO.length, rows: 1, in: 'path:0:0' })
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await ui.pointer({ type: 'up', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await w.clock.settle()
  expect(w.runs).toContainEqual(['open', '-R', VIDEO])
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', alt: true, in: 'path:0:0' })
  await ui.pointer({ type: 'up', x: 2, y: 0, button: 'left', alt: true, in: 'path:0:0' })
  await w.clock.settle()
  expect(w.runs).toContainEqual(['open', VIDEO])
  // Let go away from where it went down, it is no click.
  const before = w.runs.length
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await ui.pointer({ type: 'up', x: 2, y: 5, button: 'left', in: 'path:0:0' })
  await w.clock.settle()
  expect(w.runs.slice(before).filter(argv => argv[0] === 'open')).toEqual([])
})

test('without a window, each path carries a card the terminal reveals over it', cards, async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  expect(await ui.find({ key: 'card:0:0' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /borrador\.mp4 · 12\.0 MB · .* ago · click: show in folder/ })).toBeDefined()
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(100)
  expect(w.windows).toHaveLength(0)
})

test('without a window, the card of a file of code shows its first lines, coloured by the engine', cards, async ($, on) => {
  world(on)
  await startSession($)
  const ui = await reply($, 'Mira src/app.ts y el vídeo ' + VIDEO)
  expect(await ui.find({ type: 'Code' })).toMatchObject({ props: { source: CODE.trimEnd(), path: SOURCE, startLine: 1 } })
  expect(await ui.find({ key: 'card:0:0' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /app\.ts · \d+ B · .* ago · click: show in folder/ })).toBeDefined()
})

test('on Linux a click asks the file manager to select the path, with no window', async ($, on) => {
  const w = world(on, { system: 'Linux' })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await ui.pointer({ type: 'up', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await w.clock.settle()
  expect(w.runs.find(argv => argv[0] === 'dbus-send')).toContain(`array:string:file://${VIDEO}`)
  expect(w.windows).toHaveLength(0)
})

test('under WSL a click asks Windows\' shell through powershell.exe, the path in its Windows form, never a new Explorer', async ($, on) => {
  const w = world(on, { system: 'Linux', env: { WSL_DISTRO_NAME: 'Ubuntu', WSLENV: 'WT_SESSION' } })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await ui.pointer({ type: 'up', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await w.clock.settle()
  expect(w.runs.some(argv => /^explorer/i.test(argv[0]!))).toBe(false)
  const at = w.runs.findIndex(argv => argv[0] === 'powershell.exe')
  const windows = 'C:\\Users\\ana\\videos\\borrador.mp4'
  expect(w.runs[at]).toEqual(['powershell.exe', ...explorer(windows, false).argv.slice(1)])
  expect(w.runEnvs[at]).toEqual({ QUICK_PEEK_PATH: windows, QUICK_PEEK_OPEN: '0', WSLENV: 'WT_SESSION:QUICK_PEEK_PATH:QUICK_PEEK_OPEN' })
})

test('two links to the same excerpt share a single file read', cards, async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, 'See src/app.ts and `src/app.ts`.')
  expect(await ui.find({ key: 'path:1:0' })).toBeDefined()
  expect(w.reads).toEqual([SOURCE])
})

test('an excerpt near EOF keeps CRLF line numbers and counts the final unterminated line', () => {
  const text = 'first\r\n'.repeat(10000) + 'second\r\nlast'
  const ts = languageOf('a.ts')!
  for (const ending of ['', '\r\n']) {
    expect(excerptOf(indexText(text + ending), ts, 10002, 3, true)).toMatchObject({
      count: 10002, first: 10000, mark: 10002, source: 'first\nsecond\nlast'
    })
  }
})

test('different lines of a file share one read and get distinct cards', cards, async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, 'See src/app.ts:2 and `src/app.ts:6`.')
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ props: { props: { line: 2 } } })
  expect(await ui.find({ key: 'path:1:0' })).toMatchObject({ props: { props: { line: 6 } } })
  expect(w.reads).toEqual([SOURCE])
})

test('card excerpts across index boundaries leave highlighting to the terminal', () => {
  const file = indexText(Array.from({ length: 1025 }, (_, i) => String(i + 1)).join('\r\n'))
  for (const mark of [256, 257, 259, 514, 515, 1025]) {
    const card = excerptOf(file, languageOf(SOURCE)!, mark, 8, false)!
    expect(card.source.split('\n')[mark - card.first]).toBe(String(mark))
    expect(card.lines).toBeUndefined()
    expect(card.height).toBe(8)
  }
})

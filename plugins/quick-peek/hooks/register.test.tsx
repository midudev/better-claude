// Mod tests, run against the engine itself: `claude plugin test .`
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { excerptOf, indexText, languageOf, tokenize } from './code'
import { blocks, inline, items, markerOf, widthOf, wrap } from './markdown'
import { lineOf, nameOf, pathOfSpan, pathsIn, resolve } from './paths'
import { WINDOWS, WINDOWS_BUILD, WINDOWS_TYPES, buildName, encodedCommand, explorer, powershell } from './window'

const VIDEO = '/Users/ana/videos/borrador.mp4'
const FOLDER = '/Users/ana/videos'
const SHOT = '/Users/ana/videos/screenshot.PNG'
const README = '/project/app/README.md'
const SOURCE = '/project/app/src/app.ts'
const PDF = '/Users/ana/docs/cv.pdf'
const HIDDEN = '/project/app/.github/workflows/ci.yml'
const CODE = ['import { run } from \'./run\'', '', '// Starts it', 'export async function start (port: number) {', '  const server = await run(port)', '  return server', '}', ''].join('\n')
// A file of JSON whose lines are 239 characters of `0,1,2,…`: each 2 characters a token, ~19 in
// QUICK_PEEK_CODE, so 20 of them would take some 45,000.
const NUMBERS = '/project/app/numbers.json'
const NUMBERS_TEXT = Array.from({ length: 30 }, () => Array.from({ length: 120 }, (_, i) => i % 10).join(',')).join('\n')
// The engine hands a hook the path as the host writes it: on a Windows host, `/a/b` is `C:\a\b`.
const posix = (path: string) => path.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/')
const SCREEN = { columns: 60, rows: 40, isFullscreen: true }

/**
 * Everything beneath the mod: the session, the files that are there, the programs it runs, the
 * window's program, and what the engine draws.
 */
function world (on: On, { system = 'Darwin', env = {}, cwd = '/project/app', program = 'shows', isCompiled = false, existsMs = 0, refused = [] }: { system?: string; env?: Record<string, string>; cwd?: string; program?: 'shows' | 'fails' | 'crashes once' | 'exe blocked' | 'skips once' | 'split' | 'osascript fails'; isCompiled?: boolean; existsMs?: number; refused?: string[] } = {}) {
  const clock = mock.clock(on, { now: 0 })
  mock.env(on, { HOME: '/Users/ana', ...env })
  const there: Record<string, 'file' | 'dir'> = { [VIDEO]: 'file', [FOLDER]: 'dir', [SHOT]: 'file', [README]: 'file', [SOURCE]: 'file', [HIDDEN]: 'file', [PDF]: 'file', [NUMBERS]: 'file' }
  // The compiler saves the three bytes "abc". The store holds their SHA-256 separately.
  const helper = { base64: isCompiled ? 'YWJj' : '', isLink: false }
  const store: Record<string, unknown> = isCompiled ? { windowBuild: { name: WINDOWS_BUILD, sha256: BUILD_HASH } } : {}
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('fs.exists', ($, e) => ({ value: Boolean(helper.base64) && e.path.endsWith('.exe') }))
  const runs: string[][] = []
  // The variables each run was given, in the order of `runs`.
  const runEnvs: Record<string, string>[] = []
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.cwd', () => ({ value: cwd }))
  on('session.root', () => ({ value: '/project/app' }))
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    runEnvs.push({ ...e.init?.env })
    const stdout = e.argv[0] === 'uname' ? `${system}\n` : e.argv[0] === 'wslpath' ? 'C:\\Users\\ana\\videos\\borrador.mp4\n' : ''
    // A program the system refuses to start (AppLocker) ends at once, failing.
    const exitCode = refused.some(name => e.argv[0]!.endsWith(name)) ? 1 : 0
    return { value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.stat', async ($, e) => {
    if (e.path.endsWith(WINDOWS_BUILD) && helper.base64) {
      if (existsMs) await clock.sleep(existsMs)
      return { value: { kind: 'file', isLink: helper.isLink, size: 3, mtimeMs: 0 } }
    }
    const path = posix(e.path)
    const kind = there[path]
    if (!kind) return { deny: `ENOENT: ${e.path}` }
    return { value: { kind, size: path === SOURCE ? CODE.length : path === NUMBERS ? NUMBERS_TEXT.length : 12 * 1024 * 1024, mtimeMs: 0, isLink: false } }
  })
  const reads: string[] = []
  on('fs.read', ($, e) => {
    if (e.path.endsWith(WINDOWS_BUILD) && helper.base64) return { value: { base64: helper.base64 } }
    const path = posix(e.path)
    reads.push(path)
    return path === SOURCE ? { value: CODE } : path === NUMBERS ? { value: NUMBERS_TEXT } : { deny: `ENOENT: ${e.path}` }
  })
  // The window's program: it says `shown`, then `.` every tenth of a second till it is ended; or,
  // where the system lets it show none, an error, and it ends.
  // `tick` is what it says: `in`, the pointer is on the window.
  const windows: { argv: string[]; env: Record<string, string>; isEnded: boolean; tick: string }[] = []
  on('process.spawn', async function * ($, e) {
    const opened = { argv: [...e.argv], env: { ...e.env }, isEnded: false, tick: '.' }
    windows.push(opened)
    try {
      if (program === 'fails') {
        yield { stream: 'stdout' as const, text: 'error: Cannot add type. Compilation is not allowed here.\n' }
        return { value: { code: 1, signal: null } }
      }
      // An exe the system will not start (AppLocker).
      if (program === 'exe blocked' && e.argv[0]!.endsWith(WINDOWS_BUILD)) {
        yield { stream: 'stderr' as const, text: 'This program is blocked by group policy.\n' }
        return { value: { code: 1, signal: null } }
      }
      // A path the window cannot show, the first: Windows will not take a path that long.
      if (program === 'skips once' && windows.length === 1) {
        yield { stream: 'stdout' as const, text: 'skip: The specified path, file name, or both are too long.\n' }
        return { value: { code: 0, signal: null } }
      }
      // osascript the system will not let show a window (privacy settings, a managed Mac).
      if (program === 'osascript fails') {
        yield { stream: 'stderr' as const, text: 'execution error: Not authorized to send Apple events to System Events. (-1743)\n' }
        return { value: { code: 1, signal: null } }
      }
      // PowerShell failing as it starts, many at once, says so in UTF-16.
      if (program === 'crashes once' && windows.length === 1) {
        yield { stream: 'stderr' as const, text: [...'Cannot load System.Management.Automation'].join('\u0000') }
        return { value: { code: 1, signal: null } }
      }
      if (opened.env.QUICK_PEEK_TYPES && opened.env.QUICK_PEEK_ASSEMBLY) {
        helper.base64 = 'YWJj'
        yield { stream: 'stdout' as const, text: 'bui' }
        yield { stream: 'stdout' as const, text: `lt ${BUILD_HASH}\r\n` }
      }
      if (program === 'split') {
        yield { stream: 'stdout' as const, text: 'sho' }
        yield { stream: 'stdout' as const, text: 'wn\r\n' }
        return { value: { code: 0, signal: null } }
      }
      yield { stream: 'stdout' as const, text: 'shown\n' }
      for (;;) {
        await clock.sleep(100)
        yield { stream: 'stdout' as const, text: `${opened.tick}\n` }
      }
    } finally {
      opened.isEnded = true
    }
  })
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine" />
  })
  const logs: string[] = []
  on('ui.log', ($, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  // A program run, with what it was told in its environment.
  const ran = (argv: string[]) => runEnvs[runs.findIndex(run => run.length === argv.length && run.every((arg, i) => arg === argv[i]))]
  return { clock, runs, runEnvs, ran, windows, reads, logs, there, helper, store }
}

const startSession = ($: Engine) => $.session.start({ cwd: '/project/app', surface: 'terminal', isInteractive: true })
const reply = ($: Engine, text: string, viewport: { columns: number; rows: number; isFullscreen: boolean } = SCREEN) =>
  $.ui.mount({ plugin: 'quick-peek', surface: 'terminal', component: 'AssistantMessage', requestId: 'a-1', props: { text, isFirstOfReply: true }, viewport })

// The terminal itself shows the card.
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

test('the compiled window is named by its C# and the script that compiles it: a change to either compiles it anew', () => {
  expect(WINDOWS_BUILD).toMatch(/^quick-peek-window-[0-9a-f]{8}\.exe$/)
  expect(buildName(WINDOWS_TYPES, WINDOWS)).toBe(WINDOWS_BUILD)
  // Another option to Add-Type, the C# as it was.
  expect(buildName(WINDOWS_TYPES, WINDOWS.replace('-OutputType WindowsApplication', '-OutputType ConsoleApplication'))).not.toBe(WINDOWS_BUILD)
  expect(buildName(`${WINDOWS_TYPES} `, WINDOWS)).not.toBe(WINDOWS_BUILD)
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
  expect(argv.slice(0, -1)).toEqual(['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'])
  // The script, as `-EncodedCommand` takes it: UTF-16LE, base64.
  const bytes = Uint8Array.fromBase64(argv.at(-1)!)
  const script = String.fromCharCode(...bytes.filter((_, i) => i % 2 === 0))
  expect(script).toContain('SHOpenFolderAndSelectItems')
  expect(script).toContain('Shell.Application')
  // `explorer.exe <path>` leaves an Explorer process behind on every click: it is started only
  // where the shell cannot be asked, PowerShell held to its constrained language among them.
  expect(script.match(/Start-Process[^\n]*/g)).toEqual(['Start-Process (Join-Path $env:SystemRoot \'explorer.exe\') -WindowStyle Normal -ArgumentList $arguments'])
  expect(script).toContain("if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { Start-Explorer }")
  // The window is found by its folder as the shell writes it, shown without waiting on a thread
  // that may hang, and the program ends by a deadline.
  expect(script).toContain('$shell.NameSpace($folder).Self.Path')
  expect(script).toContain('ShowWindowAsync(window')
  expect(script).not.toMatch(/\bShowWindow\(/)
  expect(script).toContain('[QuickPeekShell]::Deadline(')
  // Compile only the bundled helper, even if an old DLL is still in the temp folder.
  expect(script).not.toMatch(/-OutputAssembly|Add-Type\s+-(?:Literal)?Path|quick-peek-shell-.*\.dll/i)
  expect(script).toContain('Add-Type -TypeDefinition $source')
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
  expect(['C:\\project\\Dockerfile', 'C:\\my.app\\.env.local', 'C:\\my.app\\Makefile', 'C:/project/a.ts'].map(path => languageOf(path)?.name)).toEqual(['Dockerfile', 'Environment', 'Makefile', 'TypeScript'])
  expect(tokenize('const a = "x" // y', languageOf('a.js')!.grammar)).toEqual([[['k', 'const'], ['', ' a = '], ['s', '"x"'], ['', ' '], ['c', '// y']]])
  expect(tokenize('<a href="/x">hi</a>', languageOf('a.html')!.grammar)[0]).toEqual([['', '<'], ['k', 'a'], ['', ' '], ['a', 'href'], ['', '='], ['s', '"/x"'], ['', '>hi</'], ['k', 'a'], ['', '>']])
  expect(tokenize('.card { color: #fff; }', languageOf('a.css')!.grammar)[0]).toEqual([['t', '.card'], ['', ' { '], ['a', 'color'], ['', ': '], ['n', '#fff'], ['', '; }']])
  // A block comment that spans lines is a comment on each.
  expect(tokenize('/* a\nb */ x', languageOf('a.ts')!.grammar)).toEqual([[['c', '/* a']], [['c', 'b */'], ['', ' x']]])
})

test('a preview shows the first lines, or those around the one named, that one marked and the shared indent cut', () => {
  const ts = languageOf(SOURCE)!
  expect(excerptOf(indexText(CODE), ts, undefined, 3)).toMatchObject({ language: 'TypeScript', count: 7, first: 1, mark: 0, source: "import { run } from './run'\n\n// Starts it" })
  const around = excerptOf(indexText(CODE), ts, 5, 3)!
  expect(around).toMatchObject({ first: 4, mark: 5, source: 'export async function start (port: number) {\n  const server = await run(port)\n  return server' })
  expect(excerptOf(indexText('    a\n\tb\n      c'), ts, undefined, 5)!.source).toBe('  a\nb\n    c')
  // Past its end, the line names nothing; a file with a NUL, or none, shows no lines.
  expect(excerptOf(indexText(CODE), ts, 99, 3)).toMatchObject({ first: 1, mark: 0 })
  expect(excerptOf(indexText('G\u0000\u0000x'), ts, undefined, 3)).toBeUndefined()
  expect(excerptOf(indexText('\n  \n'), ts, undefined, 3)).toBeUndefined()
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
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(1)
  expect(w.windows[0]!.env).toMatchObject({ QUICK_PEEK_FILE: VIDEO })
  // A video is no code: no lines, its thumbnail shows.
  expect(w.windows[0]!.env.QUICK_PEEK_CODE).toBe('')
  expect(w.windows[0]!.isEnded).toBe(false)
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows[0]!.isEnded).toBe(true)
})

test('a pointer that leaves and comes straight back keeps the one window, which closes once it is gone a while', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  // Windows' terminals say the pointer left a few milliseconds after it came on.
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await ui.pointer({ type: 'leave', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(20)
  await ui.pointer({ type: 'enter', x: 1, y: 0, in: 'path:0:0' })
  await w.clock.advance(500)
  expect(w.windows).toHaveLength(1)
  expect(w.windows[0]!.isEnded).toBe(false)
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(100)
  expect(w.windows[0]!.isEnded).toBe(false)
  await w.clock.advance(300)
  expect(w.windows[0]!.isEnded).toBe(true)
})

test('a pointer that leaves, comes back and leaves again keeps the one window: only the last leave may close it', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(1)
  // It leaves (that leave would close the window 200 ms on), comes back, and leaves again.
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(100)
  await ui.pointer({ type: 'enter', x: 1, y: 0, in: 'path:0:0' })
  await w.clock.advance(50)
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  // The first leave's 200 ms pass while it is away; it comes back within the second's.
  await w.clock.advance(100)
  await ui.pointer({ type: 'enter', x: 1, y: 0, in: 'path:0:0' })
  await w.clock.advance(400)
  expect(w.windows).toHaveLength(1)
  expect(w.windows[0]!.isEnded).toBe(false)
})

test('a picture\'s window has the Copy button, and stays with the pointer on it, off its path', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${SHOT}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(200)
  expect(w.windows[0]!.env.QUICK_PEEK_COPY).toBe('1')
  w.windows[0]!.tick = 'in'
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(700)
  expect(w.windows[0]!.isEnded).toBe(false)
})

test('a picture\'s window closes once the pointer has been on it and left', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${SHOT}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(200)
  w.windows[0]!.tick = 'in'
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(700)
  w.windows[0]!.tick = '.'
  await w.clock.advance(900)
  expect(w.windows[0]!.isEnded).toBe(true)
})

test('a picture\'s window the pointer never goes to closes once it is off the path', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${SHOT}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(200)
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(800)
  expect(w.windows[0]!.isEnded).toBe(true)
})

test('only a picture, and only on macOS, has the Copy button', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(200)
  expect(w.windows[0]!.env.QUICK_PEEK_COPY).toBe('')
})

test('a pointer crossing paths opens no window; resting on one opens its own', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `- ${VIDEO}\n- ${FOLDER}\n- README.md`)
  for (const part of ['path:0:0', 'path:1:0']) {
    await ui.pointer({ type: 'enter', x: 0, y: 0, in: part })
    await w.clock.advance(40)
    await ui.pointer({ type: 'leave', x: 0, y: 1, in: part })
  }
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:2:0' })
  await w.clock.advance(300)
  expect(w.windows.map(opened => opened.env.QUICK_PEEK_FILE)).toEqual([README])
})

test('on Windows a program that fails to start, once, leaves the window on: the next hover opens it', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, program: 'crashes once' })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.logs).toContainEqual('quick-peek: no window (Cannot load System.Management.Automation); the next hover tries again')
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(2)
  expect(w.windows[1]!.isEnded).toBe(false)
  expect(await ui.find({ key: 'card:0:0' })).toBeUndefined()
})

test('on macOS an osascript the system will not let show a window gives the terminal the cards at the first hover', async ($, on) => {
  const w = world(on, { program: 'osascript fails' })
  await startSession($)
  const first = await reply($, `Listo: ${VIDEO}`)
  await first.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(1)
  expect(w.logs).toContainEqual(expect.stringMatching(/no window \(execution error: Not authorized.*\); the terminal shows the cards/))
  await first.unmount()
  const again = await reply($, `Listo: ${VIDEO}`)
  expect(await again.find({ key: 'card:0:0' })).toBeDefined()
})

test('a file of code shows its lines in the window, around the line its path names', async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, 'El arranque está en `src/app.ts:5`.')
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ props: { props: { label: 'src/app.ts:5', path: SOURCE, line: 5 } } })
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(1)
  const code = JSON.parse(w.windows[0]!.env.QUICK_PEEK_CODE!)
  expect(code).toMatchObject({ language: 'TypeScript', count: 7, first: 1, mark: 5 })
  expect(code.lines[4]).toEqual([['', '  '], ['k', 'const'], ['', ' server = '], ['k', 'await'], ['', ' '], ['f', 'run'], ['', '(port)']])
  expect(code.source).toBeUndefined()
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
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

test('without a window, each path carries a one-line card revealed on hover', cards, async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  expect(await ui.find({ type: 'Text', text: /^ 12\.0 MB · \d+ (s|min|h|d) ago $/ })).toBeDefined()
  // The terminal applies hover styles on the keyed parent. The test kit exposes the tree.
  const card = await ui.find({ key: 'card:0:0' })
  expect(card!.children[0]).toMatchObject({ type: 'Client', props: { key: 'path:0:0' } })
  expect(card!.children[1]).toMatchObject({ type: 'Box', props: { position: 'absolute', top: -1, display: 'none' }, hover: { display: 'flex' } })
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(await ui.find({ type: 'Text', in: 'path:0:0' })).toMatchObject({ props: { underline: true } })
  expect(w.windows).toHaveLength(0)
  await ui.pointer({ type: 'leave', x: 0, y: 0, in: 'path:0:0' })
  expect(await ui.find({ type: 'Text', in: 'path:0:0' })).toMatchObject({ props: { underline: false } })
})

/** Where the card of the first path sits, from the path's start: its row and column, and how wide it is. */
const cardAt = async (ui: Awaited<ReturnType<typeof reply>>) => {
  const [box] = (await ui.findAll({ type: 'Box' })).filter(found => found.props.position === 'absolute')
  expect(box!.children).toHaveLength(1)
  return { top: box!.props.top as number, left: box!.props.left as number, width: box!.props.width as number }
}

test('with no room beside its path, the card goes above and ends where the path does, not over its start', cards, async ($, on) => {
  world(on)
  await startSession($)
  const { top, left, width } = await cardAt(await reply($, `Listo: ${VIDEO}`))
  expect(top).toBe(-1)
  expect(left).toBe(VIDEO.length - width)
})

test('on Linux the card sits beside a path that ends its row, clear of the row above', async ($, on) => {
  const w = world(on, { system: 'Linux' })
  await startSession($)
  expect(await cardAt(await reply($, 'Mira src/app.ts'))).toMatchObject({ top: 0, left: 'src/app.ts'.length + 1 })
  expect(w.reads).toEqual([])
})

test('with text after its path, the card goes above, and starts where a path shorter than it does', cards, async ($, on) => {
  world(on)
  await startSession($)
  expect(await cardAt(await reply($, 'Mira README.md ahora'))).toMatchObject({ top: -1, left: 0 })
})

test('the card ends inside the reply: a path by its right edge moves it left', cards, async ($, on) => {
  world(on)
  await startSession($)
  const at = 47
  const { top, left, width } = await cardAt(await reply($, `${'x'.repeat(at - 1)} README.md`))
  // The reply is 58 columns wide: the screen's 60, less the bullet's two.
  expect(top).toBe(-1)
  expect(at + left + width).toBe(58)
})

test('the card sits beside its path while it fits to the last column; one column less and it goes above', cards, async ($, on) => {
  world(on)
  await startSession($)
  const path = 'README.md'
  const place = async (before: string) => {
    const ui = await reply($, `${before} ${path}`)
    const card = await cardAt(ui)
    await ui.unmount()
    return card
  }
  const { width } = await place('Mira')
  // The column the path starts at for the card, a space after it, to end on the reply's last: 58.
  const at = 58 - width - 1 - path.length
  expect(await place('x'.repeat(at - 1))).toMatchObject({ top: 0, left: path.length + 1 })
  expect((await place('x'.repeat(at))).top).toBe(-1)
})

test('each part of a path a row cannot hold has its card, inside the reply', cards, async ($, on) => {
  world(on)
  await startSession($)
  // The reply is 20 columns wide, less than the card, which takes them all.
  const ui = await reply($, `Listo: ${VIDEO}`, { ...SCREEN, columns: 22 })
  expect(await ui.find({ key: 'card:0:0' })).toBeDefined()
  expect(await ui.find({ key: 'card:0:1' })).toBeDefined()
  const boxes = (await ui.findAll({ type: 'Box' })).filter(found => found.props.position === 'absolute')
  expect(boxes.map(({ props }) => [props.top, props.left, props.width])).toEqual([[-1, -'Listo: '.length, 20], [-1, 0, 20]])
})

test('without a window, the card of a file of code is its size and age, with none of its lines', cards, async ($, on) => {
  world(on)
  await startSession($)
  const ui = await reply($, 'Mira src/app.ts y el vídeo ' + VIDEO)
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  expect(await ui.find({ key: 'card:0:0' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: new RegExp(`^ ${CODE.length} B · \\d+ (s|min|h|d) ago $`) })).toBeDefined()
})

test('without a window, the card of a folder says so, and how long ago it changed', cards, async ($, on) => {
  world(on)
  await startSession($)
  expect(await (await reply($, `Está en ${FOLDER}`)).find({ type: 'Text', text: /^ folder · \d+ (s|min|h|d) ago $/ })).toBeDefined()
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

test('a resumed conversation does not display a cached link or card for a removed file', cards, async ($, on) => {
  const w = world(on)
  await startSession($)
  const first = await reply($, 'See src/app.ts.')
  expect(await first.find({ key: 'path:0:0' })).toBeDefined()
  expect(await first.find({ key: 'card:0:0' })).toBeDefined()
  await first.unmount()
  await $.session.end({ reason: 'resume', sessionId: 's1', resume: { id: 's1' } })
  delete w.there[SOURCE]
  const other = await reply($, 'See src/app.ts.')
  expect(await other.find({ key: 'path:0:0' })).toBeUndefined()
  expect(await other.find({ key: 'card:0:0' })).toBeUndefined()
  expect(w.reads).toEqual([])
})

test('without a window, a reply with links to a file of code reads no file', cards, async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, 'See src/app.ts and `src/app.ts`.')
  expect(await ui.find({ key: 'path:1:0' })).toBeDefined()
  expect(w.reads).toEqual([])
})

test('an excerpt near EOF keeps CRLF line numbers and counts the final unterminated line', () => {
  const text = 'first\r\n'.repeat(10000) + 'second\r\nlast'
  const ts = languageOf('a.ts')!
  for (const ending of ['', '\r\n']) {
    expect(excerptOf(indexText(text + ending), ts, 10002, 3)).toMatchObject({
      count: 10002, first: 10000, mark: 10002, source: 'first\nsecond\nlast'
    })
  }
})

test('links to different lines of a file each keep their line, and read no file', cards, async ($, on) => {
  const w = world(on)
  await startSession($)
  const ui = await reply($, 'See src/app.ts:2 and `src/app.ts:6`.')
  expect(await ui.find({ key: 'path:0:0' })).toMatchObject({ props: { props: { line: 2 } } })
  expect(await ui.find({ key: 'path:1:0' })).toMatchObject({ props: { props: { line: 6 } } })
  expect(w.reads).toEqual([])
})

test('an excerpt across index boundaries starts at the right line and tokenizes each of its lines', () => {
  const file = indexText(Array.from({ length: 1025 }, (_, i) => String(i + 1)).join('\r\n'))
  for (const mark of [256, 257, 259, 514, 515, 1025]) {
    const excerpt = excerptOf(file, languageOf(SOURCE)!, mark, 8)!
    expect(excerpt.source.split('\n')[mark - excerpt.first]).toBe(String(mark))
    expect(excerpt.lines).toHaveLength(8)
  }
})

// A Windows session: `OS` says so and no `uname` answers. Its folders are written `/…` here: on a
// Linux host the engine reads `C:/…` as a relative path and hands the hook another one, so how a
// path keeps its drive is tested where no engine stands between, in `resolve`'s test.
const WINDOWS_HOST = { system: '', cwd: '/project/app', env: { OS: 'Windows_NT', HOME: '/Users/ana', LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local', TEMP: 'C:\\Users\\ana\\AppData\\Local\\Temp' } }
// The compiled window, where the mod looks for it: a folder of the user's own.
const EXE = `C:\\Users\\ana\\AppData\\Local\\quick-peek\\${WINDOWS_BUILD}`
// PowerShell, where Windows keeps it: started by its full path, never by its name.
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
// The longest command line Windows starts, and the longest variable it holds, in characters.
const WINDOWS_LIMIT = 32_767
const BUILD_HASH = 'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='

test('only registered names and extensions select a code grammar', () => {
  for (const name of ['constructor', 'file.constructor', 'file.__proto__', '__proto__']) {
    expect(languageOf(name)).toBeUndefined()
  }
})

test('nested list markers and combining marks stay within the line width', () => {
  const item = { ordered: true, number: 19, text: '', gap: 0, children: [] }
  expect(markerOf(item, 2)).toBe('xix.')
  expect(markerOf({ ...item, number: 999_999_999 }, 2).length).toBe(10)
  expect(widthOf('e\u0301\u200d\ufe0f')).toBe(1)
})

test('a split window acknowledgement does not open a second preview', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, isCompiled: true, program: 'split' })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows.map(opened => opened.argv[0])).toEqual([EXE])
  expect(w.logs).toEqual([])
})

test('relative Windows folders never select a program from the project', async ($, on) => {
  const env = { ...WINDOWS_HOST.env, SystemRoot: 'windows', LOCALAPPDATA: 'local', QUICK_PEEK_ASSEMBLY: 'other.exe' }
  const w = world(on, { ...WINDOWS_HOST, env, isCompiled: true })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows.map(opened => opened.argv[0])).toEqual([POWERSHELL])
  expect(w.windows[0]!.env.QUICK_PEEK_ASSEMBLY).toBe('')
})

test('on Windows the first hover has PowerShell compile the window into an exe, the C# told in the environment', async ($, on) => {
  const w = world(on, WINDOWS_HOST)
  await startSession($)
  const ui = await reply($, 'El arranque está en `src/app.ts:5`.')
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(1)
  expect(w.windows[0]!.argv).toEqual([POWERSHELL, '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand(WINDOWS)])
  expect(w.windows[0]!.env).toMatchObject({ QUICK_PEEK_FILE: '/project/app/src/app.ts', QUICK_PEEK_ASSEMBLY: EXE, QUICK_PEEK_TYPES: WINDOWS_TYPES, QUICK_PEEK_HINT: 'click: show in Explorer · Alt click: open' })
  expect(JSON.parse(w.windows[0]!.env.QUICK_PEEK_CODE!)).toMatchObject({ language: 'TypeScript', first: 1, mark: 5 })
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows[0]!.isEnded).toBe(true)
})

test('Windows only launches the bytes reported by the compiler and checks again on each hover', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, isCompiled: true, program: 'split' })
  delete w.store.windowBuild
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  async function hover () {
    await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
    await w.clock.advance(300)
    await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
    await w.clock.advance(300)
    return w.windows.at(-1)?.argv[0]
  }
  expect(await hover()).toBe(POWERSHELL)
  expect(w.store.windowBuild).toEqual({ name: WINDOWS_BUILD, sha256: BUILD_HASH })
  expect(await hover()).toBe(EXE)
  w.helper.base64 = 'YWJk'
  expect(await hover()).toBe(POWERSHELL)
  expect(await hover()).toBe(EXE)
  w.helper.isLink = true
  expect(await hover()).toBe(POWERSHELL)
  expect(w.windows.at(-1)?.env.QUICK_PEEK_ASSEMBLY).toBe('')
})

test('on Windows, once compiled, a hover starts the exe itself, no PowerShell; a PDF\'s page still has PowerShell render it', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, isCompiled: true })
  await startSession($)
  const ui = await reply($, `Mira \`src/app.ts:5\` y ${PDF}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows[0]!.argv).toEqual([EXE])
  expect(w.windows[0]!.env).toMatchObject({ QUICK_PEEK_FILE: '/project/app/src/app.ts', QUICK_PEEK_ASSEMBLY: EXE })
  expect(w.windows[0]!.env.QUICK_PEEK_TYPES).toBeUndefined()
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:1:0' })
  await w.clock.advance(300)
  expect(w.windows[1]!.argv).toEqual(powershell(WINDOWS))
  expect(w.windows[1]!.env).toMatchObject({ QUICK_PEEK_FILE: PDF, QUICK_PEEK_ASSEMBLY: '', QUICK_PEEK_TYPES: WINDOWS_TYPES })
})

test('on Windows an exe that does not start (AppLocker) has PowerShell show that window; the next hover tries the exe again', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, isCompiled: true, program: 'exe blocked' })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows.map(opened => opened.argv[0])).toEqual([EXE, POWERSHELL])
  expect(w.windows[1]!.env.QUICK_PEEK_ASSEMBLY).toBe('')
  expect(w.windows[1]!.isEnded).toBe(false)
  expect(w.logs).toContainEqual(expect.stringMatching(/the window's exe did not start \(This program is blocked by group policy\); PowerShell runs it/))
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows.map(opened => opened.argv[0])).toEqual([EXE, POWERSHELL, EXE, POWERSHELL])
  expect(w.windows[3]!.isEnded).toBe(false)
})

test('on Windows a path the pointer left while the mod looked for the exe starts nothing: only the path it went to opens', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, isCompiled: true, existsMs: 100 })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO} y ${README}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  // It rests long enough to open, then goes to the other path as the mod looks for the exe.
  await w.clock.advance(180)
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:1:0' })
  await w.clock.advance(400)
  expect(w.windows.map(opened => opened.env.QUICK_PEEK_FILE)).toEqual([README])
  expect(w.windows[0]!.isEnded).toBe(false)
})

test('on Windows with no folder of the user\'s own (no LOCALAPPDATA) no exe is kept or run: PowerShell compiles the window in memory', async ($, on) => {
  const { LOCALAPPDATA, ...env } = WINDOWS_HOST.env
  const w = world(on, { ...WINDOWS_HOST, env, isCompiled: true })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  for (let i = 0; i < 2; i++) {
    await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
    await w.clock.advance(300)
    await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
    await w.clock.advance(300)
  }
  expect(w.windows.map(opened => opened.argv[0])).toEqual([POWERSHELL, POWERSHELL])
  for (const opened of w.windows) {
    expect(opened.env.QUICK_PEEK_ASSEMBLY).toBe('')
    expect(opened.env.QUICK_PEEK_TYPES).toBe(WINDOWS_TYPES)
  }
})

test('on Windows a path the window cannot show (too long) is skipped: no PowerShell, no cards, and the next hover opens the window', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, isCompiled: true, program: 'skips once' })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows.map(opened => opened.argv[0])).toEqual([EXE])
  expect(w.logs).toContainEqual(`quick-peek: no window for ${VIDEO} (skip: The specified path, file name, or both are too long)`)
  await ui.pointer({ type: 'leave', x: 3, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows.map(opened => opened.argv[0])).toEqual([EXE, EXE])
  expect(w.windows[1]!.isEnded).toBe(false)
  expect(await ui.find({ key: 'card:0:0' })).toBeUndefined()
})

test('on Windows PowerShell starts from the Windows folder the session names, by its full path: a powershell.exe in the project never runs', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, env: { ...WINDOWS_HOST.env, SystemRoot: 'D:\\WINDOWS\\' } })
  await startSession($)
  const ui = await reply($, 'Mira `src/app.ts`')
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows[0]!.argv[0]).toBe('D:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  await ui.resize({ columns: 10, rows: 1, in: 'path:0:0' })
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await ui.pointer({ type: 'up', x: 2, y: 0, button: 'left', in: 'path:0:0' })
  await w.clock.settle()
  expect(w.runs.at(-1)![0]).toBe('D:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
})

test('on Windows the window\'s command line, and the C# in QUICK_PEEK_TYPES, fit what Windows holds', async ($, on) => {
  const w = world(on, WINDOWS_HOST)
  await startSession($)
  const ui = await reply($, 'El arranque está en `src/app.ts:5`.')
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  const { argv, env } = w.windows[0]!
  // Each argument, quoted, and a space between: the line CreateProcess is given.
  expect(argv.reduce((length, arg) => length + arg.length + 3, 0)).toBeLessThan(WINDOWS_LIMIT)
  // A variable is held as NAME=value.
  expect(`QUICK_PEEK_TYPES=${env.QUICK_PEEK_TYPES}`.length).toBeLessThan(WINDOWS_LIMIT)
  for (const [name, value] of Object.entries(env)) expect(`${name}=${value}`.length).toBeLessThan(WINDOWS_LIMIT)
})

test('on Windows the lines of a file of many tokens fit the variable Windows holds: fewer of them, around the line named', async ($, on) => {
  const w = world(on, WINDOWS_HOST)
  await startSession($)
  const ui = await reply($, 'Los datos están en `numbers.json:10`.')
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  const code = w.windows[0]!.env.QUICK_PEEK_CODE!
  expect(`QUICK_PEEK_CODE=${code}`.length).toBeLessThan(WINDOWS_LIMIT)
  const shown = JSON.parse(code) as { first: number; mark: number; lines: unknown[] }
  expect(shown.lines.length).toBeGreaterThan(0)
  expect(shown.lines.length).toBeLessThan(20)
  expect(shown.mark).toBe(10)
  expect(shown.first).toBeLessThanOrEqual(10)
  expect(shown.first + shown.lines.length - 1).toBeGreaterThanOrEqual(10)
})

test('on Windows, with "Preview in a window" off, the terminal shows the cards', cards, async ($, on) => {
  const w = world(on, WINDOWS_HOST)
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  expect(await ui.find({ key: 'card:0:0' })).toBeDefined()
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(0)
})

test('over SSH the window would open on the other machine: the terminal shows the cards', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, env: { ...WINDOWS_HOST.env, SSH_CONNECTION: '10.0.0.2 52000 10.0.0.1 22' } })
  await startSession($)
  const ui = await reply($, `Listo: ${VIDEO}`)
  expect(await ui.find({ key: 'card:0:0' })).toBeDefined()
  await ui.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows).toHaveLength(0)
})

test('on Windows a window that cannot show (no compiling allowed) gives the terminal the cards', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, program: 'fails' })
  await startSession($)
  const first = await reply($, `Listo: ${VIDEO}`)
  expect(await first.find({ key: 'card:0:0' })).toBeUndefined()
  await first.pointer({ type: 'enter', x: 0, y: 0, in: 'path:0:0' })
  await w.clock.advance(300)
  expect(w.windows[0]!.isEnded).toBe(true)
  expect(w.logs).toContainEqual(expect.stringMatching(/no window \(error: Cannot add type/))
  await first.unmount()
  const again = await reply($, `Listo: ${VIDEO}`)
  expect(await again.find({ key: 'card:0:0' })).toBeDefined()
})

/** A click on the first path of a reply naming `src/app.ts`, with Alt or not. */
async function click (ui: Awaited<ReturnType<typeof reply>>, w: ReturnType<typeof world>, alt = false) {
  await ui.resize({ columns: 10, rows: 1, in: 'path:0:0' })
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', ...(alt ? { alt: true as const } : {}), in: 'path:0:0' })
  await ui.pointer({ type: 'up', x: 2, y: 0, button: 'left', ...(alt ? { alt: true as const } : {}), in: 'path:0:0' })
  await w.clock.settle()
}

test('on Windows a click selects the path in Explorer, an alt-click opens it: the running shell is asked, never a new Explorer', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, isCompiled: true })
  await startSession($)
  const ui = await reply($, 'Mira `src/app.ts`')
  const file = '\\project\\app\\src\\app.ts'
  await click(ui, w)
  expect(w.ran(explorer(file, false).argv)).toEqual({ QUICK_PEEK_PATH: file, QUICK_PEEK_OPEN: '0' })
  await click(ui, w, true)
  expect(w.runEnvs.at(-1)).toEqual({ QUICK_PEEK_PATH: file, QUICK_PEEK_OPEN: '1' })
  expect(w.runs.filter(argv => argv[0] !== 'uname').map(argv => argv[0])).toEqual([POWERSHELL, POWERSHELL])
})

test('on Windows, where PowerShell may not run (AppLocker), a click starts Explorer itself, by its full path', async ($, on) => {
  const w = world(on, { ...WINDOWS_HOST, refused: ['powershell.exe'] })
  await startSession($)
  const ui = await reply($, 'Mira `src/app.ts`')
  await click(ui, w)
  expect(w.runs.at(-1)).toEqual(['C:\\Windows\\explorer.exe', '/select,\\project\\app\\src\\app.ts'])
  await click(ui, w, true)
  expect(w.runs.at(-1)).toEqual(['C:\\Windows\\explorer.exe', '\\project\\app\\src\\app.ts'])
})

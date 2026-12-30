// Mod tests, run against the engine itself: `claude plugin test .`
// git is a fake here, a working tree reduced to the id of its tree; src/git.js has its own
// tests against a real git (test/git.test.js).
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

type Run = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }
const ok = (stdout = ''): { value: Run } => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
const fail = (stderr: string): { value: Run } => ({ value: { exitCode: 128, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false } })

/** What sits beneath the mod: a session, a store, the panes and a git whose tree a tool moves. */
function world (on: On, { inRepo = true } = {}) {
  const clock = mock.clock(on, { now: 1_000 })
  const store: Record<string, unknown> = {}
  const git: string[][] = []
  // Everything else the mod runs (cp, rm), and the index each git call used
  const other: string[][] = []
  const indexes = new Set<string>()
  const toasts: string[] = []
  // The working tree is the id of its tree; a tool call that "edits" moves it. `broken` makes
  // git fail, `ignored` are ignored files on disk a jump would write over, and `gate` holds a
  // tool call open until the test lets it go
  const disk = {
    tree: 'T0', head: 'h1', edits: 0, commits: 0, broken: false, ignored: [] as string[],
    diff: [['M', 'src/a.ts', 3, 1]] as [string, string, number, number][],
    gate: null as Promise<void> | null,
    // What .git holds besides the repository's own files: our indexes, by name and age
    gitFiles: [] as { name: string; mtimeMs: number }[],
    // Indexes another session removed
    removed: [] as string[]
  }

  // A /clear goes on under another session, whose conversation holds none of the last one's values
  const session = { id: 's1' }
  on('session.id', () => ({ value: session.id }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('command.run', () => ({ text: 'no plugin answered' }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = JSON.parse(JSON.stringify(e.value))
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('store.delete', ($, e) => {
    delete store[e.key]
    return { value: undefined }
  })
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('fs.exists', ($, e) => ({ value: !disk.removed.includes(e.path) }))
  on('fs.list', () => ({ value: disk.gitFiles.map(file => ({ ...file, kind: 'file' as const, size: 1, isLink: false })) }))
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  // Where the engine's ring landed: the moves the mod passed on
  const landed: (string | undefined)[] = []
  on('ui.focus', { plugin: 'time-machine' }, ($, e) => {
    landed.push(e.element)
    return {}
  })
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine" />
  })
  on('tool.call', async ($, e) => {
    if (disk.gate) await disk.gate
    const looks = e.tool === 'Read' || e.tool.includes('__get_') || ('command' in e && typeof e.command === 'string' && e.command.startsWith('ls'))
    if (!looks) disk.tree = `E${++disk.edits}`
    return { result: {} as never, text: 'done' }
  })
  on('process.run', ($, e) => {
    const argv = [...e.argv]
    if (argv[0] !== 'git') {
      other.push(argv)
      return fail('not git')
    }
    const [, verb, ...rest] = argv
    git.push(argv.slice(1))
    if (e.init?.env?.GIT_INDEX_FILE) indexes.add(e.init.env.GIT_INDEX_FILE)
    if (!inRepo) return fail('fatal: not a git repository')
    if (disk.broken && verb !== 'rev-parse' && verb !== 'config') return fail('fatal: unable to write new index file')
    if (verb === 'ls-files' && rest.includes('--others')) return ok(disk.ignored.map(path => `${path}\0`).join(''))
    if (verb === 'rev-parse') {
      const paths = rest.filter(flag => flag === '--show-toplevel' || flag === '--absolute-git-dir')
      return ok(paths.length ? paths.map(flag => flag === '--show-toplevel' ? '/repo\n' : '/repo/.git\n').join('') : `${disk.head}\n`)
    }
    if (verb === 'write-tree') return ok(`${disk.tree}\n`)
    if (verb === 'commit-tree') return ok(`c${++disk.commits}\n`)
    if (verb === 'diff' && rest.includes('--name-only')) {
      return ok(disk.diff.filter(([status]) => status === 'A').map(([, path]) => `${path}\0`).join(''))
    }
    if (verb === 'diff') {
      if (rest.includes('--raw')) {
        return ok(disk.diff.map(([status, path]) => `:100644 100644 aaaa bbbb ${status}\0${path}\0`).join('') +
          disk.diff.map(([, path, add, del]) => `${add}\t${del}\t${path}\0`).join(''))
      }
      return ok(rest.includes('--numstat')
        ? disk.diff.map(([, path, add, del]) => `${add}\t${del}\t${path}\0`).join('')
        : disk.diff.map(([status, path]) => `${status}\0${path}\0`).join(''))
    }
    // A jump: the files move to the second tree of read-tree's two
    if (verb === 'read-tree' && rest.includes('-u')) disk.tree = rest[rest.length - 1]!
    return ok()
  })
  return { store, git, other, indexes, toasts, disk, clock, landed, session }
}

const startSession = ($: Engine) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
let turns = 0
/** A whole turn: its prompt, the tools it calls, its end. */
async function turnOf ($: Engine, text: string, tools: ('Edit' | 'Read' | 'Bash' | 'ls')[] = ['Edit']) {
  const turnId = `t${++turns}`
  await $.turn.start({ text, turnId })
  for (const tool of tools) {
    if (tool === 'Edit') await $.tool.call({ tool, tool_use_id: 'u1', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' })
    if (tool === 'Read') await $.tool.call({ tool, tool_use_id: 'u1', file_path: '/repo/src/a.ts' })
    if (tool === 'Bash') await $.tool.call({ tool, tool_use_id: 'u1', command: 'sed -i s/a/b/ src/a.ts' })
    if (tool === 'ls') await $.tool.call({ tool: 'Bash', tool_use_id: 'u1', command: 'ls -la && git status' })
  }
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
}
const timeline = ($: Engine, args = '') => $.command.run({
  command: 'timeline',
  args,
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 }
})
const prompt = ($: Engine, text = 'go on') => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
/** A slash command as the engine submits it: its own prompt.submit, marked with `command`. */
const slash = ($: Engine, name: string, args = '') => $.prompt.submit({ text: `/${name} ${args}`.trim(), origin: { kind: 'composer' }, wait: false, command: { name, args } })
const focus = ($: Engine, element: string) => $.ui.focus({ component: 'Pane', requestId: 'time-machine', plugin: 'time-machine', element, origin: { kind: 'person' } })
/** Holds the next tool calls open until the returned function is called. */
function hold (w: ReturnType<typeof world>) {
  let release = () => {}
  w.disk.gate = new Promise(resolve => { release = resolve })
  return () => { w.disk.gate = null; release() }
}
type Saved = { states: { id: number; kind: string; label: string; tree: string; parent: number | null }[]; cursor: number | null }
const saved = (store: Record<string, unknown>): Saved => (store['session:s1'] as Saved | undefined) ?? { states: [], cursor: null }
const PANE = { title: 'Time Machine', isFocused: true, bodyColumns: 80, placement: 'inline' as const, scroll: { offset: 0, bodyRows: 40 }, view: {} }
const pane = ($: Engine, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: 'time-machine', surface, component: 'Pane', requestId: 'time-machine', props: PANE })

test('the first turn that changes files adds the start of the session and its end', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'fix the login form', ['Edit', 'Edit'])

  const { states, cursor } = saved(w.store)
  expect(states.map(s => [s.id, s.kind, s.label, s.tree, s.parent])).toEqual([
    [1, 'start', 'start of the session', 'T0', null],
    [2, 'turn', 'fix the login form', 'E2', 1]
  ])
  expect(cursor).toBe(2)
  // Each state is kept by a ref of the session; one snapshot before the turn, however many edits
  expect(w.git.filter(argv => argv[0] === 'update-ref').map(argv => argv[2])).toEqual(['refs/time-machine/s1/1', 'refs/time-machine/s1/2'])

  const listed = await timeline($)
  expect(listed.text).toMatch(/◉ #2 +fix the login form +~ src\/a\.ts/)
  expect(listed.text).toMatch(/● #1 +start of the session/)
})

test('a turn that only reads or only looks takes no snapshot; one that changes nothing keeps no state', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'look around', ['Read', 'ls'])
  expect(w.git.some(argv => argv[0] === 'commit-tree')).toBe(false)

  await $.turn.start({ text: 'run the tests', turnId: 'x' })
  await $.tool.call({ tool: 'Bash', tool_use_id: 'u1', command: 'npm test' })
  w.disk.tree = 'T0'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'x', reason: 'answer' })
  expect(saved(w.store).states).toEqual([])
  expect(w.git.some(argv => argv[0] === 'commit-tree' || argv[0] === 'update-ref')).toBe(false)
})

test('Bash that changes files counts like an Edit', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'rename with sed', ['Bash'])
  expect(saved(w.store).states.map(s => s.label)).toEqual(['start of the session', 'rename with sed'])
})

test('going to a state moves the cursor and the files, and adds no row', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  expect(saved(w.store).states.map(s => s.id)).toEqual([1, 2, 3])

  expect((await timeline($, '1')).text).toContain('At #1 · start of the session')
  expect(w.disk.tree).toBe('T0')
  expect((await timeline($, '3')).text).toContain('At #3 · second')
  expect(w.disk.tree).toBe('E2')
  expect(saved(w.store).cursor).toBe(3)
  expect(saved(w.store).states.length).toBe(3)
  expect((await timeline($, '3')).text).toContain('already at #3')
})

test('undo goes to the parent and redo comes back, even after a branch', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')

  await timeline($, 'undo')
  expect(saved(w.store).cursor).toBe(2)
  await timeline($, 'undo')
  expect(saved(w.store).cursor).toBe(1)
  expect((await timeline($, 'undo')).text).toContain('Time Machine: #1 is as far back as it goes.')
  await timeline($, 'redo')
  expect(saved(w.store).cursor).toBe(2)

  // A new turn from #2 branches off: its parent is #2, not the #3 it follows in time
  await turnOf($, 'another way')
  expect(saved(w.store).states.at(-1)).toMatchObject({ id: 4, parent: 2 })
  await timeline($, 'undo')
  expect(saved(w.store).cursor).toBe(2)
  // Redo takes the newest branch
  await timeline($, 'redo')
  expect(saved(w.store).cursor).toBe(4)
  expect(w.disk.tree).toBe('E3')
})

test('changes made by hand are kept as a state before a jump, never lost', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  w.disk.tree = 'MINE'

  expect((await timeline($)).text).toContain('◌ your changes, not saved yet')
  expect((await timeline($, '1')).text).toContain('kept as #3.')
  expect(saved(w.store).states.at(-1)).toMatchObject({ id: 3, kind: 'saved', tree: 'MINE', parent: 2 })
  await timeline($, '3')
  expect(w.disk.tree).toBe('MINE')
})

test('changes made by hand between turns become a state of their own', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  w.disk.tree = 'BYHAND'
  await turnOf($, 'second')
  expect(saved(w.store).states.map(s => [s.id, s.kind, s.parent])).toEqual([[1, 'start', null], [2, 'turn', 1], [3, 'outside', 2], [4, 'turn', 3]])
})

test('Claude hears once, with the next prompt, what differs from the files it left', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')

  // Five jumps that end where Claude left the files: nothing to say
  for (const id of ['1', '2', '1', '2', '3']) await timeline($, id)
  expect((await prompt($)).context ?? []).toEqual([])

  await timeline($, '1')
  await timeline($, '2')
  const first = await prompt($)
  expect(first.context?.length).toBe(1)
  expect(first.context?.[0]).toContain('M src/a.ts')
  expect((await prompt($, 'and now?')).context ?? []).toEqual([])
  expect(w.disk.tree).toBe('E1')
})

test('/timeline with an unknown number or text says how to use it', async ($, on) => {
  world(on)
  await startSession($)
  expect((await timeline($, '9')).text).toContain('there is no #9')
  expect((await timeline($, 'yesterday')).text).toContain('/timeline <n> | undo | redo')
  expect((await timeline($, 'redo')).text).toContain('nothing to redo')
})

test('outside a git repository it snapshots nothing and says so', async ($, on) => {
  const w = world(on, { inRepo: false })
  await startSession($)
  await turnOf($, 'edit')
  expect(w.git.every(argv => argv[0] === 'rev-parse')).toBe(true)
  expect((await timeline($)).text).toContain('not a git repository')
})

test('a resumed session finds its states and its cursor', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'keep me')
  await timeline($, '1')
  await startSession($)
  expect((await timeline($)).text).toMatch(/◉ #1 +start of the session/)
  expect(saved(w.store).states.length).toBe(2)
})

test('the pane marks where the files are and what is undone, on every surface', async ($, on) => {
  world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  await timeline($, '2')
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await pane($, surface)
    // #3 was undone: drawn dimmed; #2 is where the files are
    expect((await ui.find({ key: 'row-3' }))?.props.dimColor).toBe(true)
    expect((await ui.find({ key: 'row-2' }))?.props.dimColor).toBe(false)
    expect(await ui.find({ type: 'Text', text: /you are here/ })).toBeDefined()
  }
})

test('in the pane, choosing a row shows what would change, Enter goes there, u and r undo and redo', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  const ui = await pane($)
  const focus = (element: string) => $.ui.focus({ component: 'Pane', requestId: 'time-machine', plugin: 'time-machine', element, origin: { kind: 'person' } })

  // The preview has its own line, there before any row is chosen: moving never shifts the rows
  expect(await ui.find({ type: 'Text', text: /you are here/ })).toBeDefined()
  await focus('row-1')
  expect(await ui.find({ type: 'Text', text: /go here:/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'a.ts' })).toBeDefined()
  await focus('row-2')
  expect(await ui.find({ type: 'Text', text: /go here|nothing would change/ })).toBeUndefined()

  await ui.press({ key: 'row-1' })
  expect(w.disk.tree).toBe('T0')
  await ui.press({ key: 'redo' })
  expect(w.disk.tree).toBe('E1')
  await ui.press({ key: 'undo' })
  expect(w.disk.tree).toBe('T0')
  expect(await ui.find({ type: 'Text', text: /At #1/ })).toBeDefined()
})

test('a reload that raced the end of a turn cannot leave two states with one id', async ($, on) => {
  const w = world(on)
  // What the race left behind: two #2, the later one a child of the first
  w.store['session:s1'] = {
    at: 1,
    cursor: 2,
    states: [
      { id: 1, kind: 'start', label: 'start of the session', at: 1, commit: 'c1', tree: 'T0', parent: null, files: [] },
      { id: 2, kind: 'turn', label: 'first', at: 2, commit: 'c2', tree: 'E1', parent: 1, files: [] },
      { id: 2, kind: 'turn', label: 'second', at: 3, commit: 'c3', tree: 'E2', parent: 2, files: [] }
    ]
  }
  await startSession($)
  expect(saved(w.store).states.map(s => [s.id, s.label, s.parent])).toEqual([[1, 'start of the session', null], [2, 'first', 1], [3, 'second', 2]])
  expect(w.git).toContainEqual(['update-ref', '--no-deref', 'refs/time-machine/s1/3', 'c3'])
  expect(w.git).toContainEqual(['update-ref', '--no-deref', 'refs/time-machine/s1/2', 'c2'])

  // And the next state takes a free id, whatever the module counted before the reload
  w.disk.tree = 'E2'
  await timeline($, '3')
  await turnOf($, 'third')
  expect(saved(w.store).states.at(-1)).toMatchObject({ id: 4, parent: 3 })
})

test('a hot reload keeps the states a turn saved after the store was read', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  // The store is behind the live states (the old module was still writing): the live ones win
  w.store['session:s1'] = { at: 1, cursor: null, states: [] }
  await startSession($)
  expect(saved(w.store).states.map(s => s.id)).toEqual([1, 2])
  await turnOf($, 'second')
  expect(saved(w.store).states.map(s => s.id)).toEqual([1, 2, 3])
})

test('a running turn shows at once at the top, fills in its files, and lands as a state', async ($, on) => {
  const w = world(on)
  await startSession($)
  await timeline($)
  await $.turn.start({ text: 'refactor the auth module', turnId: 'live' })
  const ui = await pane($)
  expect(await ui.find({ type: 'Text', text: 'refactor the auth module' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'thinking…' })).toBeDefined()

  w.disk.diff = Array.from({ length: 5 }, (_, i) => ['M', `src/auth/f${i}.ts`, 2, 1])
  await $.tool.call({ tool: 'Edit', tool_use_id: 'u1', file_path: '/repo/src/auth/f0.ts', old_string: 'a', new_string: 'b' })
  await timeline($, '99')   // waits for the refresh queued behind the edit
  // Back to thinking after the edit, with the files so far behind it, and the scanner moving
  expect(await ui.find({ type: 'Text', text: /^thinking… · 5 files \+10 −5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '▰▰▰' })).toBeDefined()

  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'live', reason: 'answer' })
  // The spinner is gone; the prompt now shows in the footer, as the landed state's
  expect(await ui.find({ type: 'Text', text: /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]$/ })).toBeUndefined()
  expect(saved(w.store).states.at(-1)).toMatchObject({ label: 'refactor the auth module', kind: 'turn', prompt: 'refactor the auth module' })
})

test('the footer says which row is selected, where the files are and where they jumped from', async ($, on) => {
  world(on)
  await startSession($)
  const ui = await pane($)
  expect(await ui.find({ type: 'Text', text: 'No snapshots yet. Each turn that changes files lands here.' })).toBeDefined()
  await turnOf($, 'first')
  await turnOf($, 'second')
  await timeline($, '1')
  for (const [label, value] of [['selected', '#1'], ['current', '#1'], ['jumped from', '#3']]) {
    expect(await ui.find({ type: 'Text', text: label })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: value })).toBeDefined()
  }
  expect(await ui.find({ type: 'Text', text: 'No snapshots yet. Each turn that changes files lands here.' })).toBeUndefined()
})

test('the footer shows the whole prompt of the chosen row, cut to its two lines', async ($, on) => {
  world(on)
  await startSession($)
  const long = 'como mejora estaria muy guay que en cuanto mandas un mensaje aparezca en la timeline y se vayan actualizando las lineas escritas o que aparezca una especie de loader'
  await turnOf($, long)
  await turnOf($, 'second')
  const ui = await pane($)
  await $.ui.focus({ component: 'Pane', requestId: 'time-machine', plugin: 'time-machine', element: 'row-2', origin: { kind: 'person' } })
  // 80 columns: two lines of 78, the rest cut
  const prompt = (await ui.find({ type: 'Text', text: /^como mejora/ }))?.text ?? ''
  expect(prompt.length).toBe(155)
  expect(prompt.endsWith('…')).toBe(true)
  await $.ui.focus({ component: 'Pane', requestId: 'time-machine', plugin: 'time-machine', element: 'row-1', origin: { kind: 'person' } })
  expect(await ui.find({ type: 'Text', text: 'The files as they were when the session started.' })).toBeDefined()
})

test('docked and short, the list is a window around the chosen row and the footer stays', async ($, on) => {
  world(on)
  await startSession($)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await turnOf($, `turn ${n}`)
  const ui = await $.ui.mount({ plugin: 'time-machine', surface: 'terminal', component: 'Pane', requestId: 'time-machine',
    props: { ...PANE, placement: 'dock' as const, scroll: { offset: 0, bodyRows: 20 } } })
  // 20 rows: 2 of header, 6 of footer, 2 of more-lines: 5 states of 2 lines
  expect(await ui.find({ key: 'row-9' })).toBeDefined()
  expect(await ui.find({ key: 'row-1' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '↓ 4 older' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'selected' })).toBeDefined()

  // Within the window nothing moves; past its bottom it moves as far as keeps the row in it
  await focus($, 'row-6')
  expect(await ui.find({ key: 'row-9' })).toBeDefined()
  await focus($, 'row-4')
  expect(await ui.find({ type: 'Text', text: '↑ 1 newer' })).toBeDefined()
  expect(await ui.find({ key: 'row-4' })).toBeDefined()
})

// What the code review found the first tests let through

test('a slash command does not spend the note about a jump; the next real prompt gets it', async ($, on) => {
  world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  await timeline($, '1')
  expect((await slash($, 'timeline', '1')).context ?? []).toEqual([])
  expect((await prompt($)).context?.[0]).toContain('M src/a.ts')
})

test('after a resume, and after a turn that only read, the note compares with the files Claude last saw', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  // A new process: the module starts over, the states come from the store
  await startSession($)
  await timeline($, '1')
  expect((await prompt($)).context?.length).toBe(1)

  // Claude reads the files the person changed by hand; a jump back to #2 moves them off that
  await timeline($, '2')
  w.disk.tree = 'BYHAND'
  await turnOf($, 'just look', ['Read'])
  await timeline($, '2')
  expect((await prompt($)).context?.length).toBe(1)
})

test('no jump while a turn runs, even before it changed anything', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await $.turn.start({ text: 'reading for now', turnId: 'running' })
  expect((await timeline($, '1')).text).toContain('a turn is running')
  expect(w.disk.tree).toBe('E1')
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'running', reason: 'answer' })
  expect((await timeline($, '1')).text).toContain('At #1')
})

test('a jump that would write over an ignored file refuses, and says which', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  w.disk.diff = [['A', 'config.local.json', 1, 0]]
  w.disk.ignored = ['config.local.json']
  const answer = await timeline($, '1')
  expect(answer.text).toContain('config.local.json')
  expect(w.disk.tree).toBe('E1')
})

test('a blocked jump from the pane says why and leaves the previous jump alone', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  const ui = await pane($)
  w.disk.diff = [['A', 'config.local.json', 1, 0]]
  w.disk.ignored = ['config.local.json']
  await ui.press({ key: 'row-1' })
  expect(w.toasts.some(text => text.includes('config.local.json'))).toBe(true)
  expect(await ui.find({ type: 'Text', text: '—' })).toBeDefined()
  expect(w.disk.tree).toBe('E1')
})

test('a line break in a filename cannot start another line in the jump note', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  w.disk.diff = [['M', 'src/part\ntwo.ts', 3, 1]]
  await timeline($, '1')
  const note = (await prompt($)).context?.[0] ?? ''
  expect(note).toContain('part\\ntwo.ts')
  expect(note).not.toContain('\n')
})

test('when git fails, the tool still runs and a toast says the turn has no way back', async ($, on) => {
  const w = world(on)
  await startSession($)
  w.disk.broken = true
  await turnOf($, 'edit anyway')
  expect(w.disk.tree).toBe('E1')
  expect(w.toasts.some(text => text.includes('could not snapshot'))).toBe(true)
  expect(saved(w.store).states).toEqual([])
})

test('an aborted turn still lands its state', async ($, on) => {
  const w = world(on)
  await startSession($)
  await $.turn.start({ text: 'interrupted', turnId: 'x' })
  await $.tool.call({ tool: 'Edit', tool_use_id: 'u1', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'x', reason: 'aborted' })
  expect(saved(w.store).states.at(-1)).toMatchObject({ label: 'interrupted', kind: 'turn' })
})

test('a subagent\'s tools count for the turn that spawned it, and its own start does not replace it', async ($, on) => {
  const w = world(on)
  await startSession($)
  await $.turn.start({ text: 'delegate the refactor', turnId: 'main' })
  await $.turn.start({ text: 'the agent\'s prompt', turnId: 'agent', agentId: 'a1' })
  // The engine stamps the agent's id on its calls; a test cannot, and the mod does not look
  await $.tool.call({ tool: 'Edit', tool_use_id: 'u1', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'agent', reason: 'answer', agentId: 'a1' })
  expect(saved(w.store).states).toEqual([])
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'main', reason: 'answer' })
  expect(saved(w.store).states.at(-1)).toMatchObject({ label: 'delegate the refactor' })
})

test('while a tool runs, the running row says what Claude is at', async ($, on) => {
  const w = world(on)
  await startSession($)
  await timeline($)
  await $.turn.start({ text: 'fix it', turnId: 'x' })
  const ui = await pane($)
  const release = hold(w)
  const running = $.tool.call({ tool: 'Bash', tool_use_id: 'u1', command: 'npm test' })
  await w.clock.settle()
  expect(await ui.find({ type: 'Text', text: /^running npm test/ })).toBeDefined()
  release()
  await running
  expect(await ui.find({ type: 'Text', text: /^thinking…/ })).toBeDefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'x', reason: 'answer' })
})

test('the spinner turns while the turn runs, pane opened before or not, and stops when it ends', async ($, on) => {
  const w = world(on)
  await startSession($)
  // No /timeline in this module's life: the pane was opened before a hot reload
  await $.turn.start({ text: 'fix it', turnId: 'x' })
  const ui = await pane($)
  const scanner = async () => (await ui.find({ type: 'Text', text: /^▱*$/ }))?.text ?? null
  const at = await scanner()
  await w.clock.advance(120)
  expect(await scanner()).not.toBe(at)
  await w.clock.advance(5000)
  expect(await ui.find({ type: 'Text', text: ' 5s' })).toBeDefined()

  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'x', reason: 'answer' })
  expect(await scanner()).toBe(null)
})

test('the note of a jump leaves the header after six seconds', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await timeline($, '1')
  const ui = await pane($)
  expect(await ui.find({ type: 'Text', text: /^At #1/ })).toBeDefined()
  await w.clock.advance(6000)
  expect(await ui.find({ type: 'Text', text: /^At #1/ })).toBeUndefined()
})

test('after undo, the footer previews the chosen row again instead of staying on reading…', async ($, on) => {
  world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  const ui = await pane($)
  await focus($, 'row-3')
  await ui.press({ key: 'undo' })
  expect(await ui.find({ type: 'Text', text: /reading/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /go here:/ })).toBeDefined()
})

test('redo brings back the hand edits that undo put away', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  w.disk.tree = 'MINE'
  await timeline($, 'undo')
  expect(w.disk.tree).toBe('E1')
  await timeline($, 'redo')
  expect(w.disk.tree).toBe('MINE')
})

test('moving fast across rows reads the tree for the row it stops on, not for every row it crosses', async ($, on) => {
  const w = world(on)
  await startSession($)
  for (const n of [1, 2, 3, 4]) await turnOf($, `turn ${n}`)
  await pane($)
  const before = w.git.filter(argv => argv[0] === 'write-tree').length
  await Promise.all(['row-1', 'row-2', 'row-3', 'row-4'].map(row => focus($, row)))
  await timeline($, '99')   // waits for the chain
  // The first row is read at once; by the time its read is done the person is on row 4, so
  // rows 2 and 3 are never read: two reads, not four
  expect(w.git.filter(argv => argv[0] === 'write-tree').length - before).toBe(2)
})

test('inline, the pane shows every state: only a docked pane keeps a window', async ($, on) => {
  world(on)
  await startSession($)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await turnOf($, `turn ${n}`)
  const ui = await $.ui.mount({ plugin: 'time-machine', surface: 'terminal', component: 'Pane', requestId: 'time-machine',
    props: { ...PANE, placement: 'inline' as const, scroll: { offset: 0, bodyRows: 20 } } })
  expect(await ui.find({ key: 'row-1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /older/ })).toBeUndefined()
})

test('each session has an index of its own, removed when the session ends', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  expect([...w.indexes]).toEqual(['/repo/.git/time-machine-s1.index'])
  await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
  expect(w.other).toContainEqual(['rm', '-f', '/repo/.git/time-machine-s1.index'])
})

test('old sessions leave the store with their snapshots; a state whose commit is gone is dropped', async ($, on) => {
  const w = world(on)
  const day = 24 * 60 * 60 * 1000
  w.store['session:old'] = { at: 1_000 - 8 * day, states: [], cursor: null }
  for (let i = 0; i < 10; i++) w.store[`session:old-${i}`] = { at: 1_000 - 8 * day }
  w.store['other:key'] = { at: 1_000 - 8 * day }
  w.store['session:recent'] = { at: 1_000 - day, states: [], cursor: null }
  w.store['session:s1'] = {
    at: 1_000,
    cursor: 2,
    states: [
      { id: 1, kind: 'start', label: 'start of the session', at: 1_000 - 9 * day, commit: 'gone', tree: 'T0', parent: null, files: [] },
      { id: 2, kind: 'turn', label: 'fresh', at: 1_000, commit: 'c9', tree: 'E1', parent: 1, files: [] }
    ]
  }
  await startSession($)
  await timeline($, '99')   // waits for the chain
  expect(Object.keys(w.store).sort()).toEqual(['other:key', 'session:recent', 'session:s1'])
  expect(saved(w.store).states.map(s => [s.id, s.parent])).toEqual([[2, null]])
})

test('an MCP tool that writes files gets the turn its snapshot; one that only reads does not', async ($, on) => {
  const w = world(on)
  await startSession($)
  await $.turn.start({ text: 'look it up', turnId: 'read' })
  await $.tool.call({ tool: 'mcp__github__get_issue', tool_use_id: 'u1', number: 1 } as never)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'read', reason: 'answer' })
  expect(saved(w.store).states).toEqual([])

  await $.turn.start({ text: 'write it down', turnId: 'write' })
  await $.tool.call({ tool: 'mcp__filesystem__write_file', tool_use_id: 'u2', path: '/repo/notes.md', content: 'x' } as never)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'write', reason: 'answer' })
  expect(saved(w.store).states.at(-1)).toMatchObject({ label: 'write it down' })
})

test('undo and redo read the tree once each', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  const reads = () => w.git.filter(argv => argv[0] === 'write-tree').length
  for (const step of ['undo', 'redo']) {
    const before = reads()
    await timeline($, step)
    expect([step, reads() - before]).toEqual([step, 1])
  }
})

test('the note about a jump names fifty files at most', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  w.disk.diff = Array.from({ length: 60 }, (_, i) => ['M', `src/f${i}.ts`, 1, 1])
  await timeline($, '1')
  const note = (await prompt($)).context?.[0] ?? ''
  expect(note).toContain('M src/f49.ts and 10 more')
  expect(note).not.toContain('src/f50.ts')
})

test('the indexes of sessions that crashed go; this session\'s own and the recent ones stay', async ($, on) => {
  const w = world(on)
  const day = 24 * 60 * 60 * 1000
  w.disk.gitFiles = [
    { name: 'time-machine-s1.index', mtimeMs: 1_000 - 30 * day },         // this session's
    { name: 'time-machine-crashed.index', mtimeMs: 1_000 - 8 * day },     // ended without saying
    { name: 'time-machine-older.index', mtimeMs: 1_000 - 9 * day },
    { name: 'time-machine-other.index', mtimeMs: 1_000 - day },           // another session, maybe running
    { name: 'index', mtimeMs: 0 }                                         // the repository's own
  ]
  await startSession($)
  await timeline($, '99')   // waits for the chain
  expect(w.other.filter(argv => argv[0] === 'rm')).toEqual([
    ['rm', '-f', '/repo/.git/time-machine-crashed.index', '/repo/.git/time-machine-older.index']
  ])
})

// What Codex's review of the PR found

test('no jump while a background agent\'s tool is still writing files', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  // The main turn is over; an agent left running calls a tool that takes a while
  const release = hold(w)
  const writing = $.tool.call({ tool: 'Bash', tool_use_id: 'bg', command: 'npm run build' })
  await w.clock.settle()
  expect((await timeline($, '1')).text).toContain('a tool is still changing files')
  release()
  await writing
  expect((await timeline($, '1')).text).toContain('At #1')
})

test('a jump made before a restart still reaches Claude with the next prompt', async ($, on) => {
  world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  await timeline($, '1')
  // Exit and resume (or a hot reload): the module starts over, the session's record stays
  await startSession($)
  const note = (await prompt($)).context?.[0] ?? ''
  expect(note).toContain('M src/a.ts')
  expect((await prompt($, 'and now?')).context ?? []).toEqual([])
})

// What midudev's review of the PR found

test('a jump while a background agent\'s changes are open keeps them as its own state, not as yours', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  // The main turn is over; a background agent edits
  await $.tool.call({ tool: 'Bash', tool_use_id: 'bg', command: 'npm run build' })
  expect((await timeline($, '1')).text).not.toContain('Your changes are safe')
  await turnOf($, 'third', ['Read'])
  const { states, cursor } = saved(w.store)
  expect(states.map(state => [state.id, state.label, state.parent])).toEqual([
    [1, 'start of the session', null], [2, 'first', 1], [3, 'second', 2], [4, '(outside a turn)', 3]
  ])
  expect(cursor).toBe(1)
})

test('a jump to a state taken on another HEAD says the files went back and HEAD did not', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  expect((await timeline($, '2')).text).not.toContain('HEAD has moved')
  // Claude commits (or checks out a branch), then the person goes back
  w.disk.head = 'h2'
  await turnOf($, 'commit it', ['Bash'])
  const text = (await timeline($, '2')).text
  expect(text).toContain('At #2')
  expect(text).toContain('HEAD has moved since #2')
  // A state taken on this HEAD says nothing
  expect((await timeline($, '4')).text).not.toContain('HEAD has moved')
})

test('a tool that fails after its snapshot was taken shows no snapshot toast', async ($, on) => {
  const w = world(on)
  await startSession($)
  await $.turn.start({ text: 'go', turnId: 'x' })
  const failing = Promise.reject(new Error('the tool failed'))
  failing.catch(() => undefined)
  w.disk.gate = failing
  await $.tool.call({ tool: 'Edit', tool_use_id: 'u1', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' }).catch(() => undefined)
  expect(w.toasts).toEqual([])
})

test('docked, the arrows go one row at a time past the window\'s edges', async ($, on) => {
  const w = world(on)
  await startSession($)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await turnOf($, `turn ${n}`)
  // A window of two rows, #9 and #8
  const ui = await $.ui.mount({ plugin: 'time-machine', surface: 'terminal', component: 'Pane', requestId: 'time-machine',
    props: { ...PANE, placement: 'dock' as const, scroll: { offset: 0, bodyRows: 14 } } })
  const selected = async () => (await ui.find({ key: 'selected' }))?.text
  await focus($, 'row-9')
  await focus($, 'row-8')
  // The ring keeps its place among the elements: down from the last row it would reach undo,
  // fast or not, and each time the next row is chosen and the window moves one row
  await focus($, 'undo')
  await focus($, 'undo')
  expect(await selected()).toContain('#6')
  expect(await ui.find({ key: 'row-7' })).toBeDefined()
  expect(await ui.find({ key: 'row-8' })).toBeUndefined()
  // Up from the first row it would go round to redo: the row above instead
  await focus($, 'row-7')
  await focus($, 'redo')
  expect(await selected()).toContain('#8')
  await focus($, 'redo')
  expect(await selected()).toContain('#9')
  // Above the newest there is no row: the ring goes on round, as the engine moves it
  await focus($, 'redo')
  expect(await selected()).toContain('#9')
  expect(w.landed.at(-1)).toBe('redo')
})

// What the second code review found

const DOCK = { ...PANE, placement: 'dock' as const, scroll: { offset: 0, bodyRows: 14 } }
const mountDock = ($: Engine) => $.ui.mount({ plugin: 'time-machine', surface: 'terminal', component: 'Pane', requestId: 'time-machine', props: DOCK })

test('a failed jump while a background agent\'s turn is open keeps the note of the jump before', async ($, on) => {
  world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  await timeline($, '1')
  await $.tool.call({ tool: 'Bash', tool_use_id: 'bg', command: 'npm run build' })
  expect((await timeline($, '99')).text).toContain('there is no #99')
  expect((await prompt($)).context?.length ?? 0).toBe(1)
})

test('the note compares with the files Claude left, not with what a background agent wrote', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')            // E1
  await turnOf($, 'second')           // E2: Claude left E2
  await timeline($, '1')              // T0
  await $.tool.call({ tool: 'Bash', tool_use_id: 'bg', command: 'npm run build' })   // E3
  await timeline($, '2')              // E1
  w.git.length = 0
  await prompt($)
  const diffs = w.git.filter(argv => argv[0] === 'diff' && argv.includes('--numstat')).map(argv => argv.slice(-2).join('..'))
  expect(diffs).toEqual(['E2..E1'])
})

test('docked, a click on redo from the window\'s last row lands on redo', async ($, on) => {
  const w = world(on)
  await startSession($)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await turnOf($, `turn ${n}`)
  const ui = await mountDock($)
  await focus($, 'row-9')
  await focus($, 'row-8')
  await focus($, 'redo')
  expect((await ui.find({ key: 'selected' }))?.text).toContain('#8')
  expect(w.landed.at(-1)).toBe('redo')
})

test('docked, from the newest row the ring can leave the rows (Shift+Tab onto the engine\'s stops)', async ($, on) => {
  const w = world(on)
  await startSession($)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await turnOf($, `turn ${n}`)
  await mountDock($)
  await focus($, 'row-9')
  await $.ui.focus({ component: 'Pane', requestId: 'time-machine', plugin: 'time-machine', origin: { kind: 'person' } })
  expect(w.landed.at(-1)).toBeUndefined()
  expect(w.landed.length).toBe(2)
})

test('inline, from the newest row a click on redo lands on redo', async ($, on) => {
  const w = world(on)
  await startSession($)
  for (const n of [1, 2, 3]) await turnOf($, `turn ${n}`)
  await pane($)
  await focus($, 'row-4')
  await focus($, 'redo')
  expect(w.landed.at(-1)).toBe('redo')
})

test('a pane drawn on two surfaces keeps each window: the docked one still moves past its edge', async ($, on) => {
  world(on)
  await startSession($)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await turnOf($, `turn ${n}`)
  const dock = await mountDock($)
  await pane($, 'desktop')
  await focus($, 'row-9')
  await focus($, 'row-8')
  await focus($, 'undo')
  expect((await dock.find({ key: 'selected' }))?.text).toContain('#7')
})

test('a background tool whose snapshot failed still blocks a jump while it runs', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  w.disk.broken = true
  const release = hold(w)
  const running = $.tool.call({ tool: 'Bash', tool_use_id: 'bg', command: 'npm run build' })
  await w.clock.settle()
  w.disk.broken = false
  const text = (await timeline($, '1')).text
  release()
  await running
  expect(text).toContain('a tool is still changing files')
})

test('a jump with a background agent\'s turn open reads the tree once', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  await turnOf($, 'second')
  await $.tool.call({ tool: 'Bash', tool_use_id: 'bg', command: 'npm run build' })
  w.git.length = 0
  await timeline($, '1')
  const walks = w.git.filter(argv => argv[0] === 'write-tree').length
  expect(walks).toBe(1)
})

test('an index another session removed is seeded again before the next snapshot', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  const seeds = () => w.git.filter(argv => argv[0] === 'read-tree' && argv.includes(w.disk.head)).length
  const before = seeds()
  await turnOf($, 'second')
  expect(seeds()).toBe(before)
  w.disk.removed.push('/repo/.git/time-machine-s1.index')
  await turnOf($, 'third')
  expect(seeds()).toBeGreaterThan(before)
})

test('after a /clear or a /resume the states of the session before stay as they were', async ($, on) => {
  const w = world(on)
  await startSession($)
  await turnOf($, 'first')
  const before = JSON.stringify(w.store['session:s1'])
  // A jump Claude has not heard of: the new conversation has nothing to hear of it
  await timeline($, 'undo')
  const jumped = w.store['session:s1'] as Saved
  expect(before).toBeDefined()

  for (const [reason, id] of [['clear', 's2'], ['resume', 's3']] as const) {
    await $.session.end({ reason, sessionId: w.session.id, resume: { id: w.session.id } })
    w.session.id = id
    w.git.length = 0
    expect((await prompt($)).context ?? []).toEqual([])
    await turnOf($, `in ${id}`)
    expect(w.store['session:s1']).toEqual(jumped)
    const { states, cursor } = w.store[`session:${id}`] as Saved
    expect(states.map(state => [state.id, state.label])).toEqual([[1, 'start of the session'], [2, `in ${id}`]])
    expect(cursor).toBe(2)
    // Its snapshots have refs of their own, never the ones before
    expect(w.git.filter(argv => argv[0] === 'update-ref').every(argv => argv[2]!.startsWith(`refs/time-machine/${id}/`))).toBe(true)
  }
})

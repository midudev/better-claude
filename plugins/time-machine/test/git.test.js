// The git side against a real git, on throwaway repositories: `bun test`.
import { access, appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, test } from 'bun:test'
import assert from 'node:assert/strict'

import { MoveBlocked, REF_ROOT, changes, forget, keep, locate, move, pin, prune, snapshot, treeOf } from '../src/git.js'

// The person's own git settings (signing, hooks, a file system monitor) stay out of the tests.
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' }

/** Match the engine's $.process.run, including a rejected promise when the program cannot start. */
async function run (argv, init = {}) {
  const child = Bun.spawn(argv, {
    cwd: init.cwd,
    env: { ...process.env, ...GIT_ENV, ...init.env },
    stdin: init.stdin === undefined ? 'ignore' : new Blob([init.stdin]),
    stdout: 'pipe',
    stderr: 'pipe'
  })
  const [exitCode, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
  return { exitCode, stdout, stderr }
}

/** The same, on a machine without `cp` (Windows outside Git Bash). */
const runWithoutCp = (argv, init) => argv[0] === 'cp' ? Promise.reject(new Error('spawn cp ENOENT')) : run(argv, init)

// One repository is made with git, with and without its first commit; each test gets a copy.
const root = await mkdtemp(join(tmpdir(), 'time-machine-'))
afterAll(() => rm(root, { recursive: true, force: true }))
async function makeTemplates () {
  const dir = join(root, 'empty')
  await mkdir(dir)
  await run(['git', 'init', '-q'], { cwd: dir })
  // Configure the throwaway repo in one write. Windows must also keep LF on checkout.
  await Promise.all([
    appendFile(join(dir, '.git', 'config'), '\n[user]\nname = test\nemail = test@localhost\n[core]\nautocrlf = false\n'),
    writeFile(join(dir, '.gitignore'), 'secret.env\n'),
    writeFile(join(dir, 'a.txt'), 'one\n')
  ])
  const committed = join(root, 'committed')
  await cp(dir, committed, { recursive: true })
  await run(['git', 'add', '.'], { cwd: committed })
  await run(['git', 'commit', '-q', '-m', 'first'], { cwd: committed })
  return { empty: dir, committed }
}
const templates = await makeTemplates()

async function repository ({ commit = true } = {}) {
  const dir = await mkdtemp(join(root, 'repo-'))
  await cp(commit ? templates.committed : templates.empty, dir, { recursive: true })
  return { dir, sh: (...argv) => run(['git', ...argv], { cwd: dir }), file: name => join(dir, name) }
}

const exists = path => access(path).then(() => true, () => false)

// Every test owns a separate repository. CI limits concurrency on small runners.
describe.concurrent('Git snapshots', () => {
  test('locate finds the repository, and nothing outside one', async () => {
    const { dir } = await repository()
    const repo = await locate(run, dir, 's')
    assert.ok(repo.gitDir.endsWith('.git'))
    assert.equal(repo.index, `${repo.gitDir}/time-machine-s.index`)
    const outside = await mkdtemp(join(root, 'none-'))
    assert.equal(await locate(run, outside, 's'), null)
  })

  test('a move brings back edits, deletes new files and recreates removed ones', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    await writeFile(file('untracked.txt'), 'kept\n')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'turn 1')

    // The turn: an edit, a new file, a removed untracked file and a removed tracked one
    await writeFile(file('a.txt'), 'two\n')
    await writeFile(file('new.txt'), 'new\n')
    await rm(file('untracked.txt'))
    await rm(file('.gitignore'))

    const safety = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'back')
    const changed = await move(run, repo, safety.tree, before.tree)
    assert.equal(await readFile(file('a.txt'), 'utf8'), 'one\n')
    assert.equal(await exists(file('new.txt')), false)
    assert.equal(await readFile(file('untracked.txt'), 'utf8'), 'kept\n')
    assert.equal(await exists(file('.gitignore')), true)
    assert.deepEqual(changed.map(c => `${c.status} ${c.path}`).sort(),
      ['A .gitignore', 'A untracked.txt', 'D new.txt', 'M a.txt'])

    // The way back is a snapshot too
    await move(run, repo, (await treeOf(run, repo)).tree, safety.tree)
    assert.equal(await readFile(file('a.txt'), 'utf8'), 'two\n')
    assert.equal(await exists(file('new.txt')), true)

    // Nothing of the person's: no new commit on the branch, an empty staging area
    assert.equal((await sh('rev-list', '--count', 'HEAD')).stdout.trim(), '1')
    assert.equal((await sh('diff', '--cached', '--name-only')).stdout.trim(), '')
  })

  test('ignored files are neither kept nor touched', async () => {
    const { dir, file } = await repository()
    const repo = await locate(run, dir, 's')
    await writeFile(file('secret.env'), 'KEY=1\n')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'turn 1')
    await writeFile(file('secret.env'), 'KEY=2\n')
    await move(run, repo, (await treeOf(run, repo)).tree, before.tree)
    assert.equal(await readFile(file('secret.env'), 'utf8'), 'KEY=2\n')
  })

  test('changes counts lines per file', async () => {
    const { dir, file } = await repository()
    const repo = await locate(run, dir, 's')
    const a = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await writeFile(file('a.txt'), 'one\ntwo\nthree\n')
    const b = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'b')
    assert.deepEqual(await changes(run, repo, a.tree, b.tree), [{ path: 'a.txt', status: 'M', added: 2, removed: 0 }])
    assert.deepEqual(await changes(run, repo, a.tree, a.tree), [])
  })

  test('works in a repository with no commit yet, and with no git identity', async () => {
    const { dir, file, sh } = await repository({ commit: false })
    await sh('config', '--unset', 'user.name')
    const repo = await locate(run, dir, 's')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'turn 1')
    await writeFile(file('a.txt'), 'changed\n')
    await move(run, repo, (await treeOf(run, repo)).tree, before.tree)
    assert.equal(await readFile(file('a.txt'), 'utf8'), 'one\n')
  })

  test('prune drops only the old snapshots', async () => {
    const { dir, sh } = await repository()
    const repo = await locate(run, dir, 's')
    await snapshot(run, repo, `${REF_ROOT}/s/1`, 'one')
    const later = Date.now() + 8 * 24 * 60 * 60 * 1000
    assert.equal(await prune(run, repo, Date.now(), 7 * 24 * 60 * 60 * 1000), 0)
    assert.equal(await prune(run, repo, later, 7 * 24 * 60 * 60 * 1000), 1)
    assert.equal((await sh('for-each-ref', REF_ROOT)).stdout.trim(), '')
  })

  test('writing and pruning snapshots never follow symbolic refs outside Time Machine', async () => {
    const { dir, sh } = await repository()
    const repo = await locate(run, dir, 's')
    const ref = `${REF_ROOT}/s/1`
    const target = 'refs/tests/unrelated'
    const head = (await sh('rev-parse', 'HEAD')).stdout.trim()
    await sh('update-ref', target, head)
    await sh('symbolic-ref', ref, target)
    const { commit } = await snapshot(run, repo, ref, 'snapshot')
    assert.equal((await sh('rev-parse', target)).stdout.trim(), head)
    assert.equal((await sh('rev-parse', ref)).stdout.trim(), commit)
    await sh('symbolic-ref', ref, target)
    await prune(run, repo, Date.now() + 10_000, 1)
    assert.equal((await sh('rev-parse', target)).stdout.trim(), head)
  })

  test('cleanup leaves a snapshot another session replaced after the listing', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    const ref = `${REF_ROOT}/s/1`
    await snapshot(run, repo, ref, 'old')
    await writeFile(file('a.txt'), 'new\n')
    const fresh = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'new')
    const replace = async (argv, init) => {
      const result = await run(argv, init)
      if (argv[1] === 'for-each-ref') await pin(run, repo, ref, fresh.commit)
      return result
    }
    // The transaction may abort, but it may never remove the replacement.
    await prune(replace, repo, Date.now() + 10_000, 1).catch(() => undefined)
    assert.equal((await sh('rev-parse', ref)).stdout.trim(), fresh.commit)
  })

  test('paths with spaces and accents, binaries and renames all count', async () => {
    const { dir, file } = await repository()
    const repo = await locate(run, dir, 's')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await mkdir(file('my dir'))
    await writeFile(file('my dir/canción.txt'), 'la\nla\n')
    await writeFile(file('logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2]))
    await writeFile(file('b.txt'), 'one\n')
    await rm(file('a.txt'))   // a.txt "renamed" to b.txt: one removal and one addition
    const after = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'b')
    assert.deepEqual((await changes(run, repo, before.tree, after.tree)).sort((x, y) => x.path.localeCompare(y.path)), [
      { path: 'a.txt', status: 'D', added: 0, removed: 1 },
      { path: 'b.txt', status: 'A', added: 1, removed: 0 },
      { path: 'logo.png', status: 'A', added: null, removed: null },
      { path: 'my dir/canción.txt', status: 'A', added: 2, removed: 0 }
    ])
  })

  test('a jump never overwrites an ignored file: it refuses and says which', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    // config.local.json is snapshotted before it is ignored…
    await writeFile(file('config.local.json'), 'old\n')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    // …then ignored and committed, and given real values
    await rm(file('config.local.json'))
    await writeFile(file('.gitignore'), 'secret.env\nconfig.local.json\n')
    await sh('commit', '-qam', 'ignore it')
    await writeFile(file('config.local.json'), 'precious\n')

    const now = await treeOf(run, repo)
    await assert.rejects(move(run, repo, now.tree, before.tree), error => error instanceof MoveBlocked && error.paths.includes('config.local.json'))
    assert.equal(await readFile(file('config.local.json'), 'utf8'), 'precious\n')
  })

  test('a jump protects ignored paths with different casing on case-insensitive repositories', async () => {
    const { dir, file, sh } = await repository()
    await sh('config', 'core.ignorecase', 'true')
    const repo = await locate(run, dir, 's')
    await writeFile(file('Local.cfg'), 'old\n')
    const before = await treeOf(run, repo)
    await rm(file('Local.cfg'))
    await writeFile(file('.gitignore'), '*.cfg\n')
    await writeFile(file('local.cfg'), 'private\n')
    const now = await treeOf(run, repo)
    await assert.rejects(move(run, repo, now.tree, before.tree), error => error instanceof MoveBlocked && error.paths.includes('local.cfg'))
    assert.equal(await readFile(file('local.cfg'), 'utf8'), 'private\n')
  })

  test('a jump that turns a folder back into a file refuses when the folder holds an ignored file', async () => {
    const { dir, file } = await repository()
    const repo = await locate(run, dir, 's')
    await writeFile(file('config'), 'a file\n')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await rm(file('config'))
    await mkdir(file('config'))
    await writeFile(file('config/settings.json'), '{}\n')
    await writeFile(file('config/secret.env'), 'precious\n')
    const now = await treeOf(run, repo)
    await assert.rejects(move(run, repo, now.tree, before.tree), error => error instanceof MoveBlocked && error.paths.includes('config/secret.env'))
    assert.equal(await readFile(file('config/secret.env'), 'utf8'), 'precious\n')
  })

  test('a jump that brings back a folder refuses when an ignored file has its name, however deep', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    await mkdir(file('out/deep'), { recursive: true })
    await writeFile(file('out/deep/a.txt'), 'kept\n')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await rm(file('out'), { recursive: true })
    await writeFile(file('.gitignore'), 'secret.env\nout\n')
    await sh('commit', '-qam', 'ignore it')
    const now = await treeOf(run, repo)
    const refuses = path => assert.rejects(move(run, repo, now.tree, before.tree), error => error instanceof MoveBlocked && error.paths.includes(path))

    await writeFile(file('out'), 'precious\n')
    await refuses('out')
    // Inside a folder ignored whole, which git lists as one entry
    await rm(file('out'))
    await mkdir(file('out'))
    await writeFile(file('out/deep'), 'precious\n')
    await refuses('out/deep')
    await rm(file('out/deep'))
    await mkdir(file('out/deep'))
    await writeFile(file('out/deep/a.txt'), 'precious\n')
    await refuses('out/deep/a.txt')
    assert.equal(await readFile(file('out/deep/a.txt'), 'utf8'), 'precious\n')

    // Ignored files that are in nobody's way stop nothing
    await rm(file('out/deep/a.txt'))
    await writeFile(file('out/other.txt'), 'mine\n')
    await move(run, repo, now.tree, before.tree)
    assert.equal(await readFile(file('out/deep/a.txt'), 'utf8'), 'kept\n')
    assert.equal(await readFile(file('out/other.txt'), 'utf8'), 'mine\n')
  })

  test('a snapshot checks ignores before staging, and changes takes one process', async () => {
    const { dir, file } = await repository()
    const repo = await locate(run, dir, 's')
    const before = await treeOf(run, repo)
    await writeFile(file('a.txt'), 'two\n')
    const calls = []
    let running = 0
    let steps = 0
    const counting = async (argv, init) => {
      if (running++ === 0) steps++
      calls.push(argv[1])
      try { return await run(argv, init) } finally { running-- }
    }
    const after = await treeOf(counting, repo)
    assert.deepEqual(calls.sort(), ['add', 'ls-files', 'rev-parse', 'write-tree'])
    assert.equal(steps, 3)
    calls.length = 0
    assert.deepEqual(await changes(counting, repo, before.tree, after.tree), [{ path: 'a.txt', status: 'M', added: 1, removed: 1 }])
    assert.deepEqual(calls, ['diff'])
  })

  test('a file that becomes ignored leaves the snapshots: no secret is kept', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    await writeFile(file('.env'), 'KEY=placeholder\n')
    await snapshot(run, repo, `${REF_ROOT}/s/1`, 'before ignoring')
    await writeFile(file('.gitignore'), 'secret.env\n.env\n')
    await writeFile(file('.env'), 'KEY=SECRET\n')
    const after = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'after ignoring')
    const listed = await sh('ls-tree', '--name-only', after.tree)
    assert.equal(listed.stdout.split('\n').includes('.env'), false)
    // Even an unreachable blob would keep the new contents in .git until garbage collection.
    const blob = (await sh('hash-object', '.env')).stdout.trim()
    assert.notEqual((await sh('cat-file', '-e', blob)).exitCode, 0)
    // A tracked file the .gitignore matches is still the repository's: it stays
    await sh('add', '-f', '.env')
    await sh('commit', '-qm', 'track it anyway')
    const tracked = await snapshot(run, repo, `${REF_ROOT}/s/3`, 'tracked')
    assert.equal((await sh('ls-tree', '--name-only', tracked.tree)).stdout.split('\n').includes('.env'), true)
  })

  test('an incomplete HEAD response stops the snapshot before staging', async () => {
    const { dir } = await repository()
    const repo = await locate(run, dir, 's')
    const calls = []
    const incomplete = async (argv, init) => {
      calls.push(argv[1])
      const result = await run(argv, init)
      return argv[1] === 'rev-parse' ? { ...result, isStdoutTruncated: true } : result
    }
    await assert.rejects(treeOf(incomplete, repo), /HEAD/)
    assert.equal(calls.includes('add'), false)
  })

  test('a file ignored before the first commit stays out of Git after an earlier snapshot', async () => {
    const { dir, file, sh } = await repository({ commit: false })
    const repo = await locate(run, dir, 's')
    await writeFile(file(' local.txt'), 'public\n')
    await treeOf(run, repo)
    await writeFile(file('.gitignore'), '*.txt\n')
    await writeFile(file(' local.txt'), 'private\n')
    const { tree } = await treeOf(run, repo)
    assert.equal((await sh('ls-tree', '--name-only', tree)).stdout.trim(), '.gitignore')
    const blob = (await sh('hash-object', ' local.txt')).stdout.trim()
    assert.notEqual((await sh('cat-file', '-e', blob)).exitCode, 0)
  })

  test('a deleted and recreated tracked file still belongs to the project even when ignored', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    await writeFile(file('.gitignore'), '*.txt\n')
    await rm(file('a.txt'))
    await treeOf(run, repo)
    await writeFile(file('a.txt'), 'recreated\n')
    const { tree } = await treeOf(run, repo)
    assert.equal((await sh('show', `${tree}:a.txt`)).stdout, 'recreated\n')
  })

  test('a session that starts in the middle of a merge conflict recovers once it is resolved', async () => {
    const { dir, file, sh } = await repository()
    await sh('checkout', '-qb', 'other')
    await writeFile(file('a.txt'), 'theirs\n')
    await sh('commit', '-qam', 'theirs')
    await sh('checkout', '-q', '-')
    await writeFile(file('a.txt'), 'ours\n')
    await sh('commit', '-qam', 'ours')
    await sh('merge', 'other')   // conflicts: the repository's index has unmerged entries
    const repo = await locate(run, dir, 's')
    await treeOf(run, repo).catch(() => undefined)   // may fail mid-conflict; must not stick

    await writeFile(file('a.txt'), 'both\n')
    await sh('commit', '-qam', 'resolved')
    const snap = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'after the merge')
    assert.equal((await sh('show', `${snap.tree}:a.txt`)).stdout, 'both\n')
  })

  test('without cp, the index starts empty and snapshots still work', async () => {
    const { dir, file } = await repository()
    const repo = await locate(runWithoutCp, dir, 's')
    const before = await snapshot(runWithoutCp, repo, `${REF_ROOT}/s/1`, 'a')
    await writeFile(file('a.txt'), 'two\n')
    await move(runWithoutCp, repo, (await treeOf(runWithoutCp, repo)).tree, before.tree)
    assert.equal(await readFile(file('a.txt'), 'utf8'), 'one\n')
  })

  test('HEAD moving between snapshots (a commit, a checkout) is followed', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await writeFile(file('c.txt'), 'committed\n')
    await sh('add', 'c.txt')
    await sh('commit', '-qm', 'c')
    await sh('checkout', '-qb', 'feature')
    await writeFile(file('c.txt'), 'edited\n')
    const snap = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'b')
    assert.equal((await sh('show', `${snap.tree}:c.txt`)).stdout, 'edited\n')
  })

  test('a linked worktree has its own index: snapshots and moves stay in it', async () => {
    const { dir, file, sh } = await repository()
    const linked = `${dir}-linked`
    await sh('worktree', 'add', '-q', linked)
    const repo = await locate(run, linked, 's')
    assert.notEqual(repo.gitDir, (await locate(run, dir, 's')).gitDir)

    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await writeFile(join(linked, 'a.txt'), 'linked edit\n')
    await move(run, repo, (await treeOf(run, repo)).tree, before.tree)
    assert.equal(await readFile(join(linked, 'a.txt'), 'utf8'), 'one\n')
    assert.equal(await readFile(file('a.txt'), 'utf8'), 'one\n')
  })

  test('two sessions in one repository each keep an index of their own', async () => {
    const { dir, file } = await repository()
    const a = await locate(run, dir, 'a')
    const b = await locate(run, dir, 'b')
    await writeFile(file('a.txt'), 'two\n')
    // At once: with one shared index, one of them would hit index.lock
    const [x, y] = await Promise.all([snapshot(run, a, `${REF_ROOT}/a/1`, 'a'), snapshot(run, b, `${REF_ROOT}/b/1`, 'b')])
    assert.equal(x.tree, y.tree)
    assert.equal(await exists(a.index), true)
    assert.equal(await exists(b.index), true)
  })

  test('pin points a ref at a commit; keep with no HEAD makes a root commit', async () => {
    const { dir, sh } = await repository({ commit: false })
    const repo = await locate(run, dir, 's')
    const { tree, head } = await treeOf(run, repo)
    assert.equal(head, null)
    const commit = await keep(run, repo, { tree, head }, `${REF_ROOT}/s/1`, 'root')
    assert.equal((await sh('rev-list', '--parents', '-n', '1', commit)).stdout.trim(), commit)
    await pin(run, repo, `${REF_ROOT}/s/9`, commit)
    assert.equal((await sh('rev-parse', `${REF_ROOT}/s/9`)).stdout.trim(), commit)
  })

  test('prune drops a thousand old refs in one go', async () => {
    const { dir, sh } = await repository()
    const repo = await locate(run, dir, 's')
    const { commit } = await snapshot(run, repo, `${REF_ROOT}/s/0`, 'one')
    await run(['git', 'update-ref', '--stdin'], { cwd: dir, stdin: Array.from({ length: 1000 }, (_, i) => `create ${REF_ROOT}/s/${i + 1} ${commit}\n`).join('') })
    let calls = 0
    const counting = (argv, init) => { calls++; return run(argv, init) }
    const later = Date.now() + 8 * 24 * 60 * 60 * 1000
    assert.equal(await prune(counting, repo, later, 7 * 24 * 60 * 60 * 1000), 1001)
    assert.ok(calls <= 2, `${calls} git calls`)
    assert.equal((await sh('for-each-ref', REF_ROOT)).stdout.trim(), '')
  })

  test('a listing cut at the engine\'s output limit keeps its whole entries only', async () => {
    const { dir, file } = await repository()
    const repo = await locate(run, dir, 's')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    for (const name of ['one.txt', 'two.txt', 'three.txt']) await writeFile(file(name), 'x\n')
    const after = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'b')
    // The engine keeps the first 4 MiB: here, cut in the middle of the last entry
    const cut = async (argv, init) => {
      const result = await run(argv, init)
      if (argv[1] !== 'diff') return result
      return { ...result, stdout: result.stdout.slice(0, result.stdout.length - 4), isStdoutTruncated: true }
    }
    const listed = await changes(cut, repo, before.tree, after.tree)
    assert.equal(listed.length, 2)
    assert.ok(listed.every(entry => ['one.txt', 'three.txt', 'two.txt'].includes(entry.path)))
  })

  test.skipIf(process.platform === 'win32')('a path with a tab in its name keeps it, and the ignored-file check sees it', async () => {
    const { dir, file, sh } = await repository()
    const repo = await locate(run, dir, 's')
    await writeFile(file('a\tb.txt'), 'old\n')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await rm(file('a\tb.txt'))
    await writeFile(file('.gitignore'), 'secret.env\na?b.txt\n')
    await sh('commit', '-qam', 'ignore it')
    const after = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'b')
    const listed = await changes(run, repo, after.tree, before.tree)
    assert.deepEqual(listed.find(entry => entry.path.startsWith('a')), { path: 'a\tb.txt', status: 'A', added: 1, removed: 0 })

    await writeFile(file('a\tb.txt'), 'precious\n')
    const now = await treeOf(run, repo)
    await assert.rejects(move(run, repo, now.tree, before.tree), error => error instanceof MoveBlocked && error.paths.includes('a\tb.txt'))
    assert.equal(await readFile(file('a\tb.txt'), 'utf8'), 'precious\n')
  })

  test('a move whose list of added files comes back cut refuses, and touches nothing', async () => {
    const { dir, file } = await repository()
    const repo = await locate(run, dir, 's')
    const before = await snapshot(run, repo, `${REF_ROOT}/s/1`, 'a')
    await writeFile(file('a.txt'), 'two\n')
    await writeFile(file('new.txt'), 'new\n')
    const after = await snapshot(run, repo, `${REF_ROOT}/s/2`, 'b')
    await rm(file('new.txt'))
    await writeFile(file('a.txt'), 'one\n')
    // Past 4 MiB the engine cuts the output: here, the listing the check is built from
    const cut = async (argv, init) => {
      const result = await run(argv, init)
      return argv.includes('--diff-filter=A') ? { ...result, isStdoutTruncated: true } : result
    }
    const now = await treeOf(cut, repo)
    await assert.rejects(move(cut, repo, now.tree, after.tree), error => error instanceof MoveBlocked && error.paths.length === 0)
    assert.equal(await readFile(file('a.txt'), 'utf8'), 'one\n')
    assert.equal(await exists(file('new.txt')), false)
    assert.ok(before.tree)
  })
  test('an index another session removed starts over: a tracked file .gitignore matches stays in the snapshots', async () => {
    const { dir, file, sh } = await repository()
    await writeFile(file('x.cfg'), 'tracked\n')
    await sh('add', 'x.cfg')
    await sh('commit', '-q', '-m', 'x')
    await writeFile(file('.gitignore'), 'secret.env\nx.cfg\n')
    await sh('commit', '-q', '-am', 'ignore x')
    const repo = await locate(run, dir, 'idle')
    const first = await treeOf(run, repo)
    assert.equal((await sh('ls-tree', '--name-only', first.tree)).stdout.includes('x.cfg'), true)
    // pruneIndexes in another session: `rm -f` of this one's index, which the mod sees missing
    await rm(repo.index)
    forget(repo.index)
    const second = await treeOf(run, repo)
    assert.equal((await sh('ls-tree', '--name-only', second.tree)).stdout.includes('x.cfg'), true)
  })

  test('without an index of its own nothing runs: the repository\'s staging area stays as it was', async () => {
    const { dir, file, sh } = await repository()
    await writeFile(file('staged.txt'), 'staged\n')
    await sh('add', 'staged.txt')
    await writeFile(file('loose.txt'), 'not staged\n')
    const found = await locate(run, dir, 's')
    const { index, ...withoutIndex } = found
    await treeOf(run, withoutIndex).catch(() => undefined)
    assert.equal((await sh('diff', '--cached', '--name-only')).stdout.trim(), 'staged.txt')
  })

  test('locate gets the working tree and Git directory in a single process', async () => {
    const { dir } = await repository()
    let calls = 0
    const repo = await locate((...args) => { calls++; return run(...args) }, dir, 'fast')
    assert.ok(repo?.top && repo.gitDir.endsWith('/.git'))
    assert.equal(calls, 1)
  })
})

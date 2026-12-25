// The git side of Time Machine: snapshots of the working tree as commits no branch points
// at, and a move of the working tree from one of them to another.
//
// Everything goes through `run(argv, init)`, shaped like `$.process.run`, so the mod hands
// it the engine and the tests hand it a real git on a temporary repository.
//
// - A snapshot stages the whole working tree (tracked, changed and untracked files, not the
//   ignored ones) into an index of its own (`repo.index`, one per session), beside the
//   repository's, so the person's staging area, HEAD and branches are never touched.
// - Each snapshot is a commit kept alive by a ref under refs/time-machine/, not by a
//   branch: `git log` never shows it (`git log --all` does), and `prune` drops the old ones.
// - A move never touches HEAD either: going back past a commit puts the old files back with
//   HEAD where it is, so each snapshot's commit has the HEAD it was taken on as its parent.
// - `move` takes the working tree from one tree to another with `read-tree -m -u`: files the
//   target lacks are removed, files it has are written. The caller snapshots first whatever
//   it wants to keep a way back to. An ignored file is never in a snapshot, so a move that
//   would write over or remove one refuses (MoveBlocked) instead of losing it.

import { displayPath } from './format.js'

export const REF_ROOT = 'refs/time-machine'
// Snapshots are no one's commits: a fixed identity, so a repository without user.name works
const IDENTITY = {
  GIT_AUTHOR_NAME: 'time-machine',
  GIT_AUTHOR_EMAIL: 'time-machine@localhost',
  GIT_COMMITTER_NAME: 'time-machine',
  GIT_COMMITTER_EMAIL: 'time-machine@localhost'
}
const TIMEOUT_MS = 120_000
// Paths handed to one git call as arguments, well under any system's argument limit
const PATHS_PER_CALL = 500
// The HEAD each index was last seeded from: while HEAD stays, the index already holds it, and
// seeding again would only make git hash the changed files again
const seededFrom = new Map()

/**
 * A move refused before it touched a file: it would write over ignored files no snapshot holds
 * (`paths`), or it changes more files than can all be checked (`paths` empty).
 */
export class MoveBlocked extends Error {
  /** @param {string[]} paths @param {string} [why] */
  constructor (paths, why) {
    super(why ?? `it would write over ignored files no snapshot holds (${paths.map(displayPath).join(', ')})`)
    this.name = 'MoveBlocked'
    this.paths = paths
  }
}

async function git (run, argv, init = {}) {
  const result = await run(['git', ...argv], { timeoutMs: TIMEOUT_MS, ...init })
  if (result.exitCode !== 0) {
    const said = (result.stderr || result.stdout || '').trim().split('\n')[0]
    throw new Error(`git ${argv[0]}: ${said || `exit ${result.exitCode}`}`)
  }
  if (result.isStdoutTruncated) throw new Error(`git ${argv[0]}: incomplete output`)
  return result.stdout.replace(/\r?\n$/, '')
}

/**
 * The repository the session works in, or null outside one. An index of its own per session:
 * two sessions in one repository never share a lock.
 */
export async function locate (run, cwd, session) {
  try {
    const paths = await git(run, ['rev-parse', '--show-toplevel', '--absolute-git-dir'], { cwd })
    const lines = paths.split(/\r?\n/)
    // A folder name can itself contain a newline. Only then ask for the two paths separately.
    const [top, gitDir] = lines.length === 2 ? lines : await Promise.all([
      git(run, ['rev-parse', '--show-toplevel'], { cwd }),
      git(run, ['rev-parse', '--absolute-git-dir'], { cwd })
    ])
    return { top, gitDir, index: `${gitDir}/time-machine-${session}.index` }
  } catch {
    return null
  }
}

function indexEnv (repo) {
  // Without an index of its own, git would stage into the person's
  if (!repo.index) throw new Error('time-machine: no index of its own')
  return { ...IDENTITY, GIT_INDEX_FILE: repo.index }
}

/**
 * Forgets that `index` was seeded: another session's clean-up removed it (one left idle longer
 * than the snapshots are kept), and an index started empty would leave out the files HEAD
 * tracks and .gitignore matches. The next snapshot seeds it again.
 */
export function forget (index) {
  seededFrom.delete(index)
}

export function isSeeded (index) {
  return seededFrom.has(index)
}

/** The working tree as a tree object, through Time Machine's own index: `{ tree, head }`. */
export async function treeOf (run, repo) {
  const init = { cwd: repo.top, env: indexEnv(repo) }
  const { index } = repo
  // Check before add. A file saved once is tracked in the private index: if it
  // becomes ignored, even removing it again after add leaves its new blob in Git.
  // Include paths deleted from the index but tracked by HEAD, in case they reappear.
  const seeded = seededFrom.get(index)
  const [head, ignored] = await Promise.all([
    headOf(run, repo),
    // If the old commit is gone or the list is incomplete, start from HEAD too.
    seeded && git(run, ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard', `--with-tree=${seeded}`], init).catch(() => true)
  ])
  if (head === null) {
    await git(run, ['read-tree', '--empty'], init)
    forget(index)
  } else if (head !== seeded || ignored) {
    // Rebuild from the exact commit we checked, keeping stat data for unchanged files.
    // On the first snapshot copy the real index for its stat data where cp is available.
    if (!seeded) await run(['cp', '-n', `${repo.gitDir}/index`, index], { cwd: repo.top }).catch(() => undefined)
    // An index copied mid-merge may have unmerged entries. Retry without the stat data.
    await git(run, ['read-tree', '-m', head], init).catch(() => git(run, ['read-tree', head], init))
    seededFrom.set(index, head)
  }
  await git(run, ['add', '-A', '--', '.'], init)
  return { tree: await git(run, ['write-tree'], init), head }
}

async function headOf (run, repo) {
  const result = await run(['git', 'rev-parse', '-q', '--verify', 'HEAD'], { cwd: repo.top, timeoutMs: TIMEOUT_MS })
  if (result.isStdoutTruncated) throw new Error('time-machine: incomplete HEAD')
  if (result.exitCode === 1) return null
  if (result.exitCode !== 0 || !result.stdout.trim()) throw new Error('time-machine: could not read HEAD')
  return result.stdout.trim()
}

export async function keep (run, repo, { tree, head }, ref, message) {
  const parent = head ? ['-p', head] : []
  const commit = await git(run, ['commit-tree', tree, ...parent, '-m', message], { cwd: repo.top, env: IDENTITY })
  await pin(run, repo, ref, commit)
  return commit
}

export async function snapshot (run, repo, ref, message) {
  const now = await treeOf(run, repo)
  return { tree: now.tree, commit: await keep(run, repo, now, ref, message) }
}

/**
 * A git listing in `-z` form, whole entries only: past the engine's 4 MiB of output the last
 * entry is cut in the middle, so it goes (a change of 50,000 files lists a few less, rather
 * than a path that does not exist).
 */
async function whole (run, repo, argv) {
  const result = await run(['git', ...argv], { cwd: repo.top, timeoutMs: TIMEOUT_MS })
  if (result.exitCode !== 0) throw new Error(`git ${argv[0]}: ${(result.stderr || '').trim().split('\n')[0] || `exit ${result.exitCode}`}`)
  if (!result.isStdoutTruncated) return result.stdout
  return result.stdout.slice(0, result.stdout.lastIndexOf('\0') + 1)
}

/**
 * A git `-z` listing, every entry: one cut at the engine's 4 MiB of output would hide the
 * entries past the cut, so it refuses the move instead (MoveBlocked, with no paths).
 */
async function every (run, repo, argv, env) {
  const result = await run(['git', ...argv], { cwd: repo.top, timeoutMs: TIMEOUT_MS, ...(env && { env }) })
  if (result.exitCode !== 0) throw new Error(`git ${argv[0]}: ${(result.stderr || '').trim().split('\n')[0] || `exit ${result.exitCode}`}`)
  if (result.isStdoutTruncated) throw new MoveBlocked([], 'it changes more files than can all be checked for ignored ones')
  return result.stdout.split('\0').filter(Boolean)
}

/** What changed from tree `a` to tree `b`: `[{ path, status, added, removed }]`. */
export async function changes (run, repo, a, b) {
  if (a === b) return []
  const diff = ['diff', '--no-renames', '-z']
  const both = await run(['git', ...diff, '--raw', '--numstat', a, b], { cwd: repo.top, timeoutMs: TIMEOUT_MS })
  if (both.exitCode !== 0) throw new Error(`git diff: ${(both.stderr || '').trim().split('\n')[0] || `exit ${both.exitCode}`}`)
  const statusOf = new Map()
  let numstat
  if (!both.isStdoutTruncated) {
    // The raw entries come first, each `:<modes> <objects> <status>`, then its path
    const parts = both.stdout.split('\0')
    let at = 0
    for (; parts[at]?.startsWith(':'); at += 2) statusOf.set(parts[at + 1], parts[at].slice(parts[at].lastIndexOf(' ') + 1))
    numstat = parts.slice(at)
  } else {
    // Too long for one listing: each on its own, so the counts are not the part cut off
    const [counts, names] = await Promise.all([whole(run, repo, [...diff, '--numstat', a, b]), whole(run, repo, [...diff, '--name-status', a, b])])
    const parts = names.split('\0')
    for (let i = 0; i + 1 < parts.length; i += 2) statusOf.set(parts[i + 1], parts[i])
    numstat = counts.split('\0')
  }
  return numstat.filter(Boolean).map(line => {
    // `added<TAB>removed<TAB>path`: a path may hold tabs of its own, so only the first two split
    const first = line.indexOf('\t')
    const second = line.indexOf('\t', first + 1)
    const added = line.slice(0, first)
    const removed = line.slice(first + 1, second)
    const path = line.slice(second + 1)
    return {
      path,
      status: statusOf.get(path) ?? 'M',
      // Binary files count as "-" in numstat
      added: added === '-' ? null : Number(added),
      removed: removed === '-' ? null : Number(removed)
    }
  })
}

const FOLDER_END = '/'

/** The folders a path is in, the nearest to the root first. @param {string} path */
function foldersOf (path) {
  const folders = []
  for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) folders.push(path.slice(0, at))
  return folders
}

/**
 * What stands on disk where the files `added` would be written, and no snapshot holds: an ignored
 * file by that name, one inside a folder by that name, or one by the name of a folder it needs.
 * read-tree would remove any of them without a word. Asked of Time Machine's own index, which
 * holds what the last snapshot did: a file staged by the person alone counts too.
 */
async function inTheWay (run, repo, added) {
  const env = indexEnv(repo)
  // A folder with nothing of the snapshot's in it is one entry, `node_modules/`
  const listing = ['ls-files', '-z', '--others', '--directory', '--no-empty-directory']
  const others = await every(run, repo, listing, env)
  if (others.length === 0) return []
  const ignoreCase = await git(run, ['config', '--bool', '--default=false', 'core.ignorecase'], { cwd: repo.top }) === 'true'
  const key = path => ignoreCase ? path.toLowerCase() : path
  const files = new Map(others.filter(path => !path.endsWith(FOLDER_END)).map(path => [key(path), path]))
  const folders = new Set(others.filter(path => path.endsWith(FOLDER_END)).map(path => key(path.slice(0, -1))))
  // Each folder that holds one of them, with the first it holds
  const holding = new Map()
  for (const path of others) for (const folder of foldersOf(path)) if (!holding.has(key(folder))) holding.set(key(folder), path)

  const blocked = new Set()
  // Inside a folder listed as one entry: these have to be asked for by name
  const unsure = []
  for (const path of added) {
    const above = foldersOf(path)
    const conflict = files.get(key(path)) ?? holding.get(key(path)) ?? above.map(folder => files.get(key(folder))).find(Boolean)
    if (conflict !== undefined) blocked.add(conflict)
    else {
      const at = above.findIndex(folder => folders.has(key(folder)))
      if (at !== -1) unsure.push({ path, above: above.slice(at + 1) })
    }
  }
  const ask = async paths => {
    const found = []
    for (let i = 0; i < paths.length; i += PATHS_PER_CALL) {
      const prefix = ignoreCase ? ':(literal,icase)' : ':(literal)'
      found.push(...await every(run, repo, [...listing, '--', ...paths.slice(i, i + PATHS_PER_CALL).map(path => prefix + path)], env))
    }
    return found
  }
  for (const path of await ask(unsure.map(entry => entry.path))) blocked.add(path)
  // A folder it needs is in the way only as a file
  const needed = new Set(unsure.flatMap(entry => entry.above))
  const names = new Set([...needed].map(key))
  for (const path of await ask([...needed])) if (names.has(key(path))) blocked.add(path)
  return [...blocked]
}

/**
 * Takes the working tree from tree `from` to tree `to`, and gives what moved. `from` has to
 * be the tree `treeOf` just gave: Time Machine's index then matches the working tree, and a
 * two-tree merge from it is a fast-forward of the files, removals included.
 */
export async function move (run, repo, from, to) {
  if (from === to) return []
  // Only a file the target adds can land on an ignored one (everything else is in `from`).
  // The check needs every one of them: its own listing, never the summary `changes` may cut
  const added = await every(run, repo, ['diff', '--name-only', '--diff-filter=A', '--no-renames', '-z', from, to])
  if (added.length > 0) {
    const blocked = await inTheWay(run, repo, added)
    if (blocked.length > 0) throw new MoveBlocked(blocked)
  }
  const moved = await changes(run, repo, from, to)
  await git(run, ['read-tree', '-m', '-u', from, to], { cwd: repo.top, env: indexEnv(repo) })
  return moved
}

export async function pin (run, repo, ref, commit) {
  await git(run, ['update-ref', '--no-deref', ref, commit], { cwd: repo.top })
}

/** Drops a snapshot's ref; its commit goes with git's next gc. */
export async function drop (run, repo, ref) {
  await run(['git', 'update-ref', '--no-deref', '-d', ref], { cwd: repo.top })
}

/** Drops every snapshot older than `maxAgeMs`, in one process however many; gives how many went. */
export async function prune (run, repo, now, maxAgeMs) {
  const list = await git(run, ['for-each-ref', '--format=%(refname) %(objectname) %(committerdate:unix) %(symref)', REF_ROOT], { cwd: repo.top })
  const old = list.split('\n').map(line => line.split(' ')).filter(([, , seconds, target]) => !target && seconds && now - Number(seconds) * 1000 > maxAgeMs)
  // Another session may have replaced a ref since the listing. Only delete the commit we saw.
  if (old.length > 0) await git(run, ['update-ref', '--no-deref', '--stdin'], { cwd: repo.top, stdin: old.map(([ref, oid]) => `delete ${ref} ${oid}\n`).join('') })
  return old.length
}

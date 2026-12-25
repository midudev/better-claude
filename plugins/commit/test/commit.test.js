import { expect, onTestFinished, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const command = await Bun.file(join(import.meta.dir, '../commands/commit.md')).text()
const exclude = [':(top,exclude,icase).env*', ':(top,exclude,icase)*/.env*']
const diff = ['diff', '--no-ext-diff', '--no-textconv', '-U1']

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), 'commit-test-'))
  onTestFinished(() => rm(cwd, { force: true, recursive: true }))
  const git = (...args) => {
    const result = Bun.spawnSync(['git', ...args], {
      cwd,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
    })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    return result.stdout.toString()
  }
  git('init', '-q')
  return { git, cwd }
}

test('the prompt omits environment files before and after the first commit', async () => {
  const { cwd, git } = await fixture()
  await mkdir(join(cwd, 'app', '.envfiles'), { recursive: true })
  const hidden = ['.env', '.ENV.test', 'app/.env.local', 'app/.envfiles/settings']
  const write = async (suffix) => {
    for (const file of hidden) await Bun.write(join(cwd, file), 'private-' + suffix)
    await Bun.write(join(cwd, 'app/public.js'), 'public-' + suffix)
  }
  const paths = exclude.map((pattern) => `'${pattern}'`).join(' ')
  const base = `git ${diff.join(' ')}`
  expect(command).toContain(`${base} HEAD -- ${paths} 2>/dev/null || ${base} --cached -- ${paths}`)
  await write('one')
  git('add', '-f', '--', '.')
  const staged = git(...diff, '--cached', '--', ...exclude)
  expect(staged).toContain('public-one')
  expect(staged).not.toContain('private-')
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'initial')
  await write('two')
  const changed = git(...diff, 'HEAD', '--', ...exclude)
  expect(changed).toContain('public-two')
  expect(changed).not.toContain('private-')
})

test('staging one literal filename cannot pick up siblings or parse it as an option', async () => {
  const { cwd, git } = await fixture()
  for (const file of ['item[1].js', 'item1.js', '-name.js']) await Bun.write(join(cwd, file), 'example')
  expect(command).toContain('Bash(git --literal-pathspecs add -- *)')
  expect(command).not.toContain('Bash(git add *)')
  git('--literal-pathspecs', 'add', '--', 'item[1].js', '-name.js')
  expect(git('diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean)).toEqual(['-name.js', 'item[1].js'])
})

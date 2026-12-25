// The line every window's narrations wait in, run by a real `sh`: `node --test`.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { promisify } from 'node:util'

import { QUEUE } from '../hooks/speaker.ts'

const run = promisify(execFile)

describe('the line of narrations', { skip: process.platform === 'win32' && 'Windows waits in a line of its own', concurrency: true }, () => {
  async function line (t) {
    const temp = await mkdtemp(join(tmpdir(), 'narrator-'))
    t.after(() => rm(temp, { recursive: true, force: true }))
    const say = text => run('sh', ['-c', QUEUE, 'narrator-line', 'echo', text], { env: { ...process.env, TMPDIR: temp, NARRATOR_TICKET: String(Date.now()) } })
    return { temp, folder: join(temp, `claude-narrator-queue-${process.getuid()}`), say }
  }

  test('its folder is closed to other users, one left open by an earlier version too, and left empty', async t => {
    const { folder, say } = await line(t)
    await mkdir(folder, { mode: 0o755 })
    assert.equal((await say('hello')).stdout, 'hello\n')
    assert.equal((await stat(folder)).mode & 0o777, 0o700)
    assert.deepEqual(await readdir(folder), [])
  })

  test('a dead speaker leaves its seat to the next narration', async t => {
    const { folder, say } = await line(t)
    await mkdir(folder, { mode: 0o700 })
    await symlink('99999999', join(folder, 'seat'))
    assert.equal((await say('next')).stdout, 'next\n')
    assert.deepEqual(await readdir(folder), [])
  })

  test('a late cleanup cannot evict the speaker that just took an abandoned seat', async t => {
    const { temp, folder } = await line(t)
    await mkdir(folder, { mode: 0o700 })
    await symlink('99999999', join(folder, 'seat'))
    // Another window claims the seat just after our first read and releases it on our first wait.
    const race = `
readlink () {
  command readlink "$1"
  if [ "$1" = seat ] && [ "$(command readlink seat)" = 99999999 ]; then
    rm seat && ln -s ${process.pid} seat
  fi
}
sleep () {
  if [ "$(command readlink seat)" = ${process.pid} ]; then echo waited; rm seat; else command sleep "$@"; fi
}
`
    const { stdout } = await run('sh', ['-c', race + QUEUE, 'narrator-line', 'echo', 'next'], {
      env: { ...process.env, TMPDIR: temp, NARRATOR_TICKET: String(Date.now()) }, timeout: 5000
    })
    assert.equal(stdout, '.\nwaited\nnext\n')
    assert.deepEqual(await readdir(folder), [])
  })

  test('a link by the folder\'s name is not followed: nothing in the folder it leads to is touched', async t => {
    const { temp, folder, say } = await line(t)
    const elsewhere = join(temp, 'elsewhere')
    await mkdir(elsewhere)
    // By its name a ticket whose process is gone, which the line throws away
    await writeFile(join(elsewhere, '1-999999'), 'precious')
    await symlink(elsewhere, folder)
    assert.equal((await say('hello')).stdout, 'hello\n')
    assert.equal(await readFile(join(elsewhere, '1-999999'), 'utf8'), 'precious')
  })
})

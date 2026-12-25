import assert from 'node:assert/strict'
import { describe, test } from 'bun:test'

import { readOnly } from '../src/bash.js'

describe('readOnly', () => {
  test('quoted or escaped writing options still trigger a snapshot', () => {
    for (const command of ['find . "-delete"', "git diff '--output=patch.diff'", 'rg "--pre" tool', 'tree -\\o out.txt', "fd '-Hx' command"]) {
      assert.equal(readOnly(command), false, command)
    }
    assert.equal(readOnly('find . -name "*.ts"'), true)
  })

  test('only complete redirects to /dev/null or a descriptor are harmless', () => {
    for (const command of ['echo hi >/dev/null', 'echo hi 2>&1 | head', 'ls 2>/dev/null&& pwd']) {
      assert.equal(readOnly(command), true, command)
    }
    for (const target of ['/dev/null.txt', '/dev/null_copy', '/dev/null/out', '/dev/null\r', '&1file', '&12']) {
      assert.equal(readOnly('echo hi >' + target), false, target)
    }
    assert.equal(readOnly('echo hi' + ' '.repeat(40000) + '>/dev/null.txt'), false)
  })

  test('only known read-only forms of git reflog skip the snapshot', () => {
    for (const args of ['', 'show HEAD', 'list', 'exists refs/heads/main', '-n 5']) {
      assert.equal(readOnly('git reflog ' + args), true, args)
    }
    for (const args of ['expire --expire=now --all', 'delete HEAD@{0}', 'drop HEAD@{0}', 'write HEAD old new message',
      "'expire' --all", '"delete" HEAD@{0}', '\\drop', "exp'i're --all", '$action --all', '${x:=expire} --all']) {
      assert.equal(readOnly('git reflog ' + args), false, args)
      assert.equal(readOnly('ls && git -C repo reflog ' + args), false, args)
    }
  })

  test('commands that only look, alone or chained', () => {
    for (const command of ['ls', 'cat a.ts | grep x', 'cd src && ls', 'git log --oneline -5', 'git branch --show-current',
      'rg foo -g "*.ts"', 'git for-each-ref refs/heads', 'git -C ../other status', 'git stash list', 'env', 'git diff HEAD~1 && git status', 'git status 2>&1', 'rg foo src 2>/dev/null | head', 'fd -e ts --hidden', 'tree -L 2 src']) {
      assert.equal(readOnly(command), true, command)
    }
  })

  test('anything that can write, or that it does not know, is not: when unsure it snapshots', () => {
    for (const command of ['echo hi > a.txt', 'cat a >> b', 'ls | xargs rm', 'find . -name x -delete', 'find . -exec rm {} +',
      'cat a | tee b', 'echo $(rm -rf x)', 'ls `rm x`', 'npm test', 'git checkout .', 'git branch -D old', 'git stash',
      'ls; rm a', 'sed -i s/a/b/ f', '',
      // Commands that run other commands, or write through an option
      'env rm -rf build', 'env NODE_ENV=production npm run build', 'fd -e tmp -x rm', 'fd -e tmp --exec rm',
      'ls & rm -rf x', 'diff <(rm x) b', 'git diff --output=patch.diff', 'tree -o out.txt', 'find . -fls out.txt',
      'rg --pre ./script.sh foo',
      'fd -Hx rm', 'fd -xrm', 'ls && fd . -tfX rm', 'tree -ao out.txt', 'find . -okdir rm {} +']) {
      assert.equal(readOnly(command), false, command)
    }
  })
})

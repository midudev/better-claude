// Mod tests, run against the engine itself: `claude plugin test .`
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

/** What sits beneath the mod: the prompts that reach Claude and the effort each request asks for. */
function world (on: On, { drop }: { drop?: string } = {}) {
  const prompts: string[] = []
  const efforts: unknown[] = []
  on('prompt.submit', ($, e) => {
    prompts.push(e.text)
    return drop === undefined ? { text: e.text } : { drop }
  })
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('turn.step', async function* ($, e) {
    efforts.push(e.effort)
    yield* [] // A complete response with no streaming deltas.
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [] } as never
  })
  return { prompts, efforts }
}

const step = async ($: Engine, effort?: 'low' | 'high' | 'max') => {
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-sonnet-5-5', effort, messageCount: 1 })) void _
}

test('a prompt that starts with + is sent without the mark and thinks at max effort', async ($, on) => {
  const w = world(on)
  await $.prompt.submit({ wait: false, origin: { kind: 'composer' }, text: '+plan the refactor' })
  await step($, 'low')
  expect(w.prompts).toEqual(['plan the refactor'])
  expect(w.efforts).toEqual(['max'])
})

test('a prompt without the mark keeps the session effort', async ($, on) => {
  const w = world(on)
  await $.prompt.submit({ wait: false, origin: { kind: 'composer' }, text: 'plan the refactor' })
  await step($, 'low')
  expect(w.efforts).toEqual(['low'])
})

test('a model without an effort setting is left alone', async ($, on) => {
  const w = world(on)
  await $.prompt.submit({ wait: false, origin: { kind: 'composer' }, text: '+plan the refactor' })
  await step($)
  expect(w.efforts).toEqual([undefined])
})

test('a marked request already at maximum effort keeps it', async ($, on) => {
  const w = world(on)
  await $.prompt.submit({ wait: false, origin: { kind: 'composer' }, text: '+plan' })
  await step($, 'max')
  expect(w.efforts).toEqual(['max'])
})

const submit = ($: Engine, text: string, turnId?: string) => $.prompt.submit({ wait: false, origin: { kind: 'composer' }, text, turnId } as never)
const complete = ($: Engine, agentId?: string) => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer', agentId } as never)

test('the turn goes on at max effort after a subagent ends, or a prompt without the mark is typed over it', async ($, on) => {
  const w = world(on)
  await submit($, '+plan the refactor')
  await complete($, 'agent-1')
  await step($, 'low')
  await submit($, 'and the tests', 't1')
  await step($, 'low')
  expect(w.efforts).toEqual(['max', 'max'])
  await complete($)
  await step($, 'low')
  expect(w.efforts.at(-1)).toBe('low')
})

test('a marked prompt that was dropped leaves the next turn alone', async ($, on) => {
  const w = world(on, { drop: 'not now' })
  await submit($, '+plan the refactor')
  await step($, 'low')
  expect(w.efforts).toEqual(['low'])
})

test('a dropped mid-turn prompt cannot change the ongoing effort', async ($, on) => {
  const w = world(on, { drop: 'not now' })
  await submit($, '+more tests', 't1')
  await step($, 'low')
  expect(w.efforts).toEqual(['low'])
})

test('changing conversation ends a marked turn even without turn.complete', async ($, on) => {
  const w = world(on)
  await submit($, '+plan')
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await step($, 'low')
  expect(w.efforts).toEqual(['low'])
})

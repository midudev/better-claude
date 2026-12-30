// Mod tests, run against the engine itself: `claude plugin test .`
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Plugin } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'

const NOW = Date.parse('2026-10-12T10:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()
const HOUR = 3_600_000
const LIMITS: SessionRateLimit[] = [
  { kind: 'five_hour', percentUsed: 58, resetsAt: at(2 * HOUR + 10 * 60_000) },
  { kind: 'seven_day', percentUsed: 23.5, resetsAt: at(76 * HOUR) }
]

/** Everything beneath the mod: the clock, the store, the session's usage and what the engine draws. */
function world (on: On, rateLimits: SessionRateLimit[] = LIMITS, cost?: { usd: number }) {
  const clock = mock.clock(on, { now: NOW })
  const store: Record<string, unknown> = {}
  const reads: { pending?: Promise<void> } = {}
  on('store.get', async ($, e) => {
    const value = store[e.key]
    if (e.key === 'limits' && reads.pending) await reads.pending
    return { value }
  })
  on('store.set', ($, e) => {
    store[e.key] = JSON.parse(JSON.stringify(e.value))
    return { value: undefined }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('classic.SessionStart', () => ({}))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits, cost } as never }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  // The engine's own node, as core answers it; with mode labels, a Box the tests find.
  on('ui.render', ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    if ('hint' in e.props) return <Text>{e.props.hint}</Text>
    return 'modes' in e.props && e.props.modes.length > 0 ? <Box key="engine" /> : ({ type: 'engine', ref: 0 } as const)
  })
  // The conversation a /clear starts holds none of the last one's values, until the mod writes them again.
  let isCleared = false
  on('state.get', { plugin: 'sub-meter', key: 'limits' }, async ($, e, next) => {
    const answer = await next(e)
    if (!isCleared || answer.value === undefined) return answer
    return { value: { ...answer.value, value: undefined } }
  })
  on('state.set', { plugin: 'sub-meter', key: 'limits' }, ($, e, next) => {
    isCleared = false
    return next(e)
  })
  /** A /clear: the session ends, the next conversation starts empty, and SessionStart says so. */
  async function clear ($: Engine) {
    await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
    isCleared = true
    await $.classic.SessionStart({ source: 'clear' })
  }
  return { clock, store, clear, reads }
}

// The built-in that runs first and sends classic.SessionStart on past every plugin a person installs.
const SEC_DEFAULT: Plugin = {
  name: 'sec-default',
  tier: 'prepend',
  register (on) {
    on('classic.SessionStart', ($, e, next) => next.to(e, 'builtin'))
  }
}

const startSession = ($: Engine) => $.session.start({ cwd: '/project', surface: 'terminal', isInteractive: true })
const footer = ($: Engine, modes: string[] = [], columns?: number) =>
  $.ui.mount({ plugin: 'sub-meter', surface: 'terminal', component: 'SessionMode', props: { modes }, viewport: columns === undefined ? undefined : { columns, rows: 30 } })
const hint = ($: Engine, text: string) =>
  $.ui.mount({ plugin: 'sub-meter', surface: 'terminal', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: text } })

test('shows the 5-hour window first, as a bar with the time until it resets', async ($, on) => {
  world(on)
  await startSession($)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: '5h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' ━━━━━━' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '────' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 58%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' ↻ 2h 10m' })).toBeDefined()
})

test('takes turns with the weekly window', async ($, on) => {
  const w = world(on)
  await startSession($)
  await w.clock.advance(8000)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: 'week' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 24%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' ↻ 3d 4h' })).toBeDefined()
})

test('the default rotation redraws the countdown without subscribing to a second tick', async ($, on) => {
  const w = world(on)
  let ticks = 0
  on('state.get', { plugin: 'sub-meter', key: 'tick' }, ($, e, next) => {
    ticks++
    return next(e)
  })
  await startSession($)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: ' ↻ 2h 10m' })).toBeDefined()
  await w.clock.advance(32_000)
  expect(await ui.find({ type: 'Text', text: ' ↻ 2h 9m' })).toBeDefined()
  expect(ticks).toBe(0)
})

test('a single window starts counting down when a reset time arrives', async ($, on) => {
  const w = world(on, [{ kind: 'five_hour', percentUsed: 58 }])
  await startSession($)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: /↻/ })).toBeUndefined()
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [LIMITS[0]!], changed: ['rateLimits'] })
  expect(await ui.find({ type: 'Text', text: ' ↻ 2h 10m' })).toBeDefined()
  await w.clock.advance(32_000)
  expect(await ui.find({ type: 'Text', text: ' ↻ 2h 9m' })).toBeDefined()
})

test('takes turns as often as rotateSeconds says', { options: { rotateSeconds: 30 } }, async ($, on) => {
  const w = world(on)
  await startSession($)
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: '5h' })).toBeDefined()
  await w.clock.advance(22_000)
  expect(await (await footer($)).find({ type: 'Text', text: 'week' })).toBeDefined()
})

test('both shows the two windows side by side', { options: { display: 'both' } }, async ($, on) => {
  world(on)
  await startSession($)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: '5h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '  |  ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'week' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 24%' })).toBeDefined()
})

test('session keeps only the 5-hour window', { options: { display: 'session' } }, async ($, on) => {
  const w = world(on)
  await startSession($)
  await w.clock.advance(30_000)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: '5h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'week' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '  |  ' })).toBeUndefined()
})

test('week keeps only the weekly window', { options: { display: 'week' } }, async ($, on) => {
  const w = world(on)
  await startSession($)
  await w.clock.advance(30_000)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: 'week' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '5h' })).toBeUndefined()
})

test('a chosen window the subscription does not report falls back to the one there is', { options: { display: 'session' } }, async ($, on) => {
  world(on, [LIMITS[1]!])
  await startSession($)
  expect(await (await footer($)).find({ type: 'Text', text: 'week' })).toBeDefined()
})

test('an unknown display takes turns, as the default does', { options: { display: 'nonsense' } }, async ($, on) => {
  const w = world(on)
  await startSession($)
  expect(await (await footer($)).find({ type: 'Text', text: '5h' })).toBeDefined()
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: 'week' })).toBeDefined()
})

test('skips malformed saved windows and ignores unusable reset times', async ($, on) => {
  const w = world(on, [])
  w.store.limits = [null, { kind: 'seven_day', percentUsed: 'unknown' }, { ...LIMITS[0], resetsAt: 'missing' }]
  await startSession($)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: ' 58%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /NaN/ })).toBeUndefined()
  w.store.at = NOW + 1000
  w.store.limits = [{ kind: 'five_hour' }]
  await w.clock.advance(8000)
  expect(await ui.find({ type: 'Text', text: ' 58%' })).toBeDefined()
})

test('a late read of the shared store cannot replace a newer measurement', async ($, on) => {
  const w = world(on, [LIMITS[0]!])
  await startSession($)
  w.store.at = NOW + 1000
  w.store.limits = [{ ...LIMITS[0], percentUsed: 71 }]
  let release = () => {}
  w.reads.pending = new Promise(resolve => { release = () => resolve() })
  await w.clock.advance(8000)
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [{ ...LIMITS[0]!, percentUsed: 91 }], changed: ['rateLimits'] })
  release()
  await w.clock.settle()
  expect(await (await footer($)).find({ type: 'Text', text: ' 91%' })).toBeDefined()
})

test('adopts a newer reading another session left in the shared store', { options: { display: 'session' } }, async ($, on) => {
  const w = world(on)
  await startSession($)
  expect(await (await footer($)).find({ type: 'Text', text: ' 58%' })).toBeDefined()
  w.store.limits = [{ ...LIMITS[0], percentUsed: 91 }, LIMITS[1]]
  w.store.at = NOW + 1000
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: ' 91%' })).toBeDefined()
})

test('ignores a reading in the shared store that is older than its own', { options: { display: 'session' } }, async ($, on) => {
  const w = world(on)
  await startSession($)
  w.store.limits = [{ ...LIMITS[0], percentUsed: 10 }, LIMITS[1]]
  w.store.at = NOW - 1000
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: ' 58%' })).toBeDefined()
})

test('after a /clear the meter is drawn again and keeps taking turns', { plugins: [SEC_DEFAULT] }, async ($, on) => {
  const w = world(on)
  await startSession($)
  await w.clear($)
  expect(await (await footer($)).find({ type: 'Text', text: '5h' })).toBeDefined()
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: 'week' })).toBeDefined()
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: '5h' })).toBeDefined()
})

test('after a /clear it still adopts the readings of other sessions', { plugins: [SEC_DEFAULT], options: { display: 'session' } }, async ($, on) => {
  const w = world(on)
  await startSession($)
  await w.clear($)
  w.store.limits = [{ ...LIMITS[0], percentUsed: 91 }, LIMITS[1]]
  w.store.at = NOW + 1000
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: ' 91%' })).toBeDefined()
})

test('a session that really ends stops its timers', async ($, on) => {
  const w = world(on)
  await startSession($)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: '5h' })).toBeDefined()
})

test('alone, with no mode labels, the meter ends the footer', async ($, on) => {
  world(on)
  await startSession($)
  const ui = await footer($)
  expect((await ui.findAll({ type: 'Text' })).at(-1)?.text).toBe(' ↻ 2h 10m')
})

test("keeps the engine's mode labels after the meter", async ($, on) => {
  world(on)
  await startSession($)
  const ui = await footer($, ['focus'])
  const row = await ui.drawn()
  expect('children' in row && row.children?.at(-1)).toMatchObject({ props: { key: 'engine' } })
  expect((await ui.findAll({ type: 'Text' })).map(text => text.text)).toEqual(['5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m', ' · '])
})

test("keeps another plugin's drawing there after the meter, so it stays last", async ($, on) => {
  // Beneath the meter: another plugin's switch, where the engine has no labels to draw.
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{'⏵ narrator on'}</Text>
  })
  world(on)
  await startSession($)
  const ui = await footer($)
  expect((await ui.findAll({ type: 'Text' })).map(text => text.text).slice(-3)).toEqual([' ↻ 2h 10m', ' · ', '⏵ narrator on'])
})

test('off a subscription the engine draws its own footer', async ($, on) => {
  world(on, [])
  await startSession($)
  const ui = await footer($, ['focus'])
  expect(await ui.find({ key: 'engine' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '5h' })).toBeUndefined()
})

test('a new measurement shows at once and is kept for the next session', async ($, on) => {
  const w = world(on, [])
  await startSession($)
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [{ ...LIMITS[0], percentUsed: 91 }], changed: ['rateLimits'] } as never)
  const ui = await footer($)
  const used = await ui.find({ type: 'Text', text: ' ━━━━━━━━━' })
  expect(used?.props.color).toBe('error')
  expect(w.store.limits).toEqual([{ ...LIMITS[0], percentUsed: 91 }])
})

test('a window past its reset shows as empty', async ($, on) => {
  const w = world(on, [{ kind: 'five_hour', percentUsed: 58, resetsAt: at(10_000) }])
  await startSession($)
  await w.clock.set(NOW + 16_000)
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: ' 0%' })).toBeDefined()
})

test('drops the cycle hint from the line after the mode', async ($, on) => {
  world(on)
  const ui = await hint($, '(shift+tab to cycle) · ← for agents')
  expect(await ui.find({ type: 'Text', text: '← for agents' })).toBeDefined()
})

test('keeps what is around the cycle hint, without empty parts', { options: { hideInterruptHint: false } }, async ($, on) => {
  world(on)
  const ui = await hint($, 'esc to interrupt (shift+tab to cycle) ·  · ctrl+t to hide tasks')
  expect(await ui.find({ type: 'Text', text: 'esc to interrupt · ctrl+t to hide tasks' })).toBeDefined()
})

test('drops "esc to interrupt" while Claude works', async ($, on) => {
  world(on)
  const ui = await hint($, 'esc to interrupt (shift+tab to cycle) ·  · ctrl+t to hide tasks')
  expect(await ui.find({ type: 'Text', text: 'ctrl+t to hide tasks' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /esc to interrupt/ })).toBeUndefined()
})

test('keeps the hints when told to', { options: { hideCycleHint: false, hideInterruptHint: false } }, async ($, on) => {
  world(on)
  const ui = await hint($, 'esc to interrupt (shift+tab to cycle)')
  expect(await ui.find({ type: 'Text', text: 'esc to interrupt (shift+tab to cycle)' })).toBeDefined()
})

test('leaves every other hint as it is', async ($, on) => {
  world(on)
  const ui = await hint($, '? for shortcuts')
  expect(await ui.find({ type: 'Text', text: '? for shortcuts' })).toBeDefined()
})

// The footer's row at 56 columns leaves the meter its 26: 4 of padding, 2 between, 20 for the mode
// label, and 4 for a plugin that may wrap it.
const texts = async (ui: { findAll: (query: { type: 'Text' }) => Promise<{ text?: string }[]> }) => (await ui.findAll({ type: 'Text' })).map(text => text.text)

test('where the row is short the meter gives up its bar, then the reset time, then itself', async ($, on) => {
  world(on)
  await startSession($)
  expect(await texts(await footer($, [], 56))).toEqual(['5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m'])
  expect(await texts(await footer($, [], 55))).toEqual(['5h', ' 58%', ' ↻ 2h 10m'])
  expect(await texts(await footer($, [], 44))).toEqual(['5h', ' 58%'])
  const none = await footer($, [], 35)
  expect(await none.find({ type: 'Text', text: '5h' })).toBeUndefined()
})

test('the hint beside the mode label takes its room from the meter', async ($, on) => {
  world(on)
  await startSession($)
  await hint($, '? for shortcuts')
  expect(await texts(await footer($, [], 72))).toEqual(['5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m'])
  expect(await texts(await footer($, [], 71))).toEqual(['5h', ' 58%', ' ↻ 2h 10m'])
})

test("another plugin's switch beneath keeps its room: the meter shrinks first", { plugins: [{
  name: 'switch',
  register (on) {
    on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
      await next(e)
      const { Text } = $.ui.resolve(e)
      return <Text>{'⏵ narrator on'}</Text>
    })
  }
}] }, async ($, on) => {
  world(on)
  await startSession($)
  expect(await texts(await footer($, [], 68))).toEqual(['5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m', ' · ', '⏵ narrator on'])
  expect(await texts(await footer($, [], 67))).toEqual(['5h', ' 58%', ' ↻ 2h 10m', ' · ', '⏵ narrator on'])
  expect(await texts(await footer($, [], 47))).toEqual(['⏵ narrator on'])
})

test('what a switch beneath gives up is not taken back: the meter only shrinks as the row does', { plugins: [{
  name: 'switch',
  register (on) {
    on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
      await next(e)
      const { Text } = $.ui.resolve(e)
      return <Text>{'⏵'}</Text>
    })
  }
}] }, async ($, on) => {
  world(on)
  await startSession($)
  expect(await texts(await footer($, [], 54))).toEqual(['5h', ' 58%', ' ↻ 2h 10m', ' · ', '⏵'])
  expect(await texts(await footer($, [], 53))).toEqual(['5h', ' 58%', ' · ', '⏵'])
  expect(await texts(await footer($, [], 36))).toEqual(['5h', ' 58%', ' · ', '⏵'])
  expect(await texts(await footer($, [], 35))).toEqual(['⏵'])
})

test('on the desktop, which shows the usage itself, the engine draws its own footer', async ($, on) => {
  world(on)
  await startSession($)
  const ui = await $.ui.mount({ plugin: 'sub-meter', surface: 'desktop', component: 'SessionMode', props: { modes: ['focus'] } })
  expect(await ui.find({ key: 'engine' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '5h' })).toBeUndefined()
})

test('on the desktop the hint line stays as it is', async ($, on) => {
  world(on)
  const ui = await $.ui.mount({ plugin: 'sub-meter', surface: 'desktop', component: 'PromptHint', props: { isDraft: false, isWorking: true, hint: 'esc to interrupt' } })
  expect(await ui.find({ type: 'Text', text: 'esc to interrupt' })).toBeDefined()
})

test('a context-only measurement leaves the newer subscription reading in the store', async ($, on) => {
  const w = world(on)
  await startSession($)
  w.store.limits = [{ ...LIMITS[0], percentUsed: 91 }]
  w.store.at = NOW + 1000
  await w.clock.advance(2000)
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['context'] })
  expect(w.store.at).toBe(NOW + 1000)
  await w.clock.advance(6000)
  expect(await (await footer($)).find({ type: 'Text', text: ' 91%' })).toBeDefined()
})

const bar = async ($: Engine) => (await texts(await footer($))).slice(1, -2).join('')

test('by default there is no time mark', { options: { display: 'session' } }, async ($, on) => {
  world(on, [{ kind: 'five_hour', percentUsed: 58, resetsAt: at(HOUR) }])
  await startSession($)
  expect(await bar($)).toBe(' ━━━━━━────')
  expect(await (await footer($)).find({ type: 'Text', text: '┃' })).toBeUndefined()
})

test('showTimeMark draws a vertical mark over the bar at how much of the window has gone by', { options: { display: 'session', showTimeMark: true } }, async ($, on) => {
  world(on, [{ kind: 'five_hour', percentUsed: 58, resetsAt: at(HOUR) }])
  await startSession($)
  expect(await bar($)).toBe(' ━━━━━━─┃──')
  const mark = await (await footer($)).find({ type: 'Text', text: '┃' })
  expect(mark?.props.bold).toBe(true)
})

test('the mark is drawn over the used cells when usage runs ahead of the time, and the bar stays in its color', { options: { display: 'session', showTimeMark: true } }, async ($, on) => {
  world(on, [{ kind: 'five_hour', percentUsed: 80, resetsAt: at(4 * HOUR) }])
  await startSession($)
  expect(await bar($)).toBe(' ━┃━━━━━━──')
  const ui = await footer($)
  expect((await ui.find({ type: 'Text', text: ' ━' }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: '━━━━━━' }))?.props.color).toBe('warning')
})

test('the weekly mark measures seven days', { options: { display: 'week', showTimeMark: true } }, async ($, on) => {
  world(on, [{ kind: 'seven_day', percentUsed: 20, resetsAt: at(84 * HOUR) }])
  await startSession($)
  expect(await bar($)).toBe(' ━━──┃─────')
})

test('the mark moves as time goes by', { options: { display: 'session', showTimeMark: true } }, async ($, on) => {
  const w = world(on, [{ kind: 'five_hour', percentUsed: 0, resetsAt: at(4 * HOUR) }])
  await startSession($)
  expect(await bar($)).toBe(' ─┃────────')
  await w.clock.set(NOW + HOUR / 2)
  expect(await bar($)).toBe(' ──┃───────')
})

test('the mark stays within the bar at both ends of the window', { options: { display: 'session', showTimeMark: true } }, async ($, on) => {
  world(on, [{ kind: 'five_hour', percentUsed: 0, resetsAt: at(5 * HOUR) }])
  await startSession($)
  expect(await bar($)).toBe(' ┃─────────')
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [{ kind: 'five_hour', percentUsed: 0, resetsAt: at(60_000) }], changed: ['rateLimits'] } as never)
  expect(await bar($)).toBe(' ─────────┃')
})

test('without a reset time, or past it, there is no mark', { options: { display: 'session', showTimeMark: true } }, async ($, on) => {
  const w = world(on, [{ kind: 'five_hour', percentUsed: 58, resetsAt: at(10_000) }])
  await startSession($)
  await w.clock.set(NOW + 16_000)
  expect(await texts(await footer($))).toEqual(['5h', ' ──────────', ' 0%'])
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [{ kind: 'five_hour', percentUsed: 58 }], changed: ['rateLimits'] } as never)
  expect(await texts(await footer($))).toEqual(['5h', ' ━━━━━━', '────', ' 58%'])
})

test('the mark keeps the bar its width: the meter gives it up where it did without', { options: { showTimeMark: true } }, async ($, on) => {
  world(on)
  await startSession($)
  expect(await texts(await footer($, [], 56))).toEqual(['5h', ' ━━━━━', '┃', '────', ' 58%', ' ↻ 2h 10m'])
  expect(await texts(await footer($, [], 55))).toEqual(['5h', ' 58%', ' ↻ 2h 10m'])
})

test('after a /resume, which no session.start follows, the meter keeps moving', async ($, on) => {
  const w = world(on)
  await startSession($)
  await $.session.end({ reason: 'resume', sessionId: 's1', resume: { id: 's1' } })
  await w.clock.advance(8000)
  expect(await (await footer($)).find({ type: 'Text', text: 'week' })).toBeDefined()
})

test('shows what the session has cost, before the windows', async ($, on) => {
  world(on, LIMITS, { usd: 0.42 })
  await startSession($)
  expect(await texts(await footer($))).toEqual(['$0.42', '  |  ', '5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m'])
})

test('a measurement that grew the cost shows it, and does not store it', async ($, on) => {
  const w = world(on, LIMITS, { usd: 0.42 })
  await startSession($)
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, cost: { usd: 12.3 }, changed: ['cost'] } as never)
  expect(await (await footer($)).find({ type: 'Text', text: '$12.30' })).toBeDefined()
  expect(JSON.stringify(w.store)).not.toContain('12.3')
})

test('writes the cost by its size', async ($, on) => {
  world(on, LIMITS, { usd: 0.004 })
  await startSession($)
  expect(await (await footer($)).find({ type: 'Text', text: '<$0.01' })).toBeDefined()
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, cost: { usd: 123.4 }, changed: ['cost'] } as never)
  expect(await (await footer($)).find({ type: 'Text', text: '$123' })).toBeDefined()
})

test('showCost: false leaves the cost out', { options: { showCost: false } }, async ($, on) => {
  world(on, LIMITS, { usd: 0.42 })
  await startSession($)
  expect(await texts(await footer($))).toEqual(['5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m'])
})

test('off a subscription the cost is shown alone', async ($, on) => {
  world(on, [], { usd: 0.42 })
  await startSession($)
  expect(await texts(await footer($, ['focus']))).toEqual(['$0.42', ' · '])
})

test('with neither limits nor cost the engine draws its own footer', async ($, on) => {
  world(on, [])
  await startSession($)
  expect(await (await footer($, ['focus'])).find({ key: 'engine' })).toBeDefined()
  expect(await texts(await footer($, ['focus']))).toEqual([])
})

test('where the row is short the cost goes first, then the rest as before', async ($, on) => {
  world(on, LIMITS, { usd: 0.42 })
  await startSession($)
  expect(await texts(await footer($, [], 66))).toEqual(['$0.42', '  |  ', '5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m'])
  expect(await texts(await footer($, [], 65))).toEqual(['5h', ' ━━━━━━', '────', ' 58%', ' ↻ 2h 10m'])
  expect(await texts(await footer($, [], 55))).toEqual(['5h', ' 58%', ' ↻ 2h 10m'])
  expect(await texts(await footer($, [], 44))).toEqual(['5h', ' 58%'])
})

test('shows the cost and the time mark together', { options: { display: 'session', showTimeMark: true } }, async ($, on) => {
  world(on, [{ kind: 'five_hour', percentUsed: 58, resetsAt: at(HOUR) }], { usd: 0.42 })
  await startSession($)
  expect(await texts(await footer($))).toEqual(['$0.42', '  |  ', '5h', ' ━━━━━━', '─', '┃', '──', ' 58%', ' ↻ 1h 0m'])
})

test('on the desktop the cost and the meter stay out', async ($, on) => {
  world(on, LIMITS, { usd: 0.42 })
  await startSession($)
  const ui = await $.ui.mount({ plugin: 'sub-meter', surface: 'desktop', component: 'SessionMode', props: { modes: ['focus'] } })
  expect(await ui.find({ key: 'engine' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '$0.42' })).toBeUndefined()
})

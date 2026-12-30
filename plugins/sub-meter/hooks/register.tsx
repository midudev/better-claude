import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderNode, RenderViewport, SessionRateLimit } from 'claude-code'

import type { Limit } from '../types'

const limits = atom({ plugin: 'sub-meter', key: 'limits' } as const, [] as Limit[])
const view = atom({ plugin: 'sub-meter', key: 'view' } as const, 0) // which window the rotating meter shows
const tick = atom({ plugin: 'sub-meter', key: 'tick' } as const, 0) // redraws the countdown
const cost = atom({ plugin: 'sub-meter', key: 'cost' } as const, null as number | null) // what this session has cost, in dollars

const WINDOWS = ['five_hour', 'seven_day']
const LABELS: Record<string, string> = { five_hour: '5h', seven_day: 'week' }
const ROTATE_SECONDS = 8
const TICK_MS = 8000
const DISPLAYS = ['rotate', 'both', 'session', 'week']
const WINDOW_OF: Record<string, string> = { session: 'five_hour', week: 'seven_day' }
const CELLS = 10
const HOUR_MS = 3_600_000
const WINDOW_MS: Record<string, number> = { five_hour: 5 * HOUR_MS, seven_day: 7 * 24 * HOUR_MS }
const CYCLE_HINT = /\s*\([^()]+ to cycle\)/
const INTERRUPT_HINT = /\s*esc to interrupt/
// The terminal footer's row: two columns of padding at each end, the mode label at the left
// (`⏵⏵ accept edits on ·`, the longest but bypass's) and the hint after it, two columns at least
// between that and what is drawn here.
const FOOTER_PADDING = 4
const FOOTER_GAP = 2
const MODE_LABEL = 20
const SEPARATOR = ' · '
const BETWEEN = '  |  '
// Room left, when nothing of another plugin is beneath, for one that may wrap the meter and draw
// after it: Narrator's narrowest switch (`⏵`) and its separator.
const AROUND = 1 + SEPARATOR.length
// The least another plugin's drawing beneath counts for when the meter weighs its bar and reset time
// (Narrator's `⏵ narrator`): what that plugin gives up where the row is short is not taken back for
// them, so the meter only shrinks as the row does.
const BENEATH_FLOOR = 10

// The hint as last drawn on the terminal, in columns.
let hintWidth = 0
let lastHint = ''
let lastTidied = ''
// The reading this process last took or adopted: what the meter draws while a /clear's new conversation holds none.
let reading: Limit[] = []
let tickTimer: { cancel: () => void } | undefined
let rotateTimer: { cancel: () => void } | undefined

/** The subscription windows the meter shows, in order. A saved reading may be incomplete. */
const windowsOf = (rateLimits: readonly SessionRateLimit[]): Limit[] =>
  WINDOWS.flatMap(kind => {
    const found = rateLimits.find(limit => limit?.kind === kind && Number.isFinite(limit.percentUsed))
    if (!found) return []
    const resetsAt = typeof found.resetsAt === 'string' && Number.isFinite(Date.parse(found.resetsAt)) ? found.resetsAt : undefined
    return [{ kind, percentUsed: found.percentUsed, resetsAt }]
  })

/** Whether a drawing beneath shows nothing: no text, no control (the engine's own node draws `modes`, counted apart). */
function isBlank (node: RenderNode | undefined): boolean {
  if (node === undefined || node === null) return true
  if (typeof node === 'string') return node.trim() === ''
  if (node.type === 'engine') return true
  return (node.type === 'Box' || node.type === 'Text') && (node.children ?? []).every(isBlank)
}

/** Columns a text takes: one per character, none for a variation selector. */
const widthOf = (text: string) => [...text.replace(/[\uFE0E\uFE0F]/g, '')].length

/** Columns a drawing beneath takes on one row; the engine's own node draws `modes`, joined by ` & `. */
function widthOfNode (node: RenderNode | undefined, modes: readonly string[]): number {
  if (node === undefined || node === null) return 0
  if (typeof node === 'string') return widthOf(node)
  if (node.type === 'engine') return widthOf(modes.join(' & '))
  return (node.children ?? []).reduce((sum, child) => sum + widthOfNode(child, modes), 0)
}

/** Whether a drawing beneath holds another plugin's: the engine stamps each hook's root with its plugin. */
function holdsPlugin (node: RenderNode | undefined): boolean {
  if (node === undefined || node === null || typeof node === 'string' || node.type === 'engine') return false
  return 'part' in node || (node.children ?? []).some(holdsPlugin)
}

/** Columns the footer leaves at its right end on the terminal, beside the mode label and the hint; elsewhere, no limit. */
function roomOf (e: { surface: string; viewport?: RenderViewport }) {
  if (e.surface !== 'terminal' || e.viewport === undefined) return Infinity
  return e.viewport.columns - FOOTER_PADDING - FOOTER_GAP - MODE_LABEL - (hintWidth > 0 ? 1 + hintWidth : 0)
}

const colorFor = (percent: number) => (percent >= 90 ? 'error' : percent >= 75 ? 'warning' : 'claude')

/** "$0.42", "$12.30", "$123": what the session has cost; "<$0.01" while it is under a cent. */
function money (usd: number) {
  if (usd <= 0) return '$0.00'
  if (usd < 0.01) return '<$0.01'
  return usd < 100 ? `$${usd.toFixed(2)}` : `$${Math.round(usd)}`
}

/**
 * The cell that marks how much of the window has gone by: the last one a bar used at that same pace
 * would fill, so the bar ends on the mark when usage keeps up with the time. None without a running window.
 */
function markOf (kind: string, resetsIn: number | undefined) {
  const length = WINDOW_MS[kind]
  if (length === undefined || resetsIn === undefined || !(resetsIn > 0)) return undefined
  const elapsed = Math.max(0, 1 - resetsIn / length)
  return Math.max(0, Math.round(elapsed * CELLS) - 1)
}

/** The bar's cells as runs of one look (used, free, the mark over either), after the space that parts it from the label. */
function barOf (filled: number, mark: number | undefined) {
  const runs: { part: 'used' | 'free' | 'mark'; text: string }[] = []
  for (let cell = 0; cell < CELLS; cell++) {
    const isUsed = cell < filled
    const part = cell === mark ? 'mark' : isUsed ? 'used' : 'free'
    const glyph = cell === mark ? '┃' : isUsed ? '━' : '─'
    const last = runs.at(-1)
    if (last?.part === part) last.text += glyph
    else runs.push({ part, text: cell === 0 ? ' ' + glyph : glyph })
  }
  return runs
}

/** "42m", "3h 5m", "2d 4h": how long until the window resets. */
function until (ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

// When the reading this session shows was taken; the shared store carries the newest one of any session.
let seenAt = 0

/** Keeps the latest reading for the meter, and for the next session until a response reports again. */
async function remember ($: EngineInterface, found: Limit[]) {
  if (found.length === 0) return
  seenAt = await $.clock.now()
  reading = found
  await update($, limits, () => found)
  await $.store.set('limits', found)
  await $.store.set('at', seenAt) // after the limits, so a reader that sees the new time finds the new limits
}

/** Adopts the reading another session left in the shared store, when it is newer than ours. */
async function syncFromStore ($: EngineInterface) {
  const at = Number(await $.store.get('at'))
  if (!Number.isFinite(at) || at <= seenAt) return
  const saved = await $.store.get('limits')
  if (at <= seenAt || !Array.isArray(saved)) return
  const found = windowsOf(saved)
  if (found.length === 0) return
  seenAt = at
  reading = found
  await update($, limits, () => found)
}

// From the options and session.start: how often the meter takes turns, whether it does, and whether
// someone is at the session (a /clear keeps it; a mod loaded mid-session sees no session.start).
let rotateMs = ROTATE_SECONDS * 1000
let isRotating = true
let isInteractive = true

function stopTimers () {
  tickTimer?.cancel()
  tickTimer = undefined
  rotateTimer?.cancel()
  rotateTimer = undefined
}

/** Shows the stored reading, then the engine's own, and (with someone at the session) keeps the meter moving. */
async function begin ($: EngineInterface) {
  stopTimers()
  const [saved, storedAt, usage] = await Promise.all([
    $.store.get('limits'),
    $.store.get('at'),
    $.session.usage()
  ])
  const fresh = windowsOf(usage.rateLimits)
  if (fresh.length === 0 && Array.isArray(saved)) {
    reading = windowsOf(saved)
    await update($, limits, () => reading)
  }
  seenAt = Number.isFinite(Number(storedAt)) ? Number(storedAt) : 0

  // The cost is this session's own: it is not shared through the store like the limits.
  await update($, cost, () => usage.cost?.usd ?? null)
  await remember($, fresh)

  if (isInteractive) {
    // Another session's reading shows up within TICK_MS of being stored.
    tickTimer = $.clock.every(TICK_MS, () => {
      void syncFromStore($).catch(() => {}) // a failed read keeps the reading on screen
      // At the default cadence rotation already redraws the countdown.
      if (isRotating && rotateMs === TICK_MS && reading.length >= 2) return
      if (reading.some(limit => limit.resetsAt !== undefined)) void update($, tick, n => n + 1)
    })
    if (isRotating) {
      rotateTimer = $.clock.every(rotateMs, () => {
        if (reading.length >= 2) void update($, view, n => n + 1)
      })
    }
  }
}

/** The windows to draw: all of them, the one the rotation is on, or the one chosen. With fewer than two readings, whatever there is. */
function visible (all: Limit[], display: string, index: number): Limit[] {
  if (display === 'both' || all.length < 2) return all
  if (display === 'rotate') return [all[index % all.length]!]
  return all.filter(limit => limit.kind === WINDOW_OF[display])
}

export const register: Register = (on, options) => {
  seenAt = 0
  reading = []
  lastHint = ''
  lastTidied = ''
  hintWidth = 0
  const hideCycleHint = options.hideCycleHint !== false
  const hideInterruptHint = options.hideInterruptHint !== false
  const showCost = options.showCost !== false
  const showTimeMark = options.showTimeMark === true
  const rotateSeconds = Number(options.rotateSeconds)
  rotateMs = (rotateSeconds > 0 ? rotateSeconds : ROTATE_SECONDS) * 1000
  const display = DISPLAYS.includes(String(options.display)) ? String(options.display) : 'rotate'
  isRotating = display === 'rotate'
  isInteractive = true
  const hidden = [...(hideCycleHint ? [CYCLE_HINT] : []), ...(hideInterruptHint ? [INTERRUPT_HINT] : [])]

  /** The hint line without the parts hidden, and without the empty parts they leave. */
  function tidy (hint: string) {
    if (!hidden.some(part => part.test(hint))) return hint
    return hidden
      .reduce((line, part) => line.replace(part, ' · '), hint)
      .split('·')
      .map(part => part.trim())
      .filter(Boolean)
      .join(' · ')
  }

  on('session.start', async ($, e, next) => {
    isInteractive = e.isInteractive
    await begin($)
    return next(e)
  })

  // A /clear or a /resume ends the conversation, not the process: no session.start follows, so the timers stay,
  // and the next tick adopts the stored reading again in the new session. Until then the meter draws
  // the reading this process holds, as the new conversation holds none of the last one's values.
  on('session.end', ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') seenAt = 0
    else {
      stopTimers()
      reading = []
    }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    // The cost is this session's own: it is not shared through the store like the limits.
    if (e.cost !== undefined && e.changed.includes('cost')) await update($, cost, () => e.cost?.usd)
    // A cost or context update can carry old limits from before another session's reading.
    if (e.changed.includes('rateLimits')) await remember($, windowsOf(e.rateLimits))
    return next(e)
  })

  // Bottom right of the prompt footer: the meter, then what is beneath it (the engine's mode labels,
  // another plugin's switch), so a plugin that draws itself last stays last whichever wraps the other.
  // Where the row is short the meter gives up its bar, then the time until the reset, then itself.
  // The desktop app shows the subscription usage itself, so there the footer stays as it is.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const [stored, beneath, spent] = await Promise.all([read($, limits), next(e), showCost ? read($, cost) : null])
    const all = stored.length > 0 ? stored : reading
    const total = spent === null || spent === undefined ? '' : money(spent)
    if (all.length === 0 && total === '') return beneath
    const rotating = display === 'rotate' && all.length >= 2
    const index = rotating ? await read($, view) : 0
    const shown = visible(all, display, index)
    if (shown.length === 0 && total === '') return beneath
    // Rotation at the default cadence already redraws the countdown. A reading
    // without a reset time needs neither a clock nor a tick subscription.
    const countdown = shown.some(limit => limit.resetsAt !== undefined)
    const [now] = countdown
      ? await Promise.all([$.clock.now(), rotating && rotateMs === TICK_MS ? undefined : read($, tick)])
      : [0]
    const hasBeneath = e.props.modes.length > 0 || !isBlank(beneath)

    const windows = shown.map(limit => {
      const resetsIn = limit.resetsAt === undefined ? undefined : Date.parse(limit.resetsAt) - now
      const hasReset = resetsIn !== undefined && resetsIn <= 0
      const percent = hasReset ? 0 : limit.percentUsed
      const filled = Math.round((Math.min(Math.max(percent, 0), 100) / 100) * CELLS)
      const label = LABELS[limit.kind] ?? limit.kind
      const used = ` ${Math.round(percent)}%`
      const reset = resetsIn !== undefined && !hasReset ? ` ↻ ${until(resetsIn)}` : ''
      const bar = barOf(filled, showTimeMark ? markOf(limit.kind, resetsIn) : undefined)
      return { kind: limit.kind, label, percent, bar, used, reset, short: widthOf(label + used) }
    })
    const below = widthOfNode(beneath, e.props.modes)
    const hasPlugin = holdsPlugin(beneath)
    const room = roomOf(e) - (hasBeneath ? below + SEPARATOR.length : 0) - (hasPlugin ? 0 : AROUND)
    const given = hasPlugin ? Math.max(0, BENEATH_FLOOR - below) : 0
    const short = windows.reduce((sum, w) => sum + w.short, Math.max(0, windows.length - 1) * BETWEEN.length)
    const totalWidth = total === '' ? 0 : widthOf(total) + (windows.length > 0 ? BETWEEN.length : 0)
    const bars = windows.length * (1 + CELLS)
    const resets = windows.reduce((sum, w) => sum + widthOf(w.reset), 0)
    // The cost is the first to go where the row is short, then the bar, the reset time, the meter.
    const fit = [
      { hasCost: true, hasBar: true, hasReset: true, width: totalWidth + short + bars + resets },
      { hasCost: false, hasBar: true, hasReset: true, width: short + bars + resets },
      { hasCost: false, hasBar: false, hasReset: true, width: short + resets },
      { hasCost: false, hasBar: false, hasReset: false, width: short }
    ].filter(({ hasCost }) => (hasCost ? total !== '' : windows.length > 0))
      .find(({ hasReset, width }) => width <= (hasReset && windows.length > 0 ? room - given : room))
    if (!fit) return beneath

    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="row">
        {fit.hasCost ? <Text>{total}</Text> : null}
        {windows.map((w, i) => (
          <Box flexDirection="row" key={w.kind}>
            {i > 0 || fit.hasCost ? <Text dimColor>{BETWEEN}</Text> : null}
            <Text dimColor>{w.label}</Text>
            {fit.hasBar
              ? w.bar.map((run, at) =>
                  run.part === 'used'
                    ? <Text color={colorFor(w.percent)} key={`${at}`}>{run.text}</Text>
                    : run.part === 'free'
                      ? <Text dimColor key={`${at}`}>{run.text}</Text>
                      : <Text bold key={`${at}`}>{run.text}</Text>
                )
              : null}
            <Text>{w.used}</Text>
            {fit.hasReset && w.reset ? <Text dimColor>{w.reset}</Text> : null}
          </Box>
        ))}
        {hasBeneath ? <Text dimColor>{SEPARATOR}</Text> : null}
        {beneath}
      </Box>
    )
  })

  // The engine draws the mode label itself; the hint line after it starts with "(shift+tab to cycle)",
  // and while Claude works holds "esc to interrupt". Its width tells the meter how much room is left.
  // Off the terminal there is no meter to make room for: the line stays as it is.
  on('ui.render', { component: 'PromptHint' }, ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    if (e.props.hint !== lastHint) {
      lastHint = e.props.hint
      lastTidied = tidy(e.props.hint)
      const width = widthOf(lastTidied)
      if (width !== hintWidth) {
        hintWidth = width
        $.ui.invalidate('ui.render')
      }
    }
    const hint = lastTidied
    return hint === e.props.hint ? next(e) : next({ ...e, props: { ...e.props, hint } })
  })
}

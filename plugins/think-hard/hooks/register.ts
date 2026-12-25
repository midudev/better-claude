import type { Register } from 'claude-code'

const MARK = '+'

export const register: Register = on => {
  let hardTurn = false

  on('session.end', ($, e, next) => {
    hardTurn = false
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const isMarked = e.text.startsWith(MARK)
    const isMidTurn = e.turnId !== undefined
    const previous = hardTurn
    // Typed over a running turn, a prompt without the mark takes nothing from the one that has it.
    if (isMarked || !isMidTurn) hardTurn = isMarked
    const result = await next(isMarked ? { ...e, text: e.text.slice(MARK.length).trimStart() } : e)
    // Dropping a follow-up leaves the running turn's effort unchanged.
    if (isMarked && result.drop !== undefined) hardTurn = isMidTurn && previous
    return result
  })

  // A subagent's run ends too, while the turn that started it goes on.
  on('turn.complete', ($, e, next) => {
    if (e.agentId === undefined) hardTurn = false
    return next(e)
  })

  // Every model request of a marked turn asks for max effort, when the model takes an effort at all.
  on('turn.step', async function* ($, e, next) {
    return yield* next(hardTurn && e.effort !== undefined && e.effort !== 'max' ? { ...e, effort: 'max' } : e)
  })
}

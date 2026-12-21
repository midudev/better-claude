import type { Register } from 'claude-code'

const MARK = '+'

// Set by the prompt that starts the turn, cleared when the turn ends.
let hardTurn = false

export const register: Register = on => {
  on('prompt.submit', async ($, e, next) => {
    const isMarked = e.text.startsWith(MARK)
    const isMidTurn = e.turnId !== undefined
    // Typed over a running turn, a prompt without the mark takes nothing from the one that has it.
    if (isMarked || !isMidTurn) hardTurn = isMarked
    const result = await next(isMarked ? { ...e, text: e.text.slice(MARK.length).trimStart() } : e)
    // A prompt that was dropped starts no turn: the next one is not its own.
    if (isMarked && !isMidTurn && result.drop !== undefined) hardTurn = false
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

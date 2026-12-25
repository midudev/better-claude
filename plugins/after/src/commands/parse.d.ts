export type Command = 'after' | 'before'
type Reference = { from: number; to: number } | { last: true } | { all: true }
type Position = { kind: 'start' | 'end' } | { kind: 'index' | 'beforePos' | 'afterPos'; position: number }
export type Intent =
  | { type: 'show' | 'watch' | 'help' | 'pause' | 'resume' | 'undo' | 'clear' }
  | { type: 'add'; text: string; where: Position }
  | { type: 'remove'; refs: Reference[] }
  | { type: 'edit'; position: number; text: string }
  | { type: 'move'; position: number; to: Position }

export function parsePrompt(prompt: string): { command: Command; args: string } | null
export function parseRefs(text: string): Reference[] | null
export function parseArgs(command: Command, rawArgs?: string): Intent | { type: 'smart'; command: Command; text: string }

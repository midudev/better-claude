import type { AfterNote, AfterQueue, AfterTask } from '../../types'
import type { Placement } from '../core/queue.js'
import type { Intent } from './parse.js'

export type Op =
  | { type: 'add'; text: string; where: Placement }
  | { type: 'remove'; ids: number[] }
  | { type: 'move'; id: number; where: Placement }
  | { type: 'edit'; id: number; text: string }
  | { type: 'clear' }

type Change =
  | { type: 'add'; id: number; where: Placement['kind']; anchor?: number }
  | { type: 'remove' | 'clear'; count: number }
  | { type: 'move'; id: number; from: number }
  | { type: 'edit'; id: number }

export type Outcome = Pick<AfterNote, 'via' | 'note' | 'marks'> & {
  state: AfterQueue
  message: Pick<AfterNote, 'kind' | 'text'> | null
  removed: AfterTask[]
  kick: boolean
  view: 'queue' | 'help' | 'watch'
  action: 'pause' | 'resume' | 'undo' | null
  changes: Change[]
  before: AfterTask[]
}

type Options = { now?: number; via?: AfterNote['via']; note?: string }
export function applyOps(state: AfterQueue, ops: Op[], options?: Options): Outcome
export function applyIntent(state: AfterQueue, intent: Intent, options?: { now?: number }): Outcome

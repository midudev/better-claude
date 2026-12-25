import type { AfterQueue } from '../../types'
import type { Resolver } from '../smart/resolve.js'
import type { Command } from './parse.js'
import type { Outcome } from './apply.js'

export function executeCommand(options: {
  queue: {
    read(): Promise<AfterQueue>
    commit(apply: (state: AfterQueue, now: number) => Outcome): Promise<Outcome>
  }
  command: Command
  args: string
  resolver?: Resolver | null
  track?: (work: () => Promise<Outcome>) => Promise<Outcome>
}): Promise<Outcome>

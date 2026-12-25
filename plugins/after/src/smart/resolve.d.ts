import type { AfterNote, AfterQueue, AfterTask } from '../../types'
import type { Command } from '../commands/parse.js'
import type { Op } from '../commands/apply.js'

type Started = Omit<AfterTask, 'status'> & { status?: 'running' | 'done' | 'stopped' }
type Request = { command: Command; text: string; items: AfterTask[]; started?: Started[] }
type Resolution = { ops: Op[]; note?: string }
export type Resolver = (request: Request) => Promise<Resolution | null>

export function createModelResolver(complete: (input: { system: string; prompt: string }) => Promise<string | null>): Resolver
export function isSmartCandidate(text: string, items: AfterTask[], started?: Started[]): boolean
export function startedTasks(state: AfterQueue): Started[]
export function resolveSmart(input: Request & { resolver?: Resolver | null }): Promise<Resolution & { via: AfterNote['via'] }>

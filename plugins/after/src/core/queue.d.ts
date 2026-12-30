import type { AfterQueue, AfterTask } from '../../types'

type Defaults = { sessionId?: string | null; cwd?: string | null; now?: number }
type Changed = { state: AfterQueue; item: AfterTask }
type Removed = { state: AfterQueue; removed: AfterTask[] }
export type Placement = { kind: 'start' | 'end' } | { kind: 'index'; index: number } | { kind: 'before' | 'after'; id: number }

export const STATE_VERSION: 1
export class QueueError extends Error {
  constructor(message: string)
}

export function createState(options?: Defaults): AfterQueue
export function normalizeState(raw: unknown, defaults?: Defaults): AfterQueue
export function findItem(state: AfterQueue, id: number): AfterTask | null
export function positionOf(state: AfterQueue, id: number): number
export function itemAt(state: AfterQueue, position: number): AfterTask | null
export function insertionIndex(items: AfterTask[], where?: Placement): number
export function addItem(state: AfterQueue, text: string, where?: Placement, now?: number): Changed
export function removeItems(state: AfterQueue, ids: number[]): Removed
export function moveItem(state: AfterQueue, id: number, where: Placement): Changed
export function editItem(state: AfterQueue, id: number, text: string): Changed & { previous: AfterTask }
export function clearItems(state: AfterQueue): Removed
export function setPaused(state: AfterQueue, paused: boolean): AfterQueue
export function takeNext(state: AfterQueue, now?: number): { state: AfterQueue; item: AfterTask | null }
export function markIdle(state: AfterQueue, options?: { now?: number; status?: 'done' | 'stopped' }): AfterQueue
export function withUndo(previous: AfterQueue, next: AfterQueue): AfterQueue
export function undo(state: AfterQueue): { state: AfterQueue; ok: boolean }
export function canStart(state: AfterQueue): boolean
export function giveBack(state: AfterQueue, id: number): AfterQueue

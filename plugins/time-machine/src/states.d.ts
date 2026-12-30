import type { State } from '../types'

export function lineOf(states: State[], cursor: number | null, byId?: Map<number, State>): Set<number>
export function nextId(states: State[]): number
export function merge(saved: State[], live: State[]): { states: State[]; repaired: State[] }

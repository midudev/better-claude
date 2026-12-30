import type { AfterCard } from '../../types'
import type { Outcome } from '../commands/apply.js'

export const HINT: string
export function buildCard(outcome: Outcome, options?: { idle?: boolean }): AfterCard
export function cardText(card: AfterCard): string

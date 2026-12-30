import type { AfterNote, AfterQueue } from '../../types'

export function renderMessage(message: Pick<AfterNote, 'kind' | 'text'> | null, options?: Partial<Pick<AfterNote, 'via' | 'note'>>): string
export function describeStatus(state: AfterQueue): { tone: 'yellow' | 'green' | 'dim'; text: string }

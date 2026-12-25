import type { Change } from '../types'

type Digest =
  | { kind: 'few'; files: (Change & { name: string })[] }
  | { kind: 'many'; count: number; added: number; removed: number; groups: string[]; more: number }

export const ICON: Record<string, string>
export function shorten(text: string, max?: number): string
export function summary(files: Change[]): string
export function displayPath(path: string): string
export function digest(files: Change[]): Digest
export function digestText(files: Change[]): string
export function ago(ms: number): string
export function elapsed(ms: number): string
export function activity(tool: string | null, input?: Record<string, unknown>): string
export function sweep(frame: number, width?: number, size?: number): number

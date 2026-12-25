import type { EngineInterface } from 'claude-code'
import type { Change } from '../types'

type Run = EngineInterface['process']['run']
export type Repo = { top: string; gitDir: string; index: string }
export type Tree = { tree: string; head: string | null }

export const REF_ROOT: 'refs/time-machine'
export class MoveBlocked extends Error {
  constructor(paths: string[], why?: string)
  paths: string[]
}

export function locate(run: Run, cwd: string, session: string): Promise<Repo | null>
export function forget(index: string): void
export function isSeeded(index: string): boolean
export function treeOf(run: Run, repo: Repo): Promise<Tree>
export function keep(run: Run, repo: Repo, now: Tree, ref: string, message: string): Promise<string>
export function snapshot(run: Run, repo: Repo, ref: string, message: string): Promise<{ tree: string; commit: string }>
export function changes(run: Run, repo: Repo, a: string, b: string): Promise<Change[]>
export function move(run: Run, repo: Repo, from: string, to: string): Promise<Change[]>
export function pin(run: Run, repo: Repo, ref: string, commit: string): Promise<void>
export function drop(run: Run, repo: Repo, ref: string): Promise<void>
export function prune(run: Run, repo: Repo, now: number, maxAgeMs: number): Promise<number>

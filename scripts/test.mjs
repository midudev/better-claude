import { execFile } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
const mode = process.argv[2] ?? 'all'
const jobs = []

// Start the longer suites first so the short ones can fill the remaining slots.
const mods = [
  'narrator', 'quick-peek', 'time-machine', 'image-preview', 'sub-meter',
  'after', 'context-meter', 'use-haiku', 'token-meter', 'think-hard'
]
if (mode === 'all' || mode === 'node') {
  jobs.push([process.execPath, '--test', ...process.argv.slice(3),
    'plugins/after/test/*.test.js', 'plugins/image-preview/test/*.test.js', 'plugins/narrator/test/*.test.js',
    'plugins/quick-peek/test/*.test.js', 'plugins/time-machine/test/*.test.js'])
}
if (mode === 'all' || mode === 'mod') {
  for (const name of mods) jobs.push(['claude', 'plugin', 'test', `./plugins/${name}`])
}
if (mode === 'validate') {
  jobs.push(['claude', 'plugin', 'validate', '.'])
  for (const name of [...mods, 'commit']) jobs.push(['claude', 'plugin', 'validate', `./plugins/${name}`])
}
if (!jobs.length) throw new Error(`Unknown suite: ${mode}`)

async function worker () {
  while (jobs.length) {
    const [file, ...args] = jobs.shift()
    // Keep each suite's output together, including diagnostics on failure.
    const { stdout, stderr } = await run(file, args, {
      maxBuffer: 8 * 1024 * 1024,
      shell: process.platform === 'win32' && file === 'claude'
    }).catch(error => {
      process.exitCode = 1
      console.error(error.message.split('\n')[0])
      return error
    })
    console.log(`\n> ${file} ${args.join(' ')}\n`)
    if (stdout) process.stdout.write(stdout)
    if (stderr) process.stderr.write(stderr)
  }
}

await Promise.all(Array.from({ length: Math.min(jobs.length, 8, availableParallelism()) }, worker))

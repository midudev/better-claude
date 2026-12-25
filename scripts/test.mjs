const mode = Bun.argv[2] ?? 'all'
const jobs = []

// Start the longer suites first so the short ones can fill the remaining slots.
const mods = ['narrator', 'quick-peek', 'time-machine', 'image-preview', 'sub-meter', 'after', 'context-meter', 'use-haiku', 'token-meter', 'think-hard']
if (mode === 'all') jobs.push(['bun', 'run', 'test:unit', ...Bun.argv.slice(3)])
if (mode === 'all' || mode === 'mod') {
  for (const name of mods) jobs.push(['claude', 'plugin', 'test', `./plugins/${name}`])
}
if (mode === 'validate') {
  jobs.push(['claude', 'plugin', 'validate', '.'])
  for (const name of [...mods, 'commit']) jobs.push(['claude', 'plugin', 'validate', `./plugins/${name}`])
}
if (!jobs.length) throw new Error(`Unknown suite: ${mode}`)

async function worker() {
  while (jobs.length) {
    const command = jobs.shift()
    // Drain both streams as the program runs, then print each suite together.
    try {
      const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' })
      const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
      console.log(`\n> ${command.join(' ')}\n`)
      if (stdout) process.stdout.write(stdout)
      if (stderr) process.stderr.write(stderr)
      if (code !== 0) process.exitCode = 1
    } catch (error) {
      console.error(command.join(' '), error.message)
      process.exitCode = 1
    }
  }
}

await Promise.all(Array.from({ length: Math.min(jobs.length, 8, navigator.hardwareConcurrency) }, worker))

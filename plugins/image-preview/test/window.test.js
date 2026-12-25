import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WINDOWS } from '../hooks/window.ts'

test('Windows creates a per-monitor popup and fits the picture at the pointer’s scale', { skip: process.platform !== 'win32' }, t => {
  const temp = mkdtempSync(join(tmpdir(), 'image-preview-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))

  // Build the real form without showing it. Check its native DPI mode, then exercise the
  // layout with synthetic monitors so the runner only needs a single display.
  const script = WINDOWS.replace('try { $image =', `
$sample = New-Object System.Drawing.Bitmap(2400, 1200)
$sample.Save($env:IMAGE_PREVIEW_FILE, [System.Drawing.Imaging.ImageFormat]::Png)
$sample.Dispose()
try { $image =`).replace('[System.Windows.Forms.Application]::Run($form)', `
Add-Type -TypeDefinition @'
public static class WindowDpi {
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  public static extern System.IntPtr GetWindowDpiAwarenessContext(System.IntPtr window);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  public static extern int GetAwarenessFromDpiAwarenessContext(System.IntPtr context);
}
'@
$context = [WindowDpi]::GetWindowDpiAwarenessContext($form.Handle)
if ([WindowDpi]::GetAwarenessFromDpiAwarenessContext($context) -ne 2) { throw 'Not per-monitor aware' }

$popup = [pscustomobject]@{ Bounds = $null; Padding = $null }
$right = [System.Drawing.Rectangle]::new(2560, 0, 3840, 2160)
Set-PreviewBounds $popup $image ([System.Drawing.Point]::new(3000, 1200)) $right 2.0 800
if ($popup.Bounds -ne [System.Drawing.Rectangle]::new(3036, 340, 1624, 824)) { throw "200%: $($popup.Bounds)" }

$left = [System.Drawing.Rectangle]::new(-2560, 0, 2560, 1440)
$small = @{ Width = 400; Height = 200 }
Set-PreviewBounds $popup $small ([System.Drawing.Point]::new(-10, 10)) $left 1.5 800
if ($popup.Bounds -ne [System.Drawing.Rectangle]::new(-455, 37, 418, 218)) { throw "150%: $($popup.Bounds)" }
$form.Dispose()
$image.Dispose()
Write-Output 'ok'
`)
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    env: { ...process.env, TEMP: temp, IMAGE_PREVIEW_FILE: join(temp, 'sample.png') },
    encoding: 'utf8',
    timeout: 30000
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stdout.trim(), 'ok')
})

test('Windows never loads a popup helper it finds in the temp folder, nor leaves one there', { skip: process.platform !== 'win32' }, t => {
  const temp = mkdtempSync(join(tmpdir(), 'image-preview-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))

  // The name earlier versions compiled into, then loaded from: whatever is there now is not ours.
  const planted = 'image-preview-popup-2.dll'
  writeFileSync(join(temp, planted), 'not the helper')

  // Up to the helper's first use: no image is read and no window opens.
  const script = WINDOWS.slice(0, WINDOWS.indexOf('try { $image =')) + "Write-Output 'ok'"
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    env: { ...process.env, TEMP: temp, TMP: temp },
    encoding: 'utf8',
    timeout: 30000
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stdout.trim(), 'ok')
  assert.deepEqual(readdirSync(temp), [planted])
})

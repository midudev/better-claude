#!/usr/bin/env node
// edge-say: a Speak command (see the README's Settings) that says each narration with the neural
// voices of Microsoft Edge's read-aloud service, the ones Edge reads pages with: free, online, no
// key. It plays on Windows, where the system's voices are the weakest; elsewhere it fails, and the
// engine's voice says the narration.
//
// It reads the narration from its last argument (or NARRATOR_TEXT), its language from
// NARRATOR_LANG, an Edge voice from NARRATOR_VOICE (es-MX-DaliaNeural; any other name is left
// aside) and the pace from NARRATOR_SPEED. EDGE_SAY_DEBUG=1 writes what it does to stderr.
//
// The service is not a documented API: it asks a token of its own (sec-ms-gec.mjs, under the LGPL)
// and a recent Edge's version, which Microsoft changes from time to time. When it fails, edge-say
// exits with an error and the narrator falls back.

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { TRUSTED_CLIENT_TOKEN, secMsGec } from './sec-ms-gec.mjs'

/** The Edge version the service expects to be asked by, as rany2/edge-tts sends it. */
const EDGE_VERSION = '143.0.3650.75'
/** The service gives MP3 or Opus, never WAV; at a constant 48 kbps, the length tells how long it plays. */
const FORMAT = 'audio-24khz-48kbitrate-mono-mp3'
const BYTES_PER_SECOND = 48000 / 8

/** A voice for each language Claude narrates in most; any other is read by a multilingual one. */
const VOICES = {
  de: 'de-DE-KatjaNeural',
  en: 'en-US-AriaNeural',
  es: 'es-MX-DaliaNeural',
  fr: 'fr-FR-DeniseNeural',
  it: 'it-IT-ElsaNeural',
  ja: 'ja-JP-NanamiNeural',
  pt: 'pt-BR-FranciscaNeural',
  zh: 'zh-CN-XiaoxiaoNeural'
}
const MULTILINGUAL = 'en-US-AvaMultilingualNeural'
const EDGE_VOICE = /^[a-z]{2,3}-[A-Z]{2,4}-\w+Neural$/

const debug = (...parts) => { if (process.env.EDGE_SAY_DEBUG) console.error('edge-say:', ...parts) }

/** The voice to say a language with: the one asked for when it is Edge's, else the language's. */
export const voiceFor = (language = '', asked = '') =>
  EDGE_VOICE.test(asked) ? asked : VOICES[language.toLowerCase().split('-')[0]] ?? MULTILINGUAL

/** The SSML rate for a speed, a multiple of the voice's pace: 1.3 is +30%. */
export const rateFor = speed => {
  const percent = Math.round(((Number(speed) || 1) - 1) * 100)
  return `${percent >= 0 ? '+' : ''}${percent}%`
}

const escape = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** The SSML the service reads: one voice, one prosody, the text escaped. */
export function ssmlFor (text, voice, rate) {
  const [lang, region, name] = voice.split('-')
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
    `<voice name='Microsoft Server Speech Text to Speech Voice (${lang}-${region}, ${name})'>` +
    `<prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${escape(text)}</prosody></voice></speak>`
}

/** The audio in one of the service's binary frames (two bytes of header length, the header, the data), or nothing. */
export function audioOf (frame) {
  const headerLength = frame.readUInt16BE(0)
  return frame.subarray(2, 2 + headerLength).toString().includes('Path:audio') ? frame.subarray(2 + headerLength) : undefined
}

/** The narration said in a voice, as MP3. */
export function synthesize (text, voice, rate) {
  const major = EDGE_VERSION.split('.')[0]
  const url = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1' +
    `?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=2-${EDGE_VERSION}` +
    `&ConnectionId=${randomUUID().replaceAll('-', '')}`
  const ws = new WebSocket(url, {
    headers: {
      'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36 Edg/${major}.0.0.0`,
      'Accept-Language': 'en-US,en;q=0.9',
      Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
      Pragma: 'no-cache',
      'Cache-Control': 'no-cache',
      Cookie: `muid=${randomBytes(16).toString('hex').toUpperCase()};`
    }
  })
  ws.binaryType = 'arraybuffer'
  const stamp = new Date().toString()
  const chunks = []
  return new Promise((resolve, reject) => {
    ws.onopen = () => {
      ws.send(`X-Timestamp:${stamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"${FORMAT}"}}}}\r\n`)
      ws.send(`X-RequestId:${randomUUID().replaceAll('-', '')}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp}Z\r\nPath:ssml\r\n\r\n${ssmlFor(text, voice, rate)}`)
    }
    ws.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        const audio = audioOf(Buffer.from(data))
        if (audio) chunks.push(audio)
        return
      }
      if (!data.includes('Path:turn.end')) return
      ws.close()
      resolve(Buffer.concat(chunks))
    }
    ws.onerror = event => reject(new Error(event.message || 'cannot reach speech.platform.bing.com'))
    ws.onclose = event => reject(new Error(`the service closed the connection (${event.code} ${event.reason}) before the audio ended`))
  })
}

// Windows' MediaPlayer plays MP3 with nothing to install. The narrator ends this process's whole
// tree when a new prompt cuts the narration short, the player with it.
const PLAYER = `
Add-Type -AssemblyName PresentationCore
$player = New-Object System.Windows.Media.MediaPlayer
$player.Open([uri]$env:EDGE_SAY_FILE)
$player.Play()
Start-Sleep -Milliseconds ([int]$env:EDGE_SAY_MILLISECONDS + 500)
$player.Close()`

function play (audio) {
  const file = join(tmpdir(), `edge-say-${process.pid}.mp3`)
  writeFileSync(file, audio)
  const milliseconds = Math.round((audio.length / BYTES_PER_SECOND) * 1000)
  debug(`playing ${audio.length} bytes, ${milliseconds} ms`)
  const player = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PLAYER], {
    env: { ...process.env, EDGE_SAY_FILE: file, EDGE_SAY_MILLISECONDS: String(milliseconds) },
    stdio: 'ignore'
  })
  return new Promise(resolve => player.on('exit', code => {
    rmSync(file, { force: true })
    resolve(code ?? 1)
  }))
}

async function main () {
  const text = process.argv.slice(2).join(' ') || process.env.NARRATOR_TEXT || ''
  if (!text.trim()) return 0
  if (process.platform !== 'win32') {
    console.error('edge-say: it plays on Windows only')
    return 1
  }
  const voice = voiceFor(process.env.NARRATOR_LANG, process.env.NARRATOR_VOICE)
  const rate = rateFor(process.env.NARRATOR_SPEED)
  debug(`voice ${voice}, rate ${rate}, language ${process.env.NARRATOR_LANG || 'none'}`)
  const audio = await synthesize(text, voice, rate)
  if (audio.length === 0) throw new Error('the service sent no audio')
  const code = await play(audio)
  debug(`player exited with ${code}`)
  return code
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(code => { process.exitCode = code }, error => {
    console.error(`edge-say: ${error.message}`)
    process.exitCode = 1
  })
}

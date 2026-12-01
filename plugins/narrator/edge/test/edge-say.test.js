import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioOf, rateFor, ssmlFor, voiceFor } from '../edge-say.mjs'
import { secMsGec } from '../sec-ms-gec.mjs'

// A moment on a five-minute boundary in Windows ticks.
const START = 1_700_000_100_000

test('the token does not change by accident: the port gives the same digests it gave when the service took it', () => {
  assert.equal(secMsGec(START), '0919602B5750900A-EC9DD394F23CB5635CF62A0E8E24136DCD32B26D10C543B10082E482D7516397')
})

test('the token is the same for five minutes, then changes', () => {
  assert.equal(secMsGec(START + 299_000), secMsGec(START))
  assert.notEqual(secMsGec(START + 300_000), secMsGec(START))
})

test("an Edge voice asked for is used; any other name, the language's, by its main part, else a multilingual one", () => {
  assert.equal(voiceFor('es', 'es-CO-GonzaloNeural'), 'es-CO-GonzaloNeural')
  assert.equal(voiceFor('es', 'Microsoft Helena'), 'es-MX-DaliaNeural')
  assert.equal(voiceFor('pt-BR'), 'pt-BR-FranciscaNeural')
  assert.equal(voiceFor('ko'), 'en-US-AvaMultilingualNeural')
})

test('the speed is a signed percentage over the voice pace, 1 when it is not a number', () => {
  assert.equal(rateFor('1.3'), '+30%')
  assert.equal(rateFor('0.5'), '-50%')
  assert.equal(rateFor(''), '+0%')
})

test('the narration is escaped in the SSML, and the voice named in full', () => {
  const ssml = ssmlFor(`"Tom" & <Jerry>'s`, 'es-MX-DaliaNeural', '+30%')
  assert.match(ssml, /Microsoft Server Speech Text to Speech Voice \(es-MX, DaliaNeural\)/)
  assert.match(ssml, /&#34;Tom&#34; &#38; &#60;Jerry&#62;&#39;s/)
})

test("only an audio frame's data is audio", () => {
  const frame = (header, data) => {
    const head = Buffer.from(header)
    const length = Buffer.alloc(2)
    length.writeUInt16BE(head.length)
    return Buffer.concat([length, head, Buffer.from(data)])
  }
  assert.deepEqual(audioOf(frame('X-RequestId:1\r\nPath:audio\r\n', 'mp3')), Buffer.from('mp3'))
  assert.equal(audioOf(frame('X-RequestId:1\r\nPath:response\r\n', 'x')), undefined)
})

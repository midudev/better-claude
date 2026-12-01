// SPDX-License-Identifier: LGPL-3.0-only
//
// The Sec-MS-GEC token Microsoft Edge's read-aloud service asks of every connection, version 2.
// A port to JavaScript of generate_sec_ms_gec_v2 in rany2/edge-tts (src/edge_tts/drm.py),
// https://github.com/rany2/edge-tts, licensed under the GNU Lesser General Public License v3.
// This file, and only this file, is under that license too: COPYING.LESSER and COPYING, beside it,
// hold its text. The rest of better-claude stays MIT.
//
// The token is the time, in Windows ticks rounded down to five minutes, and the client's token,
// through a SHA-256 that starts from a fixed midstate (57 secret bytes, already absorbed) and a
// "CS64" digest of the same text: `<16 hex>-<64 hex>`. When the service answers 403 again, compare
// this file with drm.py.

export const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'

const K = [0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5, 0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174, 0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA, 0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967, 0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85, 0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070, 0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3, 0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2]
const INITIAL = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19]
const MIDSTATE = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2]
const SCHEDULE = [0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6, 0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564]
const K14 = 0xC9DC06A7
const BLOCK_K = K.map((k, i) => (i === 14 ? K14 : k))
const CS64 = [[0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038], [0xC89C5933, 0xB328CBDF], [0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C], [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB], [0x06064CF3, 0xFA51A3DA], [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61], [0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167]]

const add = (...values) => values.reduce((sum, value) => (sum + value) >>> 0, 0)
const mul = (a, b) => Math.imul(a, b) >>> 0
const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0
const rol16 = x => ((x << 16) | (x >>> 16)) >>> 0
const sigma0 = x => (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) >>> 0
const sigma1 = x => (rotr(x, 17) ^ rotr(x, 19) ^ (x >>> 10)) >>> 0

function expand (w, from = 16) {
  for (let i = from; i < 64; i++) w[i] = add(sigma1(w[i - 2]), w[i - 7], sigma0(w[i - 15]), w[i - 16])
}

function rounds (state, w, first = 0) {
  const k = first === 14 ? BLOCK_K : K
  let [a, b, c, d, e, f, g, h] = state
  for (let i = first; i < 64; i++) {
    const t1 = add(h, rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), g ^ (e & (f ^ g)), k[i], w[i])
    const t2 = add(rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), (a & b) | (c & (a | b)))
    ;[a, b, c, d, e, f, g, h] = [add(t1, t2), a, b, c, add(d, t1), e, f, g]
  }
  return [a, b, c, d, e, f, g, h]
}

// The first block: the 57 secret bytes, in MIDSTATE and SCHEDULE, and the text's first 7.
function firstBlock (data) {
  const w = Array(14).fill(0)
  w[14] = (data[0] << 16) | (data[1] << 8) | data[2]
  w[15] = data.readUInt32BE(3)
  for (let i = 16; i < 30; i++) {
    let value = SCHEDULE[i - 16]
    if (i - 2 >= 14) value += i === 16 ? (sigma1(w[i - 2]) ^ 0x000B92C0) >>> 0 : sigma1(w[i - 2])
    if (i - 7 >= 14) value += w[i - 7]
    if (i - 15 >= 14) value += i === 29 ? (sigma0(w[i - 15]) ^ 0x059C0B80) >>> 0 : sigma0(w[i - 15])
    w[i] = value >>> 0
  }
  w[30] = (sigma1(w[28]) + w[23] + sigma0(w[15]) + w[14] + K14 - K[14]) >>> 0
  expand(w, 31)
  return rounds(MIDSTATE, w, 14).map((x, i) => add(x, INITIAL[i]))
}

function sha256 (data) {
  const length = 57 + data.length
  const bits = Buffer.alloc(8)
  bits.writeBigUInt64BE(BigInt(length * 8))
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc((((55 - length) % 64) + 64) % 64), bits])
  let state = firstBlock(data)
  for (let offset = 0; offset < padded.length; offset += 64) {
    const w = Array.from({ length: 16 }, (_, i) => padded.readUInt32BE(offset + i * 4))
    expand(w)
    state = rounds(state, w).map((x, i) => add(x, state[i]))
  }
  const digest = Buffer.alloc(32)
  state.forEach((x, i) => digest.writeUInt32BE(x, i * 4))
  return digest
}

function cs64 (data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0
  const factors = [mul(keyA, 0x82893933), mul(keyB, 0x82893933)]
  const terms = CS64.map(([coefficient], i) => mul(coefficient, factors[i % 2]))
  const offsets = CS64.map(([, offset]) => offset)
  const bytes = Buffer.concat([Buffer.from([0]), data])
  const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)])
  const words = Array.from({ length: padded.length / 4 }, (_, i) => padded.readUInt32LE(i * 4))
  if (words.length % 2) words.push(0)
  words.forEach((word, i) => {
    const isOdd = i % 2 === 1
    terms.push(add(mul(word, isOdd ? keyB : keyA), i === 0 ? mul(0xF2F90B1A, factors[0]) : 0))
    offsets.push(add(mul(rol16(word), isOdd ? 0xC31713DB : 0xEF0569FB), i === 0 ? 0x0B1A0000 : 0))
  })
  let swapAcc = 0
  let swapLast = 0
  let state = 0
  let acc = 0
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i]
    const y = terms[i + 1]
    let q = mul(rol16(add(offsets[i], x)), 0x76F50F34)
    swapAcc = add(swapAcc, mul(rol16(q), 0xC3EFEA97), q)
    q = mul(rol16(add(offsets[i + 1], y)), 0x1881CE3C)
    swapLast = add(mul(rol16(q), 0x35BD1EC9), q)
    swapAcc = add(swapAcc, swapLast)
    state = add(mul(state, keyA), x)
    for (const m of [0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83]) state = mul(rol16(state), m)
    acc = add(acc, state)
    let t = add(mul(state, keyB), y)
    t = mul(rol16(t), 0xA27416F5)
    t = mul(rol16(t), 0xD38396FF)
    state = mul(rol16(mul(rol16(t), 0x7C932B89)), 0xBFA49F69)
    acc = add(acc, state)
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0]
}

/** The token for a moment, in milliseconds since the epoch: `<16 hex>-<64 hex>`, the same for five minutes. */
export function secMsGec (now = Date.now()) {
  const seconds = Math.floor(now / 1000) + 11644473600
  const data = Buffer.from(`${seconds - (seconds % 300)}0000000${TRUSTED_CLIENT_TOKEN}`, 'ascii')
  const digest = sha256(data)
  const words = Buffer.alloc(8)
  cs64(data, digest).forEach((x, i) => words.writeUInt32LE(x, i * 4))
  return `${words.toString('hex')}-${digest.toString('hex')}`.toUpperCase()
}

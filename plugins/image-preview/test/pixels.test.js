import { expect, test } from 'bun:test'
import { parseBmp } from '../hooks/pixels.ts'

// One pixel with enough padding to distinguish a bad header from a short row.
function bitmap({ header = 40, offset = 54, bits = 32, compression = 0 }) {
  const bytes = new Uint8Array(74)
  const view = new DataView(bytes.buffer)
  bytes.set([0x42, 0x4d])
  view.setUint32(10, offset, true)
  view.setUint32(14, header, true)
  view.setInt32(18, 1, true)
  view.setInt32(22, 1, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, bits, true)
  view.setUint32(30, compression, true)
  return bytes
}

test('rejects missing headers and pixels that overlap the header', () => {
  const noPlanes = bitmap({})
  noPlanes[26] = 0
  expect(() => parseBmp(noPlanes)).toThrow(/header/)
  expect(() => parseBmp(bitmap({ header: 12 }))).toThrow(/header/)
  expect(() => parseBmp(bitmap({ offset: 0 }))).toThrow(/header/)
  expect(() => parseBmp(bitmap({ header: 56 }))).toThrow(/header/)
})

test('only decodes bitfields with room for their masks and 32 bits per pixel', () => {
  expect(() => parseBmp(bitmap({ compression: 3 }))).toThrow(/bitfields/)
  expect(() => parseBmp(bitmap({ bits: 24, compression: 3, offset: 66 }))).toThrow(/bitfields/)
  const bytes = bitmap({ compression: 3, offset: 66 })
  const view = new DataView(bytes.buffer)
  for (const [index, mask] of [0xff0000, 0xff00, 0xff].entries()) view.setUint32(54 + index * 4, mask, true)
  bytes.set([3, 2, 1, 0], 66)
  expect([...parseBmp(bytes).data]).toEqual([1, 2, 3, 255])
})

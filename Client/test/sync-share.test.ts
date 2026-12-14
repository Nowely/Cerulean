import { describe, expect, it } from 'vitest'
import { YANDEX, type S3Config } from '~/domain/s3'
import {
  decryptSyncToken,
  encodeSyncPayload,
  formatSyncLink,
  formatSyncString,
  generateSharePassphrase,
  isCustomS3Endpoint,
  parseSyncInput,
  SyncShareError
} from '~/domain/syncShare'
import { encodeQrMatrix, qrSvgPath, type QrMatrix } from '~/utils/qr'

const SAMPLE_YANDEX: S3Config = {
  endpoint: YANDEX.endpoint,
  region: YANDEX.region,
  bucket: 'cerulean-notes',
  keyId: 'YCAJE_FAKE_TEST_KEY_ID',
  secret: 'YCP_FAKE_TEST_SECRET_VALUE_123456'
}

const SAMPLE_CUSTOM: S3Config = {
  endpoint: 's3.eu-central-1.amazonaws.com',
  region: 'eu-central-1',
  bucket: 'my-bucket',
  keyId: 'AKIAFAKETESTKEY12345',
  secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYFAKEKEY'
}

// ---------- Independent ISO/IEC 18004 QR Decoder + GF(256) RS Syndrome Verifier ----------

const EC_M_CHECK: readonly [number, number, number, number, number][] = [
  [10, 1, 16, 0, 0],
  [16, 1, 28, 0, 0],
  [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0],
  [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
  [30, 1, 50, 4, 51],
  [22, 6, 36, 2, 37],
  [22, 8, 37, 1, 38],
  [24, 4, 40, 5, 41],
  [24, 5, 41, 5, 42],
  [28, 7, 45, 3, 46],
  [28, 10, 46, 1, 47],
  [26, 9, 43, 4, 44],
  [26, 3, 44, 11, 45],
  [26, 3, 41, 13, 42]
]

function gfMul(a: number, b: number): number {
  let r = 0
  let x = a
  let y = b
  while (y > 0) {
    if (y & 1) r ^= x
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)
    y >>>= 1
  }
  return r
}

function gfPow(base: number, exp: number): number {
  let r = 1
  for (let i = 0; i < exp; i++) r = gfMul(r, base)
  return r
}

function verifyRsSyndromeZero(block: Uint8Array, ecLen: number) {
  for (let i = 0; i < ecLen; i++) {
    const root = gfPow(2, i)
    let evalVal = 0
    for (const coef of block) evalVal = gfMul(evalVal, root) ^ coef
    expect(evalVal).toBe(0)
  }
}

function decodeQrMatrix(m: QrMatrix): string {
  const { size, version, modules } = m
  const at = (r: number, c: number) => (modules[r * size + c] ? 1 : 0)

  // Verify both format strips match identically and decode ECC level M (00) + mask
  let fmt1 = 0
  for (let i = 0; i <= 5; i++) fmt1 = (fmt1 << 1) | at(8, i)
  fmt1 = (fmt1 << 1) | at(8, 7)
  fmt1 = (fmt1 << 1) | at(8, 8)
  fmt1 = (fmt1 << 1) | at(7, 8)
  for (let i = 5; i >= 0; i--) fmt1 = (fmt1 << 1) | at(i, 8)

  let fmt2 = 0
  for (let i = 0; i < 7; i++) fmt2 = (fmt2 << 1) | at(size - 1 - i, 8)
  for (let i = 7; i >= 0; i--) fmt2 = (fmt2 << 1) | at(8, size - 1 - i)
  expect(fmt1).toBe(fmt2)

  const unmaskedFmt = fmt1 ^ 0x5412
  const eccLevel = (unmaskedFmt >>> 13) & 0b11
  const mask = (unmaskedFmt >>> 10) & 0b111
  expect(eccLevel).toBe(0) // Level M = 00

  // Verify fixed dark module
  expect(at(size - 8, 8)).toBe(1)

  // Rebuild function mask
  const func = new Uint8Array(size * size)
  const markRect = (r0: number, c0: number, h: number, w: number) => {
    for (let r = Math.max(0, r0); r < Math.min(size, r0 + h); r++) {
      for (let c = Math.max(0, c0); c < Math.min(size, c0 + w); c++) func[r * size + c] = 1
    }
  }
  markRect(0, 0, 9, 9)
  markRect(0, size - 8, 9, 8)
  markRect(size - 8, 0, 8, 9)
  for (let i = 0; i < size; i++) {
    func[6 * size + i] = 1
    func[i * size + 6] = 1
  }
  if (version >= 2) {
    const count = Math.floor(version / 7) + 2
    const step = Math.ceil((size - 13) / (count - 1) / 2) * 2
    const centers = [6]
    for (let pos = size - 7; centers.length < count; pos -= step) centers.splice(1, 0, pos)
    for (const cr of centers) {
      for (const cc of centers) {
        if ((cr === 6 && cc === 6) || (cr === 6 && cc === size - 7) || (cr === size - 7 && cc === 6)) continue
        markRect(cr - 2, cc - 2, 5, 5)
      }
    }
  }
  if (version >= 7) {
    markRect(0, size - 11, 6, 3)
    markRect(size - 11, 0, 3, 6)
  }

  const maskFn = (r: number, c: number) => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0
      case 1: return r % 2 === 0
      case 2: return c % 3 === 0
      case 3: return (r + c) % 3 === 0
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
      default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    }
  }

  const [ecLen, g1b, g1d, g2b, g2d] = EC_M_CHECK[version - 1]!
  const totalCodewords = g1b * (g1d + ecLen) + g2b * (g2d + ecLen)

  // Read unmasked bitstream in zigzag order
  const bits: number[] = []
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (func[r * size + c]) continue
        bits.push(at(r, c) ^ (maskFn(r, c) ? 1 : 0))
      }
    }
  }
  expect(Math.floor(bits.length / 8)).toBe(totalCodewords)

  const cw = new Uint8Array(totalCodewords)
  for (let i = 0; i < totalCodewords; i++) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j]!
    cw[i] = b
  }

  // De-interleave blocks and verify RS syndrome === 0 for every block
  const numBlocks = g1b + g2b
  const dataBlocks: Uint8Array[] = []
  for (let i = 0; i < g1b; i++) dataBlocks.push(new Uint8Array(g1d))
  for (let i = 0; i < g2b; i++) dataBlocks.push(new Uint8Array(g2d))
  const ecBlocks = Array.from({ length: numBlocks }, () => new Uint8Array(ecLen))

  let ci = 0
  const maxData = Math.max(g1d, g2d)
  for (let pos = 0; pos < maxData; pos++) {
    for (const blk of dataBlocks) if (pos < blk.length) blk[pos] = cw[ci++]!
  }
  for (let pos = 0; pos < ecLen; pos++) {
    for (const blk of ecBlocks) blk[pos] = cw[ci++]!
  }
  for (let b = 0; b < numBlocks; b++) {
    const full = new Uint8Array(dataBlocks[b]!.length + ecLen)
    full.set(dataBlocks[b]!, 0)
    full.set(ecBlocks[b]!, dataBlocks[b]!.length)
    verifyRsSyndromeZero(full, ecLen)
  }

  // Decode Byte-mode payload
  const dataBits: number[] = []
  for (const blk of dataBlocks) {
    for (const byte of blk) {
      for (let j = 7; j >= 0; j--) dataBits.push((byte >>> j) & 1)
    }
  }
  let p = 0
  const read = (n: number) => {
    let v = 0
    for (let i = 0; i < n; i++) v = (v << 1) | dataBits[p++]!
    return v
  }
  expect(read(4)).toBe(0b0100)
  const len = read(version <= 9 ? 8 : 16)
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = read(8)
  return new TextDecoder().decode(out)
}

describe('S3 sync context sharing (v1. & v1e.)', () => {
  it('encodes and decodes Yandex config cleanly while omitting default endpoint/region', async () => {
    const { token, encrypted } = await encodeSyncPayload(SAMPLE_YANDEX)
    expect(encrypted).toBe(false)
    expect(token.startsWith('v1.')).toBe(true)
    // Raw secret is not exposed verbatim in the obfuscated token
    expect(token).not.toContain(SAMPLE_YANDEX.secret)
    expect(token).not.toContain(YANDEX.endpoint)

    const str = formatSyncString(token)
    expect(str.startsWith('cerulean-sync:v1.')).toBe(true)
    const parsedFromStr = parseSyncInput(str)
    expect(parsedFromStr).toEqual({ kind: 'plain', config: SAMPLE_YANDEX })

    const link = formatSyncLink(token, 'https://cerulean.example.com/')
    expect(link).toBe(`https://cerulean.example.com/settings#sync=${token}`)
    const parsedFromLink = parseSyncInput(link)
    expect(parsedFromLink).toEqual({ kind: 'plain', config: SAMPLE_YANDEX })
    expect(isCustomS3Endpoint(SAMPLE_YANDEX)).toBe(false)
  })

  it('preserves custom S3 endpoint and region across round-trip', async () => {
    const { token } = await encodeSyncPayload(SAMPLE_CUSTOM)
    const parsed = parseSyncInput(`Вот строка: ${formatSyncString(token)}\n`)
    expect(parsed).toEqual({ kind: 'plain', config: SAMPLE_CUSTOM })
    expect(isCustomS3Endpoint(SAMPLE_CUSTOM)).toBe(true)
  })

  it('encrypts and decrypts with AES-256-GCM + PBKDF2 and rejects wrong passphrase or tampering', async () => {
    for (let i = 0; i < 200; i++) {
      const sample = generateSharePassphrase()
      expect(sample).toMatch(/^[a-hjkmnpqrstuvwxyz2-9]{4}-[a-hjkmnpqrstuvwxyz2-9]{4}-[a-hjkmnpqrstuvwxyz2-9]{4}$/)
    }
    const pass = generateSharePassphrase()

    // Fast PBKDF2 iteration override only in unit test; production defaults to 600_000
    const { token, encrypted } = await encodeSyncPayload(SAMPLE_CUSTOM, pass, { iterations: 1000 })
    expect(encrypted).toBe(true)
    expect(token.startsWith('v1e.')).toBe(true)

    const parsed = parseSyncInput(formatSyncLink(token, 'https://cerulean.example.com'))
    expect(parsed).toEqual({ kind: 'encrypted', token })

    const decrypted = await decryptSyncToken(token, pass, { iterations: 1000 })
    expect(decrypted).toEqual(SAMPLE_CUSTOM)

    await expect(decryptSyncToken(token, 'wrong-pass-0000', { iterations: 1000 })).rejects.toThrow(SyncShareError)

    // Flip a character inside the GCM auth tag (not the final padded base64url char) -> GCM must reject
    const idx = token.length - 6
    const flipped = token[idx] === 'A' ? 'Z' : 'A'
    const tampered = `${token.slice(0, idx)}${flipped}${token.slice(idx + 1)}`
    await expect(decryptSyncToken(tampered, pass, { iterations: 1000 })).rejects.toThrow(SyncShareError)
  })

  it('returns null for arbitrary non-sync text', () => {
    expect(parseSyncInput('')).toBeNull()
    expect(parseSyncInput('cerulean YCAJE YCP')).toBeNull()
    expect(parseSyncInput('https://example.com/#other=123')).toBeNull()
    expect(parseSyncInput('cerulean-sync:v1.not_valid_json')).toBeNull()
  })
})

describe('ISO/IEC 18004 QR code encoder', () => {
  it('produces valid decodable QR matrices with zero RS syndrome across small, medium, and encrypted sync links', async () => {
    const { token: plainToken } = await encodeSyncPayload(SAMPLE_YANDEX)
    const { token: encToken } = await encodeSyncPayload(SAMPLE_CUSTOM, 'test-pass-1234', { iterations: 1000 })

    const samples = [
      'HELLO',
      formatSyncLink(plainToken, 'https://cerulean-nine.vercel.app'),
      formatSyncLink(encToken, 'https://cerulean-nine.vercel.app')
    ]
    for (const payload of samples) {
      const matrix = encodeQrMatrix(payload)
      expect(matrix.modules.length).toBe(matrix.size * matrix.size)
      expect(decodeQrMatrix(matrix)).toBe(payload)
      const svg = qrSvgPath(matrix)
      expect(svg.viewBox).toBe(`0 0 ${matrix.size + 8} ${matrix.size + 8}`)
      expect(svg.d.length).toBeGreaterThan(20)
    }
  })
})

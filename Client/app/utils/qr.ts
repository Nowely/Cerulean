// Zero-dependency ISO/IEC 18004 Byte-mode QR Code encoder (ECC Level M, Versions 1–20, up to 666 UTF-8 bytes).
// Lazy-imported only when the user opens the sync share view so the main client bundle pays 0 bytes.

export interface QrMatrix {
  version: number
  size: number
  /** Row-major flat grid of length `size * size` (true = dark module) */
  modules: boolean[]
}

/** ISO/IEC 18004 Table 9 for Error Correction Level M, Versions 1–20:
 *  [ecPerBlock, group1Blocks, group1Data, group2Blocks, group2Data] */
const EC_M: readonly [number, number, number, number, number][] = [
  [10, 1, 16, 0, 0], // V1
  [16, 1, 28, 0, 0], // V2
  [26, 1, 44, 0, 0], // V3
  [18, 2, 32, 0, 0], // V4
  [24, 2, 43, 0, 0], // V5
  [16, 4, 27, 0, 0], // V6
  [18, 4, 31, 0, 0], // V7
  [22, 2, 38, 2, 39], // V8
  [22, 3, 36, 2, 37], // V9
  [26, 4, 43, 1, 44], // V10
  [30, 1, 50, 4, 51], // V11
  [22, 6, 36, 2, 37], // V12
  [22, 8, 37, 1, 38], // V13
  [24, 4, 40, 5, 41], // V14
  [24, 5, 41, 5, 42], // V15
  [28, 7, 45, 3, 46], // V16
  [28, 10, 46, 1, 47], // V17
  [26, 9, 43, 4, 44], // V18
  [26, 3, 44, 11, 45], // V19
  [26, 3, 41, 13, 42] // V20
]

/** Alignment pattern center coordinates per version (ISO/IEC 18004 Annex E) */
function alignmentCenters(version: number): number[] {
  if (version === 1) return []
  const count = Math.floor(version / 7) + 2
  const size = version * 4 + 17
  const step = Math.ceil((size - 13) / (count - 1) / 2) * 2
  const out = [6]
  for (let pos = size - 7; out.length < count; pos -= step) out.splice(1, 0, pos)
  return out
}

// ---------- GF(256) Reed-Solomon (primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 = 0x11D) ----------

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]!
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen)
  const rem = new Uint8Array(ecLen)
  for (const byte of data) {
    const factor = byte ^ rem[0]!
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) {
        rem[i] = rem[i]! ^ gfMul(gen[i + 1]!, factor)
      }
    }
  }
  return rem
}

// ---------- Bitstream & interleaving ----------

function selectVersion(byteLen: number): number {
  for (let v = 1; v <= EC_M.length; v++) {
    const [, g1b, g1d, g2b, g2d] = EC_M[v - 1]!
    const dataCap = g1b * g1d + g2b * g2d
    const countBits = v <= 9 ? 8 : 16
    const neededBytes = Math.ceil((4 + countBits + byteLen * 8) / 8)
    if (neededBytes <= dataCap) return v
  }
  throw new Error('Payload too large for QR code')
}

function buildCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const [ecLen, g1b, g1d, g2b, g2d] = EC_M[version - 1]!
  const dataCap = g1b * g1d + g2b * g2d
  const bits: number[] = []
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  // Byte mode indicator (0100) + character count
  push(0b0100, 4)
  push(bytes.length, version <= 9 ? 8 : 16)
  for (const b of bytes) push(b, 8)
  // Terminator (up to 4 zero bits) and pad to byte boundary
  const maxBits = dataCap * 8
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)
  const data = new Uint8Array(dataCap)
  let di = 0
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!
    data[di++] = b
  }
  // Pad bytes 0xEC, 0x11 alternating
  for (let p = 0; di < dataCap; p++) data[di++] = p % 2 === 0 ? 0xec : 0x11

  // Split into RS blocks & compute EC codewords
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let off = 0
  for (let i = 0; i < g1b; i++) {
    const blk = data.subarray(off, off + g1d)
    off += g1d
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecLen))
  }
  for (let i = 0; i < g2b; i++) {
    const blk = data.subarray(off, off + g2d)
    off += g2d
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecLen))
  }

  // Interleave data codewords, then EC codewords
  const total = dataCap + (g1b + g2b) * ecLen
  const out = new Uint8Array(total)
  let oi = 0
  const maxDataLen = Math.max(g1d, g2d)
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out[oi++] = blk[i]!
  }
  for (let i = 0; i < ecLen; i++) {
    for (const blk of ecBlocks) out[oi++] = blk[i]!
  }
  return out
}

// ---------- Matrix placement, format/version BCH, and mask evaluation ----------

function formatBits(mask: number): number {
  // ECC Level M indicator = 00
  const data = (0b00 << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits(version: number): number {
  let rem = version
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  return (version << 12) | rem
}

function createBaseMatrix(version: number): { size: number, dark: Uint8Array, func: Uint8Array } {
  const size = version * 4 + 17
  const dark = new Uint8Array(size * size)
  const func = new Uint8Array(size * size)
  const set = (r: number, c: number, isDark: boolean) => {
    const idx = r * size + c
    dark[idx] = isDark ? 1 : 0
    func[idx] = 1
  }

  // Finder patterns + 1-module white separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        set(r, c, inside && (border || core))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const centers = alignmentCenters(version)
  for (const cr of centers) {
    for (const cc of centers) {
      if ((cr === 6 && cc === 6) || (cr === 6 && cc === size - 7) || (cr === size - 7 && cc === 6)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          set(cr + dr, cc + dc, dist !== 1)
        }
      }
    }
  }

  // Reserve format info strips + fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      set(8, i, false)
      set(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, false)
  for (let i = 0; i < 7; i++) set(size - 1 - i, 8, false)
  set(size - 8, 8, true)

  // Version info (V7+)
  if (version >= 7) {
    const bits = versionBits(version)
    for (let i = 0; i < 18; i++) {
      const bit = ((bits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      set(a, b, bit)
      set(b, a, bit)
    }
  }

  return { size, dark, func }
}

function drawFormat(dark: Uint8Array, size: number, mask: number) {
  const bits = formatBits(mask)
  const bit = (i: number) => (bits >>> i) & 1
  for (let i = 0; i <= 5; i++) dark[8 * size + i] = bit(14 - i)
  dark[8 * size + 7] = bit(8)
  dark[8 * size + 8] = bit(7)
  dark[7 * size + 8] = bit(6)
  for (let i = 9; i < 15; i++) dark[(14 - i) * size + 8] = bit(14 - i)

  for (let i = 0; i < 8; i++) dark[8 * size + (size - 1 - i)] = bit(i)
  for (let i = 0; i < 7; i++) dark[(size - 1 - i) * size + 8] = bit(14 - i)
}

function maskBit(mask: number, r: number, c: number): boolean {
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

function penalty(dark: Uint8Array, size: number): number {
  let score = 0
  // Rule 1: runs of 5+ same-colored modules in rows and columns
  for (let r = 0; r < size; r++) {
    let runColor = dark[r * size]!
    let runLen = 1
    for (let c = 1; c < size; c++) {
      const v = dark[r * size + c]!
      if (v === runColor) runLen++
      else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = v
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }
  for (let c = 0; c < size; c++) {
    let runColor = dark[c]!
    let runLen = 1
    for (let r = 1; r < size; r++) {
      const v = dark[r * size + c]!
      if (v === runColor) runLen++
      else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = v
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }
  // Rule 2: 2x2 same-colored blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = dark[r * size + c]!
      if (v === dark[r * size + c + 1] && v === dark[(r + 1) * size + c] && v === dark[(r + 1) * size + c + 1]) {
        score += 3
      }
    }
  }
  // Rule 3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const isFinderRun = (arr: number[], i: number) =>
    (arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 && arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1
      && arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0)
    || (arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 && arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1
      && arr[i + 7] === 1 && arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1)
  const line = new Array<number>(size)
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) line[c] = dark[r * size + c]!
    for (let i = 0; i <= size - 11; i++) if (isFinderRun(line, i)) score += 40
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) line[r] = dark[r * size + c]!
    for (let i = 0; i <= size - 11; i++) if (isFinderRun(line, i)) score += 40
  }
  // Rule 4: dark/light balance
  let darkCount = 0
  for (const v of dark) darkCount += v
  const total = size * size
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total)
  score += k * 10
  return score
}

/** Encodes a UTF-8 string into an ISO/IEC 18004 QR Code matrix (ECC level M). */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const version = selectVersion(bytes.length)
  const codewords = buildCodewords(bytes, version)
  const { size, dark: base, func } = createBaseMatrix(version)

  // Place data bits in upward/downward 2-column zigzag right-to-left (skipping vertical timing col 6)
  let bitIdx = 0
  const totalBits = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        const idx = r * size + c
        if (func[idx]) continue
        let bit = 0
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1
          bitIdx++
        }
        base[idx] = bit
      }
    }
  }

  // Evaluate all 8 ISO masks and pick the lowest penalty
  let bestMask = 0
  let bestScore = Number.POSITIVE_INFINITY
  let bestGrid = base
  for (let m = 0; m < 8; m++) {
    const grid = new Uint8Array(base)
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c
        if (!func[idx] && maskBit(m, r, c)) grid[idx] = grid[idx]! ^ 1
      }
    }
    drawFormat(grid, size, m)
    const s = penalty(grid, size)
    if (s < bestScore) {
      bestScore = s
      bestMask = m
      bestGrid = grid
    }
  }
  void bestMask

  return {
    version,
    size,
    modules: Array.from(bestGrid, v => v === 1)
  }
}

/** Converts a QR matrix into a single compact SVG path string with optional quiet zone (default 4 modules). */
export function qrSvgPath(matrix: QrMatrix, quietZone = 4): { viewBox: string, d: string } {
  const total = matrix.size + quietZone * 2
  const parts: string[] = []
  for (let r = 0; r < matrix.size; r++) {
    let c = 0
    while (c < matrix.size) {
      if (!matrix.modules[r * matrix.size + c]) {
        c++
        continue
      }
      const start = c
      while (c < matrix.size && matrix.modules[r * matrix.size + c]) c++
      const width = c - start
      parts.push(`M${start + quietZone},${r + quietZone}h${width}v1h-${width}z`)
    }
  }
  return { viewBox: `0 0 ${total} ${total}`, d: parts.join('') }
}

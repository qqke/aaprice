import { validGtin } from "./gtin.mjs"

// Precomputed EAN-13 L/G/R 7-module bit patterns and parity table.
const LEFT_BITS = [
  [0,0,0,1,1,0,1], [0,0,1,1,0,0,1], [0,0,1,0,0,1,1], [0,1,1,1,1,0,1], [0,1,0,0,0,1,1],
  [0,1,1,0,0,0,1], [0,1,0,1,1,1,1], [0,1,1,1,0,1,1], [0,1,1,0,1,1,1], [0,0,0,1,0,1,1],
]
const RIGHT_BITS = LEFT_BITS.map((bits) => bits.map((b) => b ^ 1))
const G_BITS = RIGHT_BITS.map((bits) => [...bits].reverse())
const PARITY = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"]

function modules(code) {
  const bits = new Uint8Array(95)
  bits[0] = 1; bits[2] = 1
  const pattern = PARITY[Number(code[0])]
  let pos = 3
  for (let i = 1; i <= 6; i++) {
    const src = pattern[i - 1] === "L" ? LEFT_BITS[Number(code[i])] : G_BITS[Number(code[i])]
    for (let k = 0; k < 7; k++) bits[pos++] = src[k]
  }
  pos += 1 // 0
  bits[pos++] = 1; pos++; bits[pos++] = 1; pos++ // 1010
  for (let i = 7; i < 13; i++) {
    const src = RIGHT_BITS[Number(code[i])]
    for (let k = 0; k < 7; k++) bits[pos++] = src[k]
  }
  bits[92] = 1; bits[94] = 1
  return bits
}

export function printedJanCandidates(reads) {
  const values = [...new Set(reads.map(text => String(text || "").replace(/\s/g, "")).filter(s => /^\d{13}$/.test(s)))]
  const candidates = new Set(values)
  // Blur can affect opposite ends in different renderings. Only join observed
  // halves when their middle digits agree. The bars must still verify the result.
  for (const a of values) for (const b of values) {
    if (a.slice(3,10) === b.slice(3,10)) candidates.add(a.slice(0,6) + b.slice(6))
  }
  return [...candidates].filter(validGtin)
}

// Precompute bit-pattern sum & variance so each (start, end) correlation skips half the math.
function bitStats(bits, offset, length) {
  let a = 0
  for (let i = offset; i < offset + length; i++) a += bits[i]
  return { a, varA: length * a - a * a }
}

function fastCorrelation(bits, stats, scan, offset, length) {
  let b = 0, bb = 0, ab = 0
  for (let i = offset; i < offset + length; i++) {
    const s = scan[i]
    b += s
    bb += s * s
    if (bits[i]) ab += s
  }
  const denom = Math.sqrt(stats.varA * (length * bb - b * b)) || 1
  return (length * ab - stats.a * b) / denom
}

// Detect outer guard-bar dark transitions near box edges to anchor (start, end) search.
function detectOuterEdges(line, approxStart, approxEnd, margin) {
  const s0 = Math.max(0, Math.floor(approxStart - margin))
  const s1 = Math.min(line.length - 1, Math.ceil(approxStart + margin))
  const e0 = Math.max(0, Math.floor(approxEnd - margin))
  const e1 = Math.min(line.length - 1, Math.ceil(approxEnd + margin))
  let min = Infinity, max = -Infinity
  for (let i = s0; i <= e1; i++) {
    if (line[i] < min) min = line[i]
    if (line[i] > max) max = line[i]
  }
  const mid = (min + max) * 0.5
  if (max - min < 16) return null
  let firstBar = -1
  for (let i = s0; i <= s1; i++) if (line[i] > mid) { firstBar = i; break }
  let lastBar = -1
  for (let i = e1; i >= e0; i--) if (line[i] > mid) { lastBar = i + 1; break }
  if (firstBar < 0 || lastBar <= firstBar + 40) return null
  return { firstBar, lastBar }
}

// Compare the observed bars with the complete symbol, including every digit.
// Never generate a product code from the checksum or from a price.
export function matchesPrintedBars(canvas, box, code) {
  if (!validGtin(String(code)) || String(code).length !== 13) return false
  if (!canvas?.width || !box || box.right <= box.left || box.bottom <= box.top) return false
  const bits = modules(code)
  const fullStats = bitStats(bits, 0, 95)
  const digitStats = Array.from({ length: 12 }, (_, d) => {
    const offset = (d < 6 ? 3 : 8) + 7 * d
    return { offset, stats: bitStats(bits, offset, 7) }
  })
  const span = box.right - box.left
  const margin = Math.max(8, Math.min(16, Math.round(span * .06)))
  const left = Math.max(0, Math.floor(box.left - margin))
  const right = Math.min(canvas.width, Math.ceil(box.right + margin))
  const w = right - left
  if (w < 40) return false
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  const scan = new Float32Array(95)
  let agreements = 0

  const matchRange = (line, startMin, startMax, endMin, endMax) => {
    for (let start = startMin; start <= startMax; start += .5) {
      for (let end = endMin; end < endMax; end += .5) {
        const unit = (end - start) / 95
        if (unit <= 0) continue
        for (let i = 0; i < 95; i++) {
          const x = start + (i + .5) * unit
          const j = Math.floor(x)
          if (j < 0 || j + 1 >= w) continue
          scan[i] = line[j] + (line[j + 1] - line[j]) * (x - j)
        }
        if (fastCorrelation(bits, fullStats, scan, 0, 95) < .72) continue
        let min = 1
        for (let d = 0; d < 12; d++) {
          min = Math.min(min, fastCorrelation(bits, digitStats[d].stats, scan, digitStats[d].offset, 7))
          if (min < .62) break
        }
        if (min >= .62) return true
      }
    }
    return false
  }

  for (const fraction of [.2, .5, .8]) {
    const y = Math.max(1, Math.round(box.top + fraction * (box.bottom - box.top)))
    const px = ctx.getImageData(left, y - 1, w, 3).data
    const line = new Float32Array(w)
    for (let x = 0; x < w; x++) {
      line[x] = -(px[x * 4 + 1] + px[(x + w) * 4 + 1] + px[(x + 2 * w) * 4 + 1]) / 3
    }
    const approxStart = box.left - left
    const approxEnd = box.right - left
    const edges = detectOuterEdges(line, approxStart, approxEnd, margin)
    let matched = false
    if (edges) {
      matched = matchRange(
        line,
        Math.max(0, edges.firstBar - 2.5),
        Math.min(w - 2, edges.firstBar + 2.5),
        Math.max(1, edges.lastBar - 2.5),
        Math.min(w - 1, edges.lastBar + 2.5),
      )
    }
    if (!matched) {
      matched = matchRange(
        line,
        Math.max(0, approxStart - margin),
        approxStart + margin,
        approxEnd - margin,
        Math.min(w - 1, approxEnd + margin),
      )
    }
    if (matched && ++agreements === 2) return true
  }
  return false
}

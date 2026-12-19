import { validGtin } from "./gtin.mjs"

// Standard GS1 EAN/UPC 7-module encodings (sum of 4 run widths = 7).
const L_RUNS = [
  [3, 2, 1, 1], [2, 2, 2, 1], [2, 1, 2, 2], [1, 4, 1, 1], [1, 1, 3, 2],
  [1, 2, 3, 1], [1, 1, 1, 4], [1, 3, 1, 2], [1, 2, 1, 3], [3, 1, 1, 2],
]
const G_RUNS = L_RUNS.map((runs) => [...runs].reverse())
const PARITY_TO_FIRST = new Map([
  ["LLLLLL", "0"], ["LLGLGG", "1"], ["LLGGLG", "2"], ["LLGGGL", "3"], ["LGLLGG", "4"],
  ["LGGLLG", "5"], ["LGGGLL", "6"], ["LGLGLG", "7"], ["LGLGGL", "8"], ["LGGLGL", "9"],
])

// Decode one 4-run (2-space, 2-bar or vice versa) EAN digit using bar-growth-invariant
// edge-to-edge distances plus total bar/space balance.
function matchDigit(r0, r1, r2, r3, allowG) {
  const total = r0 + r1 + r2 + r3
  if (total <= 0) return null
  const scale = 7 / total
  const e1 = (r0 + r1) * scale
  const e2 = (r1 + r2) * scale
  const p0 = r0 * scale
  const p3 = r3 * scale

  let bestDigit = -1
  let bestParity = "L"
  let bestErr = 1.6

  for (let d = 0; d < 10; d++) {
    const l = L_RUNS[d]
    const errL = Math.abs(e1 - (l[0] + l[1])) + Math.abs(e2 - (l[1] + l[2])) + 0.5 * (Math.abs(p0 - l[0]) + Math.abs(p3 - l[3]))
    if (errL < bestErr) {
      bestErr = errL
      bestDigit = d
      bestParity = "L"
    }
    if (allowG) {
      const g = G_RUNS[d]
      const errG = Math.abs(e1 - (g[0] + g[1])) + Math.abs(e2 - (g[1] + g[2])) + 0.5 * (Math.abs(p0 - g[0]) + Math.abs(p3 - g[3]))
      if (errG < bestErr) {
        bestErr = errG
        bestDigit = d
        bestParity = "G"
      }
    }
  }
  return bestDigit >= 0 ? { digit: String(bestDigit), parity: bestParity } : null
}

function isGuard(runs, idx, count, expectedUnit) {
  let min = Infinity, max = 0
  for (let k = 0; k < count; k++) {
    const v = runs[idx + k]
    if (v < min) min = v
    if (v > max) max = v
  }
  return min >= expectedUnit * 0.35 && max <= expectedUnit * 2.1 && max <= min * 2.8
}

function tryDecodeRuns(runs, starts, width, y) {
  // Check EAN-13 (59 runs) and EAN-8 (43 runs) from each candidate start-guard run index.
  for (let i = 0; i + 43 <= runs.length; i += 2) {
    const startUnit = (runs[i] + runs[i + 1] + runs[i + 2]) / 3
    if (startUnit < 0.8 || !isGuard(runs, i, 3, startUnit)) continue

    // Check quiet zone before start guard (at least ~3.0 modules if not clipped at edge)
    if (i > 0 && runs[i - 1] < startUnit * 3.0) continue

    for (const digitCount of [12, 8]) {
      const totalRuns = digitCount === 12 ? 59 : 43
      if (i + totalRuns > runs.length) continue
      const endIdx = i + totalRuns
      if (endIdx < runs.length && runs[endIdx] < startUnit * 3.0) continue

      const half = digitCount / 2
      const centerIdx = i + 3 + half * 4
      const endGuardIdx = endIdx - 3
      const expectedTotalWidth = (digitCount === 12 ? 95 : 67) * startUnit
      const actualWidth = starts[endIdx] - starts[i]
      if (actualWidth < expectedTotalWidth * 0.55 || actualWidth > expectedTotalWidth * 1.65) continue

      const unit = actualWidth / (digitCount === 12 ? 95 : 67)
      if (!isGuard(runs, centerIdx, 5, unit) || !isGuard(runs, endGuardIdx, 3, unit)) continue

      let leftDigits = ""
      let parityPattern = ""
      let ok = true
      for (let d = 0; d < half; d++) {
        const base = i + 3 + d * 4
        const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], digitCount === 12 && d > 0)
        if (!m) { ok = false; break }
        leftDigits += m.digit
        parityPattern += m.parity
      }
      if (!ok) continue

      let rightDigits = ""
      for (let d = 0; d < half; d++) {
        const base = centerIdx + 5 + d * 4
        const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false)
        if (!m) { ok = false; break }
        rightDigits += m.digit
      }
      if (!ok) continue

      let code = ""
      if (digitCount === 12) {
        const first = PARITY_TO_FIRST.get(parityPattern)
        if (first !== undefined) {
          code = first + leftDigits + rightDigits
        } else {
          // Try reversed (upside-down barcode) check below.
          code = ""
        }
      } else {
        code = leftDigits + rightDigits
      }

      if (code && validGtin(code)) {
        return {
          rawValue: code,
          format: digitCount === 12 ? "ean_13" : "ean_8",
          boundingBox: { x: starts[i], y, width: actualWidth, height: 1 },
        }
      }
    }
  }
  return null
}

function scanRow(luma, width, y) {
  let min = 255, max = 0
  for (let x = 0; x < width; x++) {
    const v = luma[x]
    if (v < min) min = v
    if (v > max) max = v
  }
  if (max - min < 28) return null
  const threshold = (min + max) * 0.5

  const runs = []
  const starts = []
  let currentDark = luma[0] < threshold
  let runStart = 0
  for (let x = 1; x < width; x++) {
    const dark = luma[x] < threshold
    if (dark !== currentDark) {
      runs.push(x - runStart)
      starts.push(runStart)
      currentDark = dark
      runStart = x
    }
  }
  runs.push(width - runStart)
  starts.push(runStart)
  starts.push(width)

  if (runs.length < 43) return null

  // Forward scan (start on dark runs only: index 0 if row started dark, else index 1)
  const firstDark = luma[0] < threshold ? 0 : 1
  const fwdRuns = firstDark === 0 ? runs : runs.slice(1)
  const fwdStarts = firstDark === 0 ? starts : starts.slice(1)
  const forward = tryDecodeRuns(fwdRuns, fwdStarts, width, y)
  if (forward) return forward

  // Reverse scan (180-degree rotated barcode)
  const revRuns = runs.slice().reverse()
  const revStarts = new Array(revRuns.length + 1)
  revStarts[0] = 0
  for (let k = 0; k < revRuns.length; k++) revStarts[k + 1] = revStarts[k] + revRuns[k]
  const lastDark = (runs.length % 2 === 1 ? (luma[0] < threshold) : !(luma[0] < threshold))
  const revSliceRuns = lastDark ? revRuns : revRuns.slice(1)
  const revSliceStarts = lastDark ? revStarts : revStarts.slice(1)
  const reversed = tryDecodeRuns(revSliceRuns, revSliceStarts, width, y)
  if (reversed) {
    reversed.boundingBox.x = Math.max(0, width - reversed.boundingBox.x - reversed.boundingBox.width)
    return reversed
  }
  return null
}

/**
 * Pure standard-JS 1D EAN-13 / EAN-8 / UPC-A decoder operating directly on canvas luminance.
 * Returns BarcodeDetector-compatible items: [{ rawValue, format, boundingBox }].
 */
export function decodeEanFromCanvas(canvas, { requireConsensus = false } = {}) {
  const width = canvas?.width | 0
  const height = canvas?.height | 0
  if (width < 67 || height < 1) return []
  const ctx = canvas.getContext?.("2d", { willReadFrequently: true }) || canvas.getContext?.("2d")
  if (!ctx) return []
  const data = ctx.getImageData(0, 0, width, height).data
  const luma = new Uint8Array(width)
  const adjusted = new Uint8Array(width)
  const sums = new Uint32Array(width + 1)
  const radius = Math.max(12, Math.round(width / 36))

  // Keep two scanlines inside short shelf barcodes even on tall viewfinders.
  // Convert only sampled rows and reuse a single luminance buffer.
  const counts = new Map()
  const hits = new Map()
  const step = Math.max(1, Math.min(requireConsensus ? 9 : height, Math.ceil(height / 64)))
  const rows = []
  for (let y = Math.floor(height * 0.5); y < height; y += step) rows.push(y)
  for (let y = Math.floor(height * 0.5) - step; y >= 0; y -= step) rows.push(y)

  let previous
  for (const y of rows) {
    let identical = y !== rows[0]
    for (let i = 0, p = y * width * 4; i < width; i++, p += 4) {
      const value = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8
      if (value !== luma[i]) identical = false
      luma[i] = value
    }
    let match = identical ? previous : scanRow(luma, width, y)
    if (!identical && !match) {
      // Adapt the threshold along the row for labels partly in shadow.
      for (let x = 0; x < width; x++) sums[x + 1] = sums[x] + luma[x]
      for (let x = 0; x < width; x++) {
        const left = Math.max(0, x - radius), right = Math.min(width, x + radius + 1)
        adjusted[x] = (luma[x] + 5) * (right - left) < sums[right] - sums[left] ? 0 : 255
      }
      match = scanRow(adjusted, width, y)
    }
    previous = match
    if (!match) continue
    const n = (counts.get(match.rawValue) || 0) + 1
    counts.set(match.rawValue, n)
    if (!hits.has(match.rawValue)) hits.set(match.rawValue, match)
    else {
      const box = hits.get(match.rawValue).boundingBox
      box.y += (y - box.y) / n
    }
  }

  // Filter out single-scanline noise when multiple lines exist unless height is tiny.
  const minVotes = requireConsensus || height >= 24 ? 2 : 1
  const confirmed = [...hits.values()].filter((item) => (counts.get(item.rawValue) || 0) >= minVotes)
  if (confirmed.length) return confirmed
  // Fallback if only 1 scanline hit across the whole image (e.g. heavily tilted / thin barcode)
  return !requireConsensus && hits.size === 1 ? [...hits.values()] : []
}

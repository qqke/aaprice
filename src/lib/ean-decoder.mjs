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
    if (errL === 0) return { digit: String(d), parity: "L", error: 0 }
    if (errL < bestErr) {
      bestErr = errL
      bestDigit = d
      bestParity = "L"
    }
    if (allowG) {
      const g = G_RUNS[d]
      const errG = Math.abs(e1 - (g[0] + g[1])) + Math.abs(e2 - (g[1] + g[2])) + 0.5 * (Math.abs(p0 - g[0]) + Math.abs(p3 - g[3]))
      if (errG === 0) return { digit: String(d), parity: "G", error: 0 }
      if (errG < bestErr) {
        bestErr = errG
        bestDigit = d
        bestParity = "G"
      }
    }
  }
  return bestDigit >= 0 ? { digit: String(bestDigit), parity: bestParity, error: bestErr } : null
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

// Digits such as 2 and 8 have the same edge-to-edge distances. Reject
// readings that would require the printed bars to grow in one digit and
// shrink in another by more than two thirds of a module.
function consistentInk(runs, start, unit, parity, code) {
  let low = Infinity, high = -Infinity
  for (let d = 0; d < 12; d++) {
    const model = (parity[d] === "G" ? G_RUNS : L_RUNS)[code[d + 1]]
    const base = start + 3 + d * 4 + (d >= 6 ? 5 : 0)
    const balance = runs[base] - runs[base + 1] + runs[base + 2] - runs[base + 3]
    const expected = model[0] - model[1] + model[2] - model[3]
    const growth = (balance / unit - expected) * (d < 6 ? -.25 : .25)
    low = Math.min(low, growth)
    high = Math.max(high, growth)
    if (high - low > 2 / 3) return false
  }
  return true
}

function tryDecodeRuns(runs, starts, width, y, rescue, firstDark, live) {
  // Check EAN-13 (59 runs) and EAN-8 (43 runs) from each candidate start-guard run index.
  const minRuns = rescue ? 59 : 43
  for (let i = firstDark; i + minRuns <= runs.length; i += 2) {
    const startUnit = (runs[i] + runs[i + 1] + runs[i + 2]) / 3
    if (startUnit < 0.8) continue

    // Check quiet zone before start guard (at least ~3.0 modules if not clipped at edge)
    if (i > firstDark && runs[i - 1] < startUnit * 3.0) continue
    if (!isGuard(runs, i, 3, startUnit)) continue

    for (const digitCount of [12, 8]) {
      const totalRuns = digitCount === 12 ? 59 : 43
      if (i + totalRuns > runs.length) continue
      const endIdx = i + totalRuns
      if (endIdx < runs.length && runs[endIdx] < startUnit * 3.0) continue

      // Sharpening can create a false short EAN inside a longer code.
      // Only recover full, unclipped JAN-13 symbols at camera resolution.
      if (rescue && (digitCount !== 12 || starts[endIdx] - starts[i] < 166 ||
          starts[i] < 3 * startUnit || width - starts[endIdx] < 3 * startUnit)) continue

      const half = digitCount / 2
      const centerIdx = i + 3 + half * 4
      const endGuardIdx = endIdx - 3
      const expectedTotalWidth = (digitCount === 12 ? 95 : 67) * startUnit
      const actualWidth = starts[endIdx] - starts[i]
      if (actualWidth < expectedTotalWidth * 0.55 || actualWidth > expectedTotalWidth * 1.65) continue

      const unit = actualWidth / (digitCount === 12 ? 95 : 67)
      // Near two pixels per module, integer rounding alone can change
      // a digit and still pass the checksum. Only use interpolated edges.
      if (live && digitCount === 12 && actualWidth < 190 && !rescue) continue
      // A partial EAN-13 can look like a checksum-valid EAN-8. Its five
      // middle runs must also span five modules, not part of a digit.
      if (digitCount === 8) {
        if (Math.abs(starts[centerIdx + 5] - starts[centerIdx] - 5 * unit) > 1.25 * unit) continue
        // Interior digit gaps can be four modules wide. A real quiet zone
        // must be wider when the image contains ink on that side.
        if ((i > firstDark && runs[i - 1] < 4.5 * unit) ||
            (endIdx < runs.length - 1 && runs[endIdx] < 4.5 * unit)) continue
      }
      if (!isGuard(runs, centerIdx, 5, unit) || !isGuard(runs, endGuardIdx, 3, unit)) continue

      let error = 0
      let leftDigits = ""
      let parityPattern = ""
      let ok = true
      for (let d = 0; d < half; d++) {
        const base = i + 3 + d * 4
        const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], digitCount === 12 && d > 0)
        if (!m) { ok = false; break }
        error += m.error
        leftDigits += m.digit
        parityPattern += m.parity
      }
      if (!ok) continue

      let rightDigits = ""
      for (let d = 0; d < half; d++) {
        const base = centerIdx + 5 + d * 4
        const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false)
        if (!m) { ok = false; break }
        error += m.error
        rightDigits += m.digit
      }
      if (!ok) continue

      // A heavily distorted symbol may pass the checksum when read backwards.
      // For sharpened bars require a close fit across all encoded digits.
      if (rescue && error > (actualWidth < 190 ? 7.5 : 9)) continue
      if (live && !rescue && digitCount === 12 && error > (actualWidth < 200 ? 0 : 6)) continue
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
        if (live && digitCount === 12 && actualWidth < 190 && !consistentInk(runs, i, unit, parityPattern, code)) continue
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

function scanRow(luma, width, y, threshold, { runs, starts, live }, fractional = false) {
  runs.length = starts.length = 0
  let currentDark = luma[0] < threshold
  let runStart = 0
  for (let x = 1; x < width; x++) {
    const dark = luma[x] < threshold
    if (dark !== currentDark) {
      // A two-pixel module can lose half its width to integer rounding.
      // Interpolate crossings only on the signed, sharpened signal.
      const edge = fractional ? x - .5 + (threshold - luma[x - 1]) / (luma[x] - luma[x - 1]) : x
      runs.push(edge - runStart)
      starts.push(runStart)
      currentDark = dark
      runStart = edge
    }
  }
  runs.push(width - runStart)
  starts.push(runStart)
  starts.push(width)

  if (runs.length < (fractional ? 59 : 43)) return null

  // Forward scan (start on dark runs only: index 0 if row started dark, else index 1)
  const firstDark = luma[0] < threshold ? 0 : 1
  const forward = tryDecodeRuns(runs, starts, width, y, fractional, firstDark, live)
  if (forward) return forward

  // No later pass needs these run widths. Reverse in place and reflect
  // the existing edge coordinates instead of allocating three row copies.
  runs.reverse()
  const lastDark = currentDark ? 0 : 1
  for (let i = 0, j = runs.length; i <= j; i++, j--) {
    const left = starts[i]
    starts[i] = width - starts[j]
    starts[j] = width - left
  }
  const reversed = tryDecodeRuns(runs, starts, width, y, fractional, lastDark, live)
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
  const scratch = { runs: [], starts: [], live: requireConsensus }
  const luma = new Uint8Array(width)
  const adjusted = new Float32Array(width)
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
    let identical = y !== rows[0], low = 255, high = 0
    for (let i = 0, p = y * width * 4; i < width; i++, p += 4) {
      const value = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8
      if (value !== luma[i]) identical = false
      luma[i] = value
      if (value < low) low = value
      if (value > high) high = value
    }
    // The local threshold needs more than five levels of contrast too.
    if (high - low <= 5) { previous = null; continue }
    let match = identical ? previous : null
    if (!identical && high - low >= 28) match = scanRow(luma, width, y, (high + low) / 2, scratch)
    if (!identical && !match) {
      // Adapt the threshold along the row for labels partly in shadow.
      // A running window avoids building another full prefix-sum array.
      const windowSize = 2 * radius + 1
      let sum = 0
      for (let x = 0; x <= radius; x++) sum += luma[x]
      for (let x = 0; x < radius; x++) {
        adjusted[x] = luma[x] - sum / (x + radius + 1)
        sum += luma[x + radius + 1]
      }
      for (let x = radius; x < width - radius; x++) {
        adjusted[x] = luma[x] - sum / windowSize
        sum -= luma[x - radius]
        if (x + radius + 1 < width) sum += luma[x + radius + 1]
      }
      for (let x = width - radius; x < width; x++) {
        adjusted[x] = luma[x] - sum / (width - x + radius)
        sum -= luma[x - radius]
      }
      match = scanRow(adjusted, width, y, -5, scratch)
      // Rescue defocused phone frames without another full image or canvas.
      // Use only rows with stripe detail, and require independent scanline votes.
      if (!match && requireConsensus && scratch.runs.length >= 29 && high - low >= 32) {
        // Strong sharpening helps high-contrast blur, but can turn sensor
        // noise into bars. Sample local contrast, ignoring broad shadows.
        let strength = 1.3
        for (let x = 8; x < width; x += 4) {
          if (Math.abs(luma[x] - luma[x - 8]) >= 104) { strength = 2.6; break }
        }
        for (let x = 2; x < width - 2; x++) {
          adjusted[x] += strength * (luma[x] - (luma[x - 2] + luma[x + 2]) / 2)
        }
        match = scanRow(adjusted, width, y, 0, scratch, true)
      }
    }
    previous = match
    if (!match) continue
    const n = (counts.get(match.rawValue) || 0) + 1
    counts.set(match.rawValue, n)
    if (!hits.has(match.rawValue)) {
      hits.set(match.rawValue, match)
      // Short bars may intersect just one row of the coarse grid. Check
      // adjacent rows off that grid without rescanning the whole frame.
      if (requireConsensus && step >= 3 && (y - rows[0]) % step === 0) {
        const delta = Math.floor(step / 3)
        if (y >= delta) rows.push(y - delta)
        if (y + delta < height) rows.push(y + delta)
      }
    } else {
      const box = hits.get(match.rawValue).boundingBox
      box.y += (y - box.y) / n
    }
  }

  // Filter out single-scanline noise when multiple lines exist unless height is tiny.
  const minVotes = requireConsensus || height >= 24 ? 2 : 1
  const confirmed = [...hits.values()].filter(item => {
    // Consecutive pixels in a short crop provide weaker evidence than
    // spaced scanlines. Require one extra vote there and for narrow JANs.
    const extraVote = requireConsensus && item.format === "ean_13" &&
      ((step === 1 && height >= 24) || item.boundingBox.width < 190)
    return counts.get(item.rawValue) >= (extraVote ? 3 : minVotes)
  })
  if (confirmed.length) return confirmed
  // Fallback if only 1 scanline hit across the whole image (e.g. heavily tilted / thin barcode)
  return !requireConsensus && hits.size === 1 ? [...hits.values()] : []
}

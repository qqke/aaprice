// Locate groups of similarly sized, aligned ink shapes on a small working image.
// OCR only receives the corresponding crops from the original resolution.
export function findShelfAmountLines(source, options) {
  return prepareAmountLines(source)(options)
}

// The two threshold passes for a single exposure share the downscaled
// pixels, summed-area table and flood-fill buffers. Never reuse across frames.
export function prepareAmountLines(source) {
  if (!source?.width || !source?.height) return () => []
  const small = document.createElement("canvas")
  const scale = Math.min(1, 960 / Math.max(source.width, source.height), Math.sqrt(520000 / (source.width * source.height)))
  const w = small.width = Math.max(1, Math.round(source.width * scale))
  const h = small.height = Math.max(1, Math.round(source.height * scale))
  const ctx = small.getContext("2d", { willReadFrequently: true })
  ctx.drawImage(source, 0, 0, w, h)
  const pixels = ctx.getImageData(0, 0, w, h).data
  small.width = small.height = 0

  const gray = new Uint8Array(w * h)
  const stride = w + 1
  const integral = new Uint32Array(stride * (h + 1))
  for (let y = 0; y < h; y++) {
    let sum = 0
    const rowOff = y * w
    const intPrev = y * stride + 1
    const intCurr = (y + 1) * stride + 1
    for (let x = 0; x < w; x++) {
      const i = rowOff + x
      const p = i * 4
      const g = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8
      gray[i] = g
      sum += g
      integral[intCurr + x] = integral[intPrev + x] + sum
    }
  }

  // Pad ink with a 1px zero border so 8-neighbor flood fill never needs bounds checks or division.
  const padW = w + 2
  const ink = new Uint8Array(padW * (h + 2))
  const stack = []
  const frame = { w, h, scale, gray, stride, integral, padW, ink, stack }
  const find = options => groupAmountLines(frame, options)
  // Probe broad dark panels using the existing integral image. Narrow bars
  // and individual strokes rarely fill a whole patch on ordinary labels.
  find.darkPanel = () => {
    const size = Math.max(16, Math.round(w / 24))
    let patches = 0
    for (let y = size; y <= h; y += size) {
      for (let x = size; x <= w; x += size) {
        const end = y * stride + x, top = end - size * stride
        const sum = integral[end] - integral[end - size] - integral[top] + integral[top - size]
        if (sum < 125 * size * size && ++patches >= 4) return true
      }
    }
    return false
  }
  return find
}

// Only use a tilt supported by a full row of similarly sized digits.
function rowTilt(group, height) {
  if (group.length < 3) return 0
  const first = group[0], last = group.at(-1)
  const dx = last.left + last.right - first.left - first.right
  if (dx < 2 * height) return 0
  const slope = (last.top + last.bottom - first.top - first.bottom) / dx
  if (Math.abs(slope) < .07 || Math.abs(slope) > .36) return 0
  for (const s of group) {
    const rise = s.top + s.bottom - first.top - first.bottom
    if (Math.abs(rise - slope * (s.left + s.right - first.left - first.right)) > .24 * height) return 0
  }
  return Math.atan(slope)
}

function groupAmountLines(frame, { paired = false, limit = 4, separate = false, deskew = false, inverted = false } = {}) {
  const { w, h, scale, gray, stride, integral, padW, ink, stack } = frame
  // The flood fill visits and clears every ink pixel before returning.
  // Blurred strokes connect well before the centre of each digit fades.
  // Use a fraction of the local brightness to cut those weak connections.
  const threshold = separate ? .76 : 1
  const offset = separate ? 8 : 16
  // Local mean cannot exceed white. Skip integral-image lookups on
  // bright paper, and only flood-fill rows containing possible strokes.
  const ceiling = 255 * threshold - offset
  const activeRows = []
  const radius = Math.max(8, Math.round(w / 30))
  for (let y = 0; y < h; y++) {
    const top = y > radius ? y - radius : 0
    const bottom = y + radius + 1 < h ? y + radius + 1 : h
    const dy = bottom - top
    const topOff = top * stride
    const botOff = bottom * stride
    const grayOff = y * w
    const inkOff = (y + 1) * padW + 1
    let active = false
    for (let x = 0; x < w; x++) {
      const value = gray[grayOff + x]
      if (inverted ? value <= 155 : value >= ceiling) continue
      const left = x > radius ? x - radius : 0
      const right = x + radius + 1 < w ? x + radius + 1 : w
      const sum = integral[botOff + right] - integral[topOff + right] - integral[botOff + left] + integral[topOff + left]
      const area = (right - left) * dy
      if (inverted ? (value - 46) * area > sum :
        (value + offset) * area < sum * threshold) {
        ink[inkOff + x] = 1
        active = true
      }
    }
    if (active) activeRows.push(y)
  }

  const shapes = []
  for (const y of activeRows) {
    const base = (y + 1) * padW + 1
    for (let x = 0; x < w; x++) {
      const start = base + x
      if (!ink[start]) continue
      let count = 0, left = x, right = x, top = y, bottom = y, size = 1
      stack[0] = start
      // Fill a horizontal run at once. Only queue the starts of touching
      // runs above and below, including diagonals at both ends.
      while (size) {
        const idx = stack[--size]
        if (!ink[idx]) continue
        let a = idx, b = idx
        while (ink[a - 1]) a--
        while (ink[b + 1]) b++
        const row = idx / padW | 0
        const origin = row * padW + 1
        left = Math.min(left, a - origin)
        right = Math.max(right, b - origin)
        top = Math.min(top, row - 1)
        bottom = Math.max(bottom, row - 1)
        count += b - a + 1
        for (let j = a; j <= b; j++) ink[j] = 0
        for (let dy = -padW; dy <= padW; dy += 2 * padW) {
          const end = b + 1 + dy
          for (let j = a - 1 + dy; j <= end; j++) {
            if (!ink[j]) continue
            stack[size++] = j
            while (j < end && ink[j + 1]) j++
          }
        }
      }
      const height = bottom - top + 1, width = right - left + 1
      if (height >= 6 && height <= h * 0.65 && width >= height * 0.17 && width <= height * (separate ? 1.95 : 1.5) && count >= height * width * 0.12) {
        shapes.push({ left, right, top, bottom, height })
      } else if (deskew && height >= 12 && height <= h * .65 &&
          width <= height * 3.8 && count >= height * width * .22 && count <= height * width * .92 &&
          width > height * (separate ? 1.95 : 1.5)) {
        // Motion may merge every digit into one component. Only keep it
        // for the bounded, paired-price reader, never for standalone OCR.
        shapes.push({ left, right, top, bottom, height, joined: true })
      }
    }
  }

  shapes.sort((a, b) => b.height - a.height)
  const byLeft = [...shapes].sort((a, b) => a.left - b.left)
  const used = new Set(), lines = []

  // Binary search left bound to avoid O(N^2) full-array scans on dense shelves.
  function lowerBoundLeft(minLeft) {
    let lo = 0, hi = byLeft.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (byLeft[mid].left < minLeft) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  for (const anchor of shapes.slice(0, 96)) {
    if (used.has(anchor)) continue
    // The plastic rail beside a price can look like a tall leading 1.
    // Ignore mismatched heights when looking for separate large/small groups.
    const minH = anchor.height * (paired ? .86 : separate ? .78 : .68), maxH = anchor.height * (paired ? 1.16 : 1.25)
    const maxY = anchor.height * (paired ? .22 : deskew ? .76 : .55), spanX = 7 * anchor.height
    const minLeft = anchor.left - spanX, maxLeft = anchor.left + spanX
    let group = []
    for (let i = lowerBoundLeft(minLeft); i < byLeft.length && byLeft[i].left <= maxLeft; i++) {
      const s = byLeft[i]
      if (used.has(s) || s.height < minH || s.height > maxH || Math.abs(s.bottom - anchor.bottom) > maxY) continue
      if (group.length && s.left - group.at(-1).right > anchor.height * (separate ? .92 : .65)) {
        if (group.includes(anchor)) break
        group = []
      }
      group.push(s)
    }
    if (group.length > 7 || !group.includes(anchor)) continue
    const angle = deskew ? rowTilt(group, anchor.height) : 0
    if (deskew && !angle) {
      group = group.filter(s => Math.abs(s.bottom - anchor.bottom) <= .55 * anchor.height)
    }
    if (group.length < 2 && !anchor.joined) continue
    for (const s of group) used.add(s)
    const left = group[0].left, right = group.at(-1).right + 1
    let top = group[0].top, bottom = group[0].bottom
    const widths = []
    for (const s of group) {
      if (s.top < top) top = s.top
      if (s.bottom > bottom) bottom = s.bottom
      widths.push(s.right - s.left + 1)
    }
    widths.sort((a, b) => a - b)
    const typical = widths[widths.length >> 1]
    let regular = 0
    for (const s of group) {
      const width = s.right - s.left + 1
      if (width >= typical * 0.55 && width <= typical * 1.5 && width <= s.height) regular++
    }
    const score = Math.sqrt(anchor.height) * (anchor.joined ? 1 : regular / group.length * Math.min(regular, 4))
    const line = { x: left / scale, y: top / scale, width: (right - left) / scale, height: (bottom + 1 - top) / scale, score }
    if (angle) line.angle = angle
    if (group.some(s => s.joined)) line.joined = true
    lines.push(line)
  }
  return paired ? lines : lines.sort((a, b) => b.score - a.score).slice(0, limit)
}

export function makeAmountLineImage(source, line) {
  const crop = document.createElement("canvas")
  const scale = Math.min(4, 52 / Math.max(1, line.height))
  const width = Math.max(1, Math.round(line.width * scale)), height = Math.max(1, Math.round(line.height * scale))
  crop.width = width + 20; crop.height = height + 20
  const ctx = crop.getContext("2d", { alpha: false })
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, crop.width, crop.height)
  ctx.drawImage(source, line.x, line.y, line.width, line.height, 10, 10, width, height)
  return crop
}

// Match digit groups by their shape and relationship, before asking OCR for
// any numbers. Shelf labels often align the bottoms of different-sized prices.
export function amountPairs(lines, span) {
  const digits = lines.filter(l => l.width >= l.height && l.width <= 4.8 * l.height &&
    l.height >= span * .115 && l.height <= span * .75)
  const pairs = []
  for (const large of digits) {
    const h = large.height
    if (h < span * .18) continue
    for (const small of digits) {
      if (large === small || small.height < h * .28 || small.height > h * .88) continue
      const dx = Math.max(small.x - large.x - large.width, large.x - small.x - small.width)
      const dy = small.y - large.y - h
      const beside = dx >= 0 && dx <= h * 1.35 && Math.abs(dy + small.height) <= h * .26
      const below = dx <= -.4 * small.width && dy >= 0 && dy <= h * .75
      if (beside || below) pairs.push([large, small])
    }
  }
  return pairs.sort(([a], [b]) => b.height - a.height)
}

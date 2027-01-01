// Horizontal JAN symbols have repeated vertical edges across several adjacent scanlines.
export function findPhotoBarcodes(canvas) {
  const { width, height } = canvas
  if (width < 48 || height < 12) return []
  const pixels = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data
  const gray = new Uint8Array(width * height)
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (pixels[p] + 2 * pixels[p + 1] + pixels[p + 2]) >> 2
  const blocks = []
  const step = 8, strip = 5
  for (let y = 1; y + strip < height; y += strip) {
    let left = -1, end = 0
    function finish() {
      if (left < 0 || end - left < 48) return
      const mid = (y + 2) * width
      let peaks = 0, high = gray[mid + left], low = high, rising = true
      for (let x = left + 1; x < end; x++) {
        const value = gray[mid + x]
        if (rising) {
          if (value > high) high = value
          if (value < high - 14) { peaks++; low = value; rising = false }
        } else {
          if (value < low) low = value
          if (value > low + 14) { high = value; rising = true }
        }
      }
      if (peaks < 16 || peaks > 55) return
      const previous = blocks.findLast(b => b.bottom === y &&
        Math.abs(b.left - left) + Math.abs(b.right - end) < (end - left) * .32)
      if (previous) {
        previous.bottom = y + strip
        previous.left = Math.round((previous.left + left) / 2)
        previous.right = Math.round((previous.right + end) / 2)
      } else blocks.push({ left, right: end, top: y, bottom: y + strip })
    }
    for (let x = 1; x + step < width; x += step) {
      let across = 0, down = 0
      for (let yy = y; yy < y + strip; yy++) {
        const row = yy * width + x
        for (let dx = 0; dx < step; dx++) {
          const i = row + dx
          across += Math.abs(gray[i + 1] - gray[i - 1])
          down += Math.abs(gray[i + width] - gray[i - width])
        }
      }
      if (across > Math.max(9 * strip * step, down * 1.8)) {
        if (left < 0) left = x
        end = x + step
      } else if (left >= 0 && x - end >= step) { finish(); left = -1 }
    }
    finish()
  }
  const area = b => (b.bottom - b.top) * (b.right - b.left)
  const regions = blocks.filter(b => {
    const w = b.right - b.left, h = b.bottom - b.top
    return h >= 10 && w >= h * 2 && w <= h * 19
  }).sort((a, b) => area(b) - area(a))
  const distinct = []
  for (const region of regions) {
    const overlaps = distinct.some(b => {
      const w = Math.min(b.right - b.left, region.right - region.left)
      const overlap = Math.min(b.right, region.right) - Math.max(b.left, region.left)
      const verticalGap = Math.max(b.top, region.top) - Math.min(b.bottom, region.bottom)
      return overlap > .55 * w && verticalGap < .1 * (region.right - region.left)
    })
    if (overlaps) continue
    distinct.push(region)
    if (distinct.length === 24) break
  }
  return distinct.sort((a, b) => Math.abs(a.top - b.top) < Math.min(a.right - a.left, b.right - b.left) * .4 ? a.left - b.left : a.top - b.top)
}

// Limit horizontally adjacent labels by the midpoint of their barcode centers.
export function shelfLabelLimits(boxes, anchor, width) {
  if (!anchor) return [0, 1]
  const center = (anchor.left + anchor.right) / 2
  let left = 0, right = width
  for (const box of boxes) {
    if (box === anchor) continue
    const gap = Math.max(box.top - anchor.bottom, anchor.top - box.bottom)
    if (gap > Math.min(box.right - box.left, anchor.right - anchor.left) * .3) continue
    const boundary = (center + (box.left + box.right) / 2) / 2
    if (box.right <= anchor.left) left = Math.max(left, boundary)
    if (box.left >= anchor.right) right = Math.min(right, boundary)
  }
  return [left / width, right / width]
}

// A live frame includes extra pixels outside the JAN guide. Only split a
// single clearly aligned shelf. Stacked or overlapping tags remain ambiguous.
export function liveLabelGuide(guide, boxes, anchor, width) {
  if (!guide || !anchor || boxes.length < 2) return
  let left = guide.x, right = guide.x + guide.width
  for (const box of boxes) {
    if (box === anchor) continue
    const span = Math.min(anchor.right - anchor.left, box.right - box.left)
    if (span < 48 || Math.abs(box.top + box.bottom - anchor.top - anchor.bottom) > span * .45) return
    if (box.right < anchor.left) left = Math.max(left, (box.right + anchor.left) / (2 * width))
    else if (box.left > anchor.right) right = Math.min(right, (anchor.right + box.left) / (2 * width))
    else return
  }
  if (left * width > anchor.left + 2 || right * width < anchor.right - 2) return
  return { ...guide, x: left, width: right - left }
}

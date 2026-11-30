// Locate groups of similarly sized, aligned ink shapes on a small working image.
// OCR only receives the corresponding crops from the original resolution.
export function findShelfAmountLines(source) {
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
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      gray[i] = (pixels[i * 4] * 77 + pixels[i * 4 + 1] * 150 + pixels[i * 4 + 2] * 29) >> 8
      sum += gray[i]
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + sum
    }
  }
  const ink = new Uint8Array(w * h)
  const radius = Math.max(8, Math.round(w / 30))
  for (let y = 0; y < h; y++) {
    const top = Math.max(0, y - radius), bottom = Math.min(h, y + radius + 1)
    for (let x = 0; x < w; x++) {
      const left = Math.max(0, x - radius), right = Math.min(w, x + radius + 1)
      const sum = integral[bottom * stride + right] - integral[top * stride + right]
        - integral[bottom * stride + left] + integral[top * stride + left]
      ink[y * w + x] = gray[y * w + x] + 16 < sum / ((right - left) * (bottom - top))
    }
  }
  const shapes = []
  const stack = new Int32Array(w * h)
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start]) continue
    let count = 0, left = w, right = 0, top = h, bottom = 0, size = 1
    stack[0] = start
    ink[start] = 0
    while (size) {
      const i = stack[--size], x = i % w, y = Math.floor(i / w)
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
      count++
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const n = yy * w + xx
          if (ink[n]) { ink[n] = 0; stack[size++] = n }
        }
      }
    }
    const height = bottom - top + 1, width = right - left + 1
    if (height >= 6 && height <= h * 0.65 && width >= height * 0.17 && width <= height * 1.5 && count >= height * width * 0.12)
      shapes.push({ left, right, top, bottom, height })
  }
  shapes.sort((a, b) => b.height - a.height)
  const used = new Set(), lines = []
  // Bound alignment work on frames containing shelves full of dense fine print.
  for (const anchor of shapes.slice(0, 96)) {
    if (used.has(anchor)) continue
    const aligned = shapes.filter(s => !used.has(s) && s.height >= anchor.height * 0.68 && s.height <= anchor.height * 1.25
      && Math.abs(s.bottom - anchor.bottom) <= anchor.height * 0.55 && Math.abs(s.left - anchor.left) <= 7 * anchor.height)
      .sort((a, b) => a.left - b.left)
    let group = []
    for (const shape of aligned) {
      if (group.length && shape.left - group.at(-1).right > anchor.height * 0.65) {
        if (group.includes(anchor)) break
        group = []
      }
      group.push(shape)
    }
    if (group.length < 2 || group.length > 7 || !group.includes(anchor)) continue
    for (const s of group) used.add(s)
    const left = group[0].left, right = group.at(-1).right + 1
    const top = Math.min(...group.map(s => s.top)), bottom = Math.max(...group.map(s => s.bottom)) + 1
    const widths = group.map(s => s.right - s.left + 1).sort((a, b) => a - b)
    const typical = widths[Math.floor(widths.length / 2)]
    const regular = group.filter(s => {
      const width = s.right - s.left + 1
      return width >= typical * 0.55 && width <= typical * 1.5 && width <= s.height
    }).length
    const score = Math.sqrt(anchor.height) * regular / group.length * Math.min(regular, 4)
    lines.push({ x: left / scale, y: top / scale, width: (right - left) / scale, height: (bottom - top) / scale, score })
  }
  return lines.sort((a, b) => b.score - a.score).slice(0, 4)
}

export function makeAmountLineImage(source, line) {
  const crop = document.createElement("canvas")
  const scale = Math.min(4, 52 / line.height)
  const width = Math.max(1, Math.round(line.width * scale)), height = Math.max(1, Math.round(line.height * scale))
  crop.width = width + 20; crop.height = height + 20
  const ctx = crop.getContext("2d", { alpha: false })
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, crop.width, crop.height)
  ctx.drawImage(source, line.x, line.y, line.width, line.height, 10, 10, width, height)
  return crop
}

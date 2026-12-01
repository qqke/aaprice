// JAN-13 uses the EAN-13 left-digit patterns. The leading digit selects the
// parity of the next six digits, and the right half uses inverted L patterns.
const left = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"]
const parity = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"]
const invert = pattern => Array.from(pattern, bit => bit === "0" ? "1" : "0").join("")

function modules(code) {
  let bits = "101"
  for (let i = 1; i <= 6; i++) {
    const pattern = left[code[i]]
    bits += parity[code[0]][i - 1] === "L" ? pattern : invert([...pattern].reverse().join(""))
  }
  return Array.from(bits + "01010" + Array.from(code.slice(7), d => invert(left[d])).join("") + "101", Number)
}

export function printedJanCandidates(reads) {
  const values = [...new Set(reads.map(text => text.replace(/\s/g, "")).filter(s => /^\d{13}$/.test(s)))]
  const candidates = new Set(values)
  // Blur can affect opposite ends in different renderings. Only join observed
  // halves when their middle digits agree. The bars must still verify the result.
  for (const a of values) for (const b of values) {
    if (a.slice(3,10) === b.slice(3,10)) candidates.add(a.slice(0,6) + b.slice(6))
  }
  return [...candidates].filter(code => Array.from(code).reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 3 : 1), 0) % 10 === 0)
}

function correlation(bits, scan, offset, length) {
  let a = 0, b = 0, bb = 0, ab = 0
  for (let i = offset; i < offset + length; i++) {
    a += bits[i]; b += scan[i]; bb += scan[i] ** 2; ab += bits[i] * scan[i]
  }
  return (length * ab - a * b) / (Math.sqrt((length * a - a * a) * (length * bb - b * b)) || 1)
}

// Compare the observed bars with the complete symbol, including every digit.
// Never generate a product code from the checksum or from a price.
export function matchesPrintedBars(canvas, box, code) {
  const bits = modules(code), span = box.right - box.left
  const margin = Math.max(8, Math.min(16, Math.round(span * .06)))
  const left = Math.max(0, box.left - margin), right = Math.min(canvas.width, box.right + margin)
  const w = right - left
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  let agreements = 0
  for (const fraction of [.2, .5, .8]) {
    const y = Math.round(box.top + fraction * (box.bottom - box.top))
    const px = ctx.getImageData(left, y-1, w, 3).data
    const line = Float32Array.from({ length: w }, (_, x) => -(px[x*4+1] + px[(x+w)*4+1] + px[(x+2*w)*4+1]) / 3)
    const scan = new Float32Array(95)
    let matched = false
    for (let start = Math.max(0, box.left-left-margin); start <= box.left-left+margin && !matched; start += .5) {
      for (let end = box.right-left-margin; end < Math.min(w-1,box.right-left+margin); end += .5) {
        const unit = (end-start)/95
        for (let i = 0; i < 95; i++) {
          const x = start+(i+.5)*unit, j = Math.floor(x)
          scan[i] = line[j] + (line[j+1]-line[j])*(x-j)
        }
        if (correlation(bits,scan,0,95) < .72) continue
        let min = 1
        for (let d = 0; d < 12; d++) min = Math.min(min, correlation(bits,scan,(d < 6 ? 3 : 8)+7*d,7))
        if (min >= .62) { matched = true; break }
      }
    }
    if (matched && ++agreements === 2) return true
  }
  return false
}

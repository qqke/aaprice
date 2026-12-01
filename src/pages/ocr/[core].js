import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)

// Tesseract's worker selects one compatible LSTM core at startup.
export function getStaticPaths() {
  return ["lstm", "simd-lstm", "relaxedsimd-lstm"].map(variant => ({
    params: { core: `tesseract-core-${variant}.wasm.js` },
  }))
}

export async function GET({ params }) {
  const file = require.resolve(`tesseract.js-core/${params.core}`)
  return new Response(await readFile(file), { headers: { "Content-Type": "text/javascript" } })
}

import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"

const model = createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz")

export async function GET() {
  return new Response(await readFile(model), { headers: { "Content-Type": "application/gzip" } })
}

import {writeFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {createFetcher} from './crawl-national-stores.mjs'
import {collectMapProducts, fetchMapParents, parseMapProduct} from './lib/map-products.mjs'

const origin = 'https://map.lion.co.jp'
export function parseLionProduct(product, id) {
  return parseMapProduct(product, id, "lion", `${origin}/?product=${id}`, (child, parent) => {
    const image = child || parent
    return image.startsWith("//") ? "https:" + image : image.startsWith("https://") ? image : ""
  })
}

async function main() {
  const out = process.argv.find(a => a.startsWith('--out='))?.slice(6) || 'artifacts/products-round3-2026-10-22'
  const get = await createFetcher(`${out}/lion-cache`, process.argv.includes('--offline'), process.argv.includes('--resume'))
  const { total, ids } = await fetchMapParents(get, origin, { deduplicate: true })
  async function save({ rows, attempted, rejected, failures }) {
    await writeFile(`${out}/lion.json`, JSON.stringify(rows, null, 2))
    await writeFile(`${out}/lion-report.json`, JSON.stringify({generatedAt: new Date().toISOString(),
      catalogUrl: `${origin}/api/product`, listedParents: total, discoveredParents: ids.length,
      attempted, acceptedUniqueGtins: rows.length, rejected, failures,
      complete: attempted === total && !failures.length, databaseApplied: false,
      policy: 'Only explicit child JAN and child full names; no parent-only identity guesses',
      imagePolicy: 'Child image when supplied; otherwise official parent representative image, not a verified variant image'}, null, 2))
  }
  const complete = await collectMapProducts(ids, async id => {
    const payload = JSON.parse((await get(`${origin}/api/product/${id}`)).html)
    return parseLionProduct(payload, id)
  }, save, { label: "Lion", stopOn: /429/ })
  if (!complete || ids.length !== total) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {console.error(error.message); process.exitCode = 1})

import {writeFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {createFetcher} from './crawl-national-stores.mjs'
import {collectMapProducts, fetchMapParents, parseMapProduct} from './lib/map-products.mjs'
import {databaseProcess} from './sync-sundrug.mjs'

const origin = 'https://map.unicharm.co.jp'
export function parseUnicharmProduct(product, id) {
  return parseMapProduct(product, id, "unicharm", `${origin}/?product=${encodeURIComponent(id)}`, image => image.startsWith("https://") ? image : "")
}

async function main() {
  const out = process.argv.find(a => a.startsWith('--out='))?.slice(6) || 'artifacts/products-round4-2026-10-22'
  const get = await createFetcher(`${out}/unicharm-cache`, process.argv.includes('--offline'), true)
  const existing = new Set(JSON.parse(databaseProcess(process.env.AAPRICE_DB_URL,
    '\\set QUIET 1\n\\pset tuples_only on\n\\pset format unaligned\nselect json_agg(lpad(barcode,14,\'0\')) from public.products;')))
  const { total, ids, excludedParents } = await fetchMapParents(get, origin)
  async function save({ rows, attempted, rejected, failures }) {
    const fresh = rows.filter(r => !existing.has(r.barcode.padStart(14, '0')))
    await writeFile(`${out}/unicharm.json`, JSON.stringify(fresh, null, 2))
    await writeFile(`${out}/unicharm-report.json`, JSON.stringify({generatedAt: new Date().toISOString(),
      catalogUrl: `${origin}/api/product`, listedParents: total, validParents: ids.length, excludedParents,
      attempted, acceptedUniqueGtins: rows.length, newProducts: fresh.length, rejected, failures,
      complete: attempted === ids.length && !failures.length, databaseApplied: false,
      scope: 'Public store-locator catalog; not every historical Unicharm product'}, null, 2))
  }
  const complete = await collectMapProducts(ids, async id => {
    const payload = JSON.parse((await get(`${origin}/api/product/${encodeURIComponent(id)}`)).html)
    return parseUnicharmProduct(payload, id)
  }, save, { label: "Unicharm", stopOn: /429|403/, overwrite: true })
  if (!complete) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => {console.error(e.message); process.exitCode = 1})

import { mkdir, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { validateStore } from './crawl-national-stores.mjs'
import { buildImportSql } from './crawl-drugstores.mjs'

export async function crawlWelciaMain({ paged = false } = {}) {
  const limit = paged ? 500 : 3000
  const source = `https://store.welcia.co.jp/welcia/api/proxy2/shop/list?category=01&ex-code=only.prior&ignore-i18n=true&limit=${limit}`
  const out = `artifacts/drugstores-welcia-main${paged ? '-paged' : ''}-2026-09-13`
  const seen = new Set(), stores = []
  let expected
  do {
    const offset = seen.size
    const response = await fetch(paged || offset ? source + '&offset=' + offset : source)
    if (!response.ok) throw Error(`Welcia offset ${offset}: HTTP ${response.status}`)
    const { count, items } = await response.json()
    const total = Number(count?.total)
    if (count?.total == null || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(items) ||
        (expected !== undefined && expected !== total) || offset + items.length > total ||
        (offset < total && !items.length)) throw Error(`Incomplete Welcia listing at offset ${offset}`)
    expected = total
    for (const item of items) {
      const code = String(item.code ?? '')
      if (!code || seen.has(code)) throw Error(`Missing or repeated Welcia code at offset ${offset}: ${code}`)
      seen.add(code)
      if (item.status !== 'normal' || !item.coord?.lat || !item.coord?.lon) continue
      stores.push(validateStore({
        id: `welcia-01-${code}`, name: item.name, chain_name: 'ウエルシア', address: item.address_name,
        lat: Number(item.coord.lat), lng: Number(item.coord.lon), phone: item.phone || '',
        sourceUrl: `https://store.welcia.co.jp/welcia/?shop=${code}`,
        coordinateEvidence: 'Official Welcia API coord', collectedAt: new Date().toISOString(),
      }))
    }
  } while (seen.size < expected)
  const report = { source, expected, discovered: seen.size, accepted: stores.length,
    pending: seen.size - stores.length, enumerationComplete: true, applied: false }
  await mkdir(out, { recursive: true })
  for (const [name, data] of Object.entries({ 'stores.json': stores, 'report.json': report })) {
    await writeFile(`${out}/${name}`, JSON.stringify(data, null, 2))
  }
  await writeFile(`${out}/import.sql`, buildImportSql([], stores))
  console.log(JSON.stringify(report))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await crawlWelciaMain()

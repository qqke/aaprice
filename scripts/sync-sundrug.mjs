import { catalogGtin } from "../src/lib/gtin.mjs"
import { spawnSync } from "node:child_process"
import { pathToFileURL } from "node:url"

const ENDPOINT = "https://sundrug-online.com/products.json"
const PAGE_SIZE = 250
const BATCH_SIZE = 2
const BATCH_DELAY_MS = 1_100
const MAX_PAGE = 100
const MINIMUM_CATALOG_SIZE = 10_000

const text = (value) => String(value ?? "").replace(/\s+/g, " ").trim()
const variantPack = (value) => /^(?:Default Title|\d+)$/i.test(text(value)) ? "" : text(value)
const sourceCategory = (product) => {
  const ignored = /^(?:NEW|常温|メーカー直送|【セルフメディケーション税制対象】)$/
  return text(product?.product_type) || (Array.isArray(product?.tags) ? product.tags.map(text).filter((tag) => tag && !ignored.test(tag)).at(-1) : "") || ""
}
const plainDescription = (value) => text(String(value || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ")).slice(0, 2000)

const barcodeOf = (variant, product) => {
  const candidates = [variant?.barcode, variant?.sku, product?.handle]
  return candidates.map(text).find((value) => /^\d{8,14}$/.test(value)) || ""
}

export function normalizeProduct(product) {
  const name = text(product?.title)
  const brand = text(product?.vendor)
  const category = sourceCategory(product)
  const description = plainDescription(product?.body_html)
  const imageUrl = text(product?.images?.[0]?.src)

  if (!name) return []

  return (product?.variants || []).flatMap((variant) => {
    const barcode = barcodeOf(variant, product)
    if (!barcode) return []
    return [{
      barcode,
      name,
      brand,
      pack: variantPack(variant?.title),
      category,
      description,
      imageUrl: /^https?:\/\//i.test(imageUrl) ? imageUrl : "",
    }]
  })
}

export function csvCell(value) {
  const raw = value === true ? "true" : value === false ? "false" : String(value ?? "").replace(/[\r\n]+/g, " ")
  return `"${raw.replaceAll('"', '""')}"`
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

async function fetchPage(page) {
  const url = `${ENDPOINT}?limit=${PAGE_SIZE}&page=${page}`
  let lastError

  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`)
        error.retryAfter = Number(response.headers.get("retry-after")) || 0
        throw error
      }
      const payload = await response.json()
      if (!Array.isArray(payload?.products)) throw new Error("invalid product payload")
      return payload.products
    } catch (error) {
      lastError = error
      if (attempt < 6) {
        const retryAfterMs = (Number(error.retryAfter) || 0) * 1_000
        await wait(Math.max(retryAfterMs, attempt * 2_000))
      }
    }
  }

  throw new Error(`Sandrug page ${page} failed: ${lastError?.message || lastError}`)
}

export async function fetchCatalog() {
  const products = []
  let reachedSourceLimit = true

  for (let firstPage = 1; firstPage <= MAX_PAGE; firstPage += BATCH_SIZE) {
    const pages = await Promise.all(
      Array.from(
        { length: Math.min(BATCH_SIZE, MAX_PAGE - firstPage + 1) },
        (_, index) => fetchPage(firstPage + index),
      ),
    )
    const finalPage = pages.findIndex((page) => page.length < PAGE_SIZE)
    const includedPages = finalPage === -1 ? pages : pages.slice(0, finalPage + 1)
    products.push(...includedPages.flat())
    process.stdout.write(`\rFetched ${products.length.toLocaleString("en-US")} catalog products`)
    if (finalPage !== -1) {
      reachedSourceLimit = false
      break
    }
    await wait(BATCH_DELAY_MS)
  }

  process.stdout.write("\n")
  if (reachedSourceLimit) console.warn(`Sandrug source reached its ${MAX_PAGE * PAGE_SIZE} product pagination limit`)
  return products
}

export function buildRows(products) {
  const rows = new Map()
  let rejectedVariants = 0
  for (const product of products) {
    const normalized = normalizeProduct(product)
    rejectedVariants += (product?.variants?.length || 0) - normalized.length
    for (const row of normalized) rows.set(catalogGtin(row.barcode) ?? row.barcode, row)
  }
  return { rows: [...rows.values()], rejectedVariants }
}

export function databaseProcess(databaseUrl, input) {
  let parsed
  try {
    parsed = new URL(databaseUrl)
  } catch {
    throw new Error("AAPRICE_DB_URL must be a valid PostgreSQL URL")
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("AAPRICE_DB_URL must use the postgresql protocol")
  }

  const args = [
    "-X",
    "--no-password",
    "-v", "ON_ERROR_STOP=1",
    "-h", parsed.hostname,
    "-p", parsed.port || "5432",
    "-U", decodeURIComponent(parsed.username),
    "-d", parsed.pathname.slice(1) || "postgres",
  ]
  const result = spawnSync("psql", args, {
    env: {
      ...process.env,
      PGPASSWORD: decodeURIComponent(parsed.password),
      PGSSLMODE: parsed.searchParams.get("sslmode") || "require",
      PGCONNECT_TIMEOUT: "15",
    },
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })

  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr.trim() || `psql exited with ${result.status}`)
  return result.stdout.trim()
}

export function syncSql(rows) {
  const header = "barcode,name,brand,pack,category,description,image_url"
  const csv = rows.map((row) => [
    row.barcode,
    row.name,
    row.brand,
    row.pack,
    row.category,
    row.description,
    row.imageUrl,
  ].map(csvCell).join(",")).join("\n")

  return `\\set QUIET 1
begin;

create temp table sundrug_sync_stage (
  barcode text primary key,
  name text not null,
  brand text not null,
  pack text not null,
  category text not null,
  description text not null,
  image_url text not null
) on commit drop;

copy sundrug_sync_stage (barcode, name, brand, pack, category, description, image_url)
from stdin with (format csv, header true);
${header}
${csv}
\\.

update public.products as product
set
  name = stage.name,
  brand = coalesce(nullif(stage.brand, ''), product.brand),
  pack = case when stage.pack <> '' then stage.pack when product.pack ~ '^\\d+$' then '' else product.pack end,
  category = coalesce(nullif(stage.category, ''), product.category),
  description = coalesce(nullif(stage.description, ''), product.description),
  image_url = coalesce(nullif(stage.image_url, ''), product.image_url),
  catalog_source = 'sundrug',
  last_seen_at = now()
from sundrug_sync_stage as stage
where product.id = public.resolve_catalog_product_id(stage.barcode)
  and (
    product.last_seen_at is null
    or product.last_seen_at < now() - interval '20 hours'
    or row(product.name, product.brand, product.pack, product.category, product.description, product.image_url, product.catalog_source) is distinct from row(
      stage.name,
      coalesce(nullif(stage.brand, ''), product.brand),
      case when stage.pack <> '' then stage.pack when product.pack ~ '^\\d+$' then '' else product.pack end,
      coalesce(nullif(stage.category, ''), product.category),
      coalesce(nullif(stage.description, ''), product.description),
      coalesce(nullif(stage.image_url, ''), product.image_url),
      'sundrug'
    )
  );

insert into public.products (id, barcode, name, brand, pack, category, description, image_url, catalog_source, last_seen_at)
select barcode, barcode, name, brand, pack, category, description, image_url, 'sundrug', now()
from sundrug_sync_stage as stage
where not exists (
  select 1 from public.products as product where (product.barcode = stage.barcode or public.catalog_gtin(product.barcode) = public.catalog_gtin(stage.barcode))
) on conflict do nothing;

commit;
`
}

async function main() {
  const dryRun = process.argv.includes("--dry-run")
  const databaseUrl = process.env.AAPRICE_DB_URL
  if (!dryRun) {
    if (!databaseUrl) throw new Error("AAPRICE_DB_URL is required unless --dry-run is used")
    databaseProcess(databaseUrl, "select 1;")
    console.log("Database connection verified; starting catalog fetch")
  }
  const products = await fetchCatalog()
  const { rows, rejectedVariants } = buildRows(products)

  console.log(`Normalized ${rows.length.toLocaleString("en-US")} variants`)
  console.log(`Rejected ${rejectedVariants.toLocaleString("en-US")} variants with missing names/JANs`)
  if (rows.length < MINIMUM_CATALOG_SIZE) {
    throw new Error(`Catalog safety check failed: expected at least ${MINIMUM_CATALOG_SIZE.toLocaleString("en-US")} rows`)
  }
  if (dryRun) {
    console.log("Dry run complete: no database connection, writes or alerts queued")
    return
  }

  console.log(databaseProcess(databaseUrl, syncSql(rows)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message || error)
    process.exitCode = 1
  })
}

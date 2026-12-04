import { barcodeForms, catalogGtin } from "./gtin.mjs"
import { authRedirectUrl } from "./paths.mjs"

const runtimeConfig = globalThis.__APriceConfig || {}
const SUPABASE_URL = String(import.meta.env?.PUBLIC_SUPABASE_URL || runtimeConfig.supabaseUrl || "").trim()
const SUPABASE_ANON_KEY = String(import.meta.env?.PUBLIC_SUPABASE_ANON_KEY || runtimeConfig.supabaseAnonKey || "").trim()
export const turnstileSiteKey = String(import.meta.env?.PUBLIC_TURNSTILE_SITE_KEY || runtimeConfig.turnstileSiteKey || "").trim()
export const turnstileEnabled = Boolean(turnstileSiteKey && String(import.meta.env?.PUBLIC_DISABLE_TURNSTILE || "0") !== "1")

export const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY)

let clientPromise

function ensureConfigured() {
  if (!supabaseConfigured) throw new Error("尚未配置 Supabase 环境变量")
}

async function getClient() {
  ensureConfigured()
  clientPromise ||= import("@supabase/supabase-js").then(({ createClient }) => createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  }))
  return clientPromise
}

function buildUrl(path, query = {}) {
  ensureConfigured()
  const url = new URL(`${SUPABASE_URL.replace(/\/$/, "")}/rest/v1/${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value))
  }
  return url
}

async function request(path, { method = "GET", query, body, token, prefer, signal } = {}) {
  const response = await fetch(buildUrl(path, query), {
    method,
    signal: signal || AbortSignal.timeout(15000),
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token || SUPABASE_ANON_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  if (!response.ok) {
    let message = text || `Supabase request failed with ${response.status}`
    try {
      const parsed = JSON.parse(text)
      message = parsed.message || parsed.error_description || parsed.details || message
    } catch {}
    throw new Error(message)
  }
  return text ? JSON.parse(text) : null
}

const rpc = (name, body = {}, token = "") => request(`rpc/${name}`, { method: "POST", body, token, prefer: "return=representation" })
const insert = (table, body, token = "") => request(table, { method: "POST", body, token, prefer: "return=representation" })
const TELEMETRY_SESSION_KEY = "aprice:telemetry-session"

function getTelemetrySessionId() {
  if (typeof window === "undefined") return ""
  let sessionId
  try { sessionId = sessionStorage.getItem(TELEMETRY_SESSION_KEY) } catch {}
  sessionId ||= crypto.randomUUID()
  try { sessionStorage.setItem(TELEMETRY_SESSION_KEY, sessionId) } catch {}
  return sessionId
}

async function requireSession() {
  const session = await getSession()
  if (!session?.user) throw new Error("请先登录后再操作")
  return session
}

const escapeIlike = (value) => String(value || "")
  .replace(/\\/g, "\\\\")
  .replace(/%/g, "\\%")
  .replace(/_/g, "\\_")
  .replace(/'/g, "''")

export function parseCommercialOfferRows(value) {
  const lines = String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const items = lines.map((line) => {
    const [product_id = "", destination_url = ""] = line.split(/\s+/, 2)
    try {
      if (!product_id || new URL(destination_url).protocol !== "https:") throw new Error()
    } catch { throw new Error("每行填写商品 ID 和 HTTPS 链接，最多 100 行。") }
    return { product_id, destination_url }
  })
  if (!items.length || items.length > 100 || new Set(items.map((item) => item.product_id)).size !== items.length) {
    throw new Error("每行填写不重复的商品 ID 和 HTTPS 链接，最多 100 行。")
  }
  return items
}

export async function searchProducts(term = "", limit = 30, { offset = 0, curated = false } = {}) {
  const boundedLimit = Math.max(1, Math.min(Math.trunc(Number(limit)) || 30, 500))
  const boundedOffset = Number.isSafeInteger(Number(offset)) ? Math.max(0, Number(offset)) : 0
  const value = String(term || "").trim()
  if (!value && curated) {
    try { return await rpc("fetch_public_ranked_products", { payload: { limit: Math.min(boundedLimit, 100), offset: boundedOffset } }) }
    catch { /* Keep the full catalog available if discovery ranking is unavailable. */ }
  }
  const query = {
    select: "*",
    order: "last_seen_at.desc.nullslast,updated_at.desc,id.asc",
    limit: boundedLimit,
    offset: boundedOffset,
  }
  if (value) {
    const pattern = `%${escapeIlike(value)}%`
    const barcode = value.replace(/\D/g, "")
    const filters = [`name.ilike.${pattern}`, `brand.ilike.${pattern}`, `category.ilike.${pattern}`]
    if (barcode) filters.push(`barcode.ilike.%${barcode}%`)
    if (value === barcode) {
      const aliases = barcodeForms(barcode).filter(form => form !== barcode)
      if (aliases.length) filters.push(`barcode.in.(${aliases.join(",")})`)
    }
    query.or = `(${filters.join(",")})`
  }
  return request("products", { query })
}

export async function fetchProductByBarcode(value) {
  const barcode = String(value || "").replace(/\D/g, "")
  if (!barcode) return null
  const forms = barcodeForms(barcode)
  const filter = forms.length === 1 ? `eq.${barcode}` : `in.(${forms.join(",")})`
  const rows = await request("products", {
    query: { select: "*", barcode: filter },
  })
  return selectBarcodeMatch(barcode, rows)
}

function selectBarcodeMatch(barcode, rows) {
  if (!rows?.length) return null
  if (rows.length === 1) return rows[0]
  const exact = rows.filter(product => product.barcode === barcode)
  if (exact.length === 1) return exact[0]
  throw new Error("条码对应多个历史商品，请按商品名搜索并核对包装")
}

// The caller supplies at most 64 distinct shelf rows per lookup. Group padded
// equivalents together, preserving exact-match precedence for legacy catalog rows.
export async function fetchShelfProducts(codes) {
  const forms = [...new Set(codes.flatMap(barcodeForms))]
  const grouped = new Map()
  const limit = 256
  for (let offset = 0; forms.length; offset += limit) {
    const page = await request("products", { query: { select: "id,name,barcode", barcode: `in.(${forms.join(",")})`, order: "id", limit, offset } })
    for (const product of page) {
      const key = catalogGtin(product.barcode)
      if (!grouped.has(key)) grouped.set(key, [])
      grouped.get(key).push(product)
    }
    if (page.length < limit) break
  }
  return new Map(codes.map(code => {
    try { return [code, { product: selectBarcodeMatch(code, grouped.get(catalogGtin(code))) }] }
    catch (error) { return [code, { error: error.message }] }
  }))
}

export async function registerScannedProduct(barcode) {
  const session = await requireSession()
  if (!/^\d{8}$|^\d{12,14}$/.test(String(barcode))) throw new Error("请提供有效的商品条码")
  return rpc("register_scanned_product", { payload: { barcode: String(barcode) } }, session.access_token)
}

export async function fetchProductById(id, { signal } = {}) {
  if (!id) return null
  const rows = await request("products", { signal, query: { select: "*", id: `eq.${id}`, limit: 1 } })
  return rows?.[0] || null
}

export async function fetchProductsByIds(ids = []) {
  const values = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))].slice(0, 500)
  if (!values.length) return []
  const quoted = values.map((id) => `"${id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")
  return request("products", { query: { select: "*", id: `in.(${quoted})`, limit: values.length } })
}

export async function searchStores(term = "", limit = 100, offset = 0, { location, physicalOnly = false } = {}) {
  return rpc("search_public_stores", { payload: {
    query: String(term || "").trim(), limit: Math.max(1, Math.min(Math.trunc(Number(limit)) || 100, 500)),
    offset: Math.max(0, Math.min(1_000_000, Math.trunc(Number(offset)) || 0)), physical_only: physicalOnly,
    ...(location && Number.isFinite(location.lat) && Number.isFinite(location.lng) ? { lat: location.lat, lng: location.lng } : {}),
  } })
}

export async function fetchStoresByIds(ids = []) {
  const values = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))].slice(0, 500)
  if (!values.length) return []
  const pages = await Promise.all(Array.from({ length: Math.ceil(values.length / 100) }, (_, page) => {
    const batch = values.slice(page * 100, (page + 1) * 100)
    const quoted = batch.map((id) => `"${id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")
    return request("stores", { query: { select: "*", id: `in.(${quoted})`, limit: batch.length } })
  }))
  return pages.flat()
}

export async function fetchPricesForProduct(productId, { token, lat, lng, limit = 120 } = {}) {
  if (!token) throw new Error("请先登录后再查询门店价格")
  const rows = await request("rpc/fetch_product_prices", {
    method: "POST",
    token,
    body: {
      payload: {
        product_id: productId,
        limit,
        ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : {}),
      },
    },
  })
  return Array.isArray(rows) ? rows : []
}

export async function fetchPublicPricePreview(productId) {
  if (!productId) return null
  const rows = await rpc("fetch_public_product_price_preview", { payload: { product_id: productId } })
  const row = Array.isArray(rows) ? rows[0] : rows
  if (!row || !Number.isFinite(Number(row.min_price_yen))) return null
  return {
    minPrice: Number(row.min_price_yen),
    storeCount: Number(row.store_count) || 0,
    latestCollectedAt: row.latest_collected_at || null,
  }
}

export async function fetchPublicCatalogPricePreviews(productIds = []) {
  const ids = [...new Set(productIds.map(String).filter(Boolean))].slice(0, 100)
  if (!ids.length) return {}
  const rows = await rpc("fetch_public_catalog_price_previews", { payload: { product_ids: ids } })
  return Object.fromEntries((Array.isArray(rows) ? rows : []).map((row) => [String(row.product_id), {
    minPrice: Number(row.min_price_yen),
    storeCount: Number(row.store_count) || 0,
    latestCollectedAt: row.latest_collected_at || null,
  }]))
}

export async function recordTelemetryEvent(eventName, properties = {}) {
  if (!supabaseConfigured || typeof window === "undefined") return
  const session = await getSession().catch(() => null)
  await rpc("record_telemetry_event", { payload: { event_name: eventName, session_id: getTelemetrySessionId(), properties } }, session?.access_token)
}

export async function fetchCommercialOffers(productIds = []) {
  if (!supabaseConfigured) return []
  const result = await rpc("fetch_commercial_offers", { payload: { product_ids: productIds.map(String).filter(Boolean).slice(0, 100) } })
  return Array.isArray(result) ? result : []
}

export async function recordCommercialClick(offerId, source) {
  if (!offerId || !["product", "compare"].includes(source)) throw new Error("商业链接参数无效")
  const session = await getSession().catch(() => null)
  const url = await rpc("record_commercial_click", { payload: { offer_id: offerId, session_id: getTelemetrySessionId(), source } }, session?.access_token)
  if (typeof url !== "string" || !url.startsWith("https://")) throw new Error("商业链接暂不可用")
  return url
}

export async function getSession() {
  if (!supabaseConfigured) return null
  const supabase = await getClient()
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session || null
}

export async function signInWithEmailPassword(email, password, captchaToken = "") {
  const supabase = await getClient()
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: { captchaToken: captchaToken || undefined },
  })
  if (error) throw error
  return data.session
}

export async function signUpWithEmailPassword(email, password, captchaToken = "", returnPath = "") {
  const supabase = await getClient()
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      captchaToken: captchaToken || undefined,
      emailRedirectTo: typeof window === "undefined" ? undefined : authRedirectUrl(window.location.origin, returnPath),
    },
  })
  if (error) throw error
  if (Array.isArray(data?.user?.identities) && data.user.identities.length === 0) throw new Error("该邮箱已经注册")
  return data
}

export async function sendPasswordResetEmail(email, captchaToken = "", returnPath = "") {
  const supabase = await getClient()
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    captchaToken: captchaToken || undefined,
    redirectTo: typeof window === "undefined" ? undefined : authRedirectUrl(window.location.origin, returnPath, "reset"),
  })
  if (error) throw error
}

export async function updatePassword(password) {
  const supabase = await getClient()
  const { data, error } = await supabase.auth.updateUser({ password })
  if (error) throw error
  return data
}

export async function changePassword(currentPassword, password) {
  const supabase = await getClient()
  const { data, error } = await supabase.auth.updateUser({ current_password: currentPassword, password })
  if (error) throw error
  return data
}

export async function signOut() {
  const supabase = await getClient()
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

export async function subscribeAuthState(callback) {
  if (!supabaseConfigured) return () => {}
  const supabase = await getClient()
  const { data } = supabase.auth.onAuthStateChange((_event, session) => callback(session))
  return () => data.subscription.unsubscribe()
}

export async function fetchCurrentProfile() {
  const session = await requireSession()
  const rows = await request("profiles", {
    token: session.access_token,
    query: { select: "id,email,full_name,role,created_at,updated_at", id: `eq.${session.user.id}`, limit: 1 },
  })
  return rows?.[0] || { id: session.user.id, email: session.user.email, role: "user" }
}

export async function deleteAccount() {
  const session = await requireSession()
  const response = await fetch(`${SUPABASE_URL.replace(/\/$/, "")}/functions/v1/delete-account`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "DELETE" }),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    throw new Error(result.error || "账户删除失败")
  }
}

export async function fetchPersonalLogs(userId, { limit = 200, offset = 0 } = {}) {
  const session = await requireSession()
  return request("user_price_logs", {
    token: session.access_token,
    query: { select: "*,products:product_id(*),stores:store_id(*)", user_id: `eq.${userId || session.user.id}`, order: "created_at.desc,id.desc", limit: Math.max(1, Math.min(Math.trunc(Number(limit)) || 200, 200)), offset: Math.max(0, Math.trunc(Number(offset)) || 0) },
  })
}

export async function savePersonalLog(entry) {
  const session = await requireSession()
  const price = Number(entry?.price_yen)
  if (!entry?.product_id || !Number.isInteger(price) || price <= 0) throw new Error("请选择商品并输入有效的日元价格")
  return insert("user_price_logs", { ...entry, price_yen: price, user_id: session.user.id }, session.access_token)
}

export async function submitStorePrice(entry) {
  const session = await requireSession()
  const price = Number(entry?.price_yen)
  if (!entry?.product_id || !entry?.store_id || !Number.isInteger(price) || price <= 0) throw new Error("请选择商品和门店并输入有效价格")
  return rpc("submit_store_price", { payload: { ...entry, price_yen: price } }, session.access_token)
}

export async function fetchFavorites(userId, { limit = 200, offset = 0 } = {}) {
  const session = await requireSession()
  return request("favorites", {
    token: session.access_token,
    query: { select: "*", user_id: `eq.${userId || session.user.id}`, order: "created_at.desc,id.desc", limit: Math.max(1, Math.min(Math.trunc(Number(limit)) || 200, 200)), offset: Math.max(0, Math.trunc(Number(offset)) || 0) },
  })
}

export async function fetchFavoritePriceChanges(payload = {}) {
  const session = await requireSession()
  const result = await rpc("fetch_favorite_price_changes", { payload }, session.access_token)
  const summary = Array.isArray(result) ? result[0] : result
  return { days: Number(summary?.days) || 7, items: Array.isArray(summary?.items) ? summary.items : [] }
}

export async function fetchMyPriceAlerts() {
  const session = await requireSession()
  const result = await rpc("fetch_my_price_alerts", {}, session.access_token)
  return Array.isArray(result) ? result : []
}

export async function upsertPriceAlert(payload) {
  const session = await requireSession()
  return rpc("upsert_price_alert", { payload }, session.access_token)
}

export async function toggleFavorite(entityType, entityId) {
  const session = await requireSession()
  const existing = await request("favorites", {
    token: session.access_token,
    query: { select: "id", user_id: `eq.${session.user.id}`, entity_type: `eq.${entityType}`, entity_id: `eq.${entityId}`, limit: 1 },
  })
  if (existing?.[0]?.id) {
    await request("favorites", { method: "DELETE", token: session.access_token, query: { id: `eq.${existing[0].id}` }, prefer: "return=representation" })
    return { action: "removed" }
  }
  await insert("favorites", { user_id: session.user.id, entity_type: entityType, entity_id: entityId }, session.access_token)
  return { action: "added" }
}

export async function fetchCreditSummary() {
  const session = await requireSession()
  const result = await rpc("fetch_credit_summary", {}, session.access_token)
  return Array.isArray(result) ? result[0] || {} : result || {}
}

export async function fetchCreditLedger(limit = 30, offset = 0) {
  const session = await requireSession()
  return request("credit_ledger", {
    token: session.access_token,
    query: { select: "*", user_id: `eq.${session.user.id}`, order: "created_at.desc,id.desc", limit: Math.max(1, Math.min(Math.trunc(Number(limit)) || 30, 100)), offset: Math.max(0, Math.trunc(Number(offset)) || 0) },
  })
}

export async function recordProductSearch(value) {
  const session = await requireSession()
  return rpc("record_product_search", { payload: { query: String(value || "") } }, session.access_token)
}

export async function claimRandomPriceTask() {
  const session = await requireSession()
  const result = await rpc("claim_random_price_task", {}, session.access_token)
  return Array.isArray(result) ? result[0] || null : result || null
}

export async function fetchActivePriceTask() {
  const session = await requireSession()
  try {
    const result = await rpc("get_active_price_task", {}, session.access_token)
    return Array.isArray(result) ? result[0] || null : result || null
  } catch (error) {
    if (/get_active_price_task|PGRST202|schema cache/i.test(String(error?.message || error))) return null
    throw error
  }
}

export async function skipPriceTask(id) {
  const session = await requireSession()
  return rpc("skip_price_task", { payload: { id } }, session.access_token)
}

export async function fetchMyProductSubmissions(userId, limit = 30, offset = 0) {
  const session = await requireSession()
  try {
    return await request("product_submissions", {
      token: session.access_token,
      query: { select: "*", user_id: `eq.${userId || session.user.id}`, order: "created_at.desc,id.desc", limit: Math.max(1, Math.min(Math.trunc(Number(limit)) || 30, 200)), offset: Math.max(0, Math.trunc(Number(offset)) || 0) },
    })
  } catch (error) {
    if (isMissingRelationError(error)) return []
    throw error
  }
}

export async function submitProductSubmission(payload) {
  const session = await requireSession()
  const barcode = String(payload?.barcode || "").replace(/\D/g, "")
  if (!/^\d{8}$|^\d{12,14}$/.test(barcode) || !String(payload?.name || "").trim()) throw new Error("请填写有效 JAN 码和商品名称")
  const imageUrl = String(payload?.image_url || "").trim()
  if (imageUrl && !/^https?:\/\//i.test(imageUrl)) throw new Error("图片地址必须是 HTTP(S) URL")
  const normalized = { ...payload, id: payload.id || barcode, barcode, image_url: imageUrl }
  try {
    return await rpc("submit_product_submission", { payload: normalized }, session.access_token)
  } catch (error) {
    const message = String(error?.message || "")
    if (!/submit_product_submission/i.test(message) || !/schema cache/i.test(message)) throw error
    return insert("product_submissions", {
      user_id: session.user.id,
      barcode,
      name: String(normalized.name).trim(),
      brand: normalized.brand || "",
      pack: normalized.pack || "",
      category: normalized.category || "",
      tone: normalized.tone || "sunset",
      description: normalized.description || "",
      image_url: imageUrl,
    }, session.access_token)
  }
}

export function parseJancodeProductDraft(markdown, value) {
  const barcode = String(value || "").replace(/\D/g, "")
  if (!barcode || /Target URL returned error|アクセスしようとしたページは表示できませんでした/i.test(markdown)) return null
  const clean = (text = "") => String(text).replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/<[^>]+>/g, "").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()
  const tableValue = (label) => clean(markdown.match(new RegExp(`^\\|\\s*${label}\\s*\\|\\s*(.*?)\\s*\\|$`, "m"))?.[1] || "")
  const name = clean(markdown.match(/^##\s*(.+)$/m)?.[1] || tableValue("商品名"))
  if (!name) return null
  return { id: barcode, barcode, name, brand: tableValue("会社名"), pack: "", category: tableValue("商品ジャンル").replace(/\s*>\s*/g, " > "), tone: "sunset", description: "", image_url: "" }
}

export async function fetchJancodeProductDraft(value) {
  const barcode = String(value || "").replace(/\D/g, "")
  if (!barcode) return null
  const response = await fetch(`https://r.jina.ai/http://www.jancode.xyz/${barcode}/`, { headers: { Accept: "text/plain" }, signal: AbortSignal.timeout(4000) })
  if (!response.ok) return null
  return parseJancodeProductDraft(await response.text(), barcode)
}

export function parseRakutenProductDraft(markdown, value) {
  const barcode = String(value || "").replace(/\D/g, "")
  const clean = (text = "") => String(text).replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
  const links = [...String(markdown || "").matchAll(/\[([^\]]{2,200})\]\((https?:\/\/item\.rakuten\.co\.jp\/[^)]+)\)/gi)]
  const match = links.find(([, , value]) => {
    try {
      const url = new URL(value.replaceAll("&amp;", "&"))
      return url.pathname.split("/").includes(barcode) || url.searchParams.get("variantId") === barcode
    } catch { return false }
  })
  if (!barcode || !match) return null
  const name = clean(match[1])
  if (!name) return null
  return { id: barcode, barcode, name, brand: "", pack: "", category: "", tone: "sunset", description: "", image_url: "", source_url: match[2] }
}

export async function fetchRakutenProductDraft(value) {
  const barcode = String(value || "").replace(/\D/g, "")
  if (!barcode) return null
  const response = await fetch(`https://r.jina.ai/http://search.rakuten.co.jp/search/mall/${barcode}/`, { headers: { Accept: "text/plain" }, signal: AbortSignal.timeout(4000) })
  if (!response.ok) return null
  return parseRakutenProductDraft(await response.text(), barcode)
}

export async function fetchAppSettings() {
  const result = await rpc("fetch_app_settings")
  return Array.isArray(result) ? result[0] || {} : result || {}
}

export async function fetchPendingPriceSubmissions(limit = 50) {
  const session = await requireSession()
  return request("user_price_logs", {
    token: session.access_token,
    query: { select: "*,products:product_id(*),stores:store_id(*)", share_to_public: "eq.true", review_status: "eq.pending", order: "created_at.desc", limit },
  })
}

export async function fetchProductSubmissions(limit = 50) {
  const session = await requireSession()
  try {
    return await request("product_submissions", { token: session.access_token, query: { select: "*", review_status: "eq.pending", order: "created_at.desc", limit } })
  } catch (error) {
    if (isMissingRelationError(error)) return []
    throw error
  }
}

export async function fetchRecentPrices(limit = 50) {
  const session = await requireSession()
  return rpc("admin_recent_prices", { payload: { limit } }, session.access_token)
}

export async function adminFetchProfiles(limit = 100) {
  const session = await requireSession()
  return request("profiles", { token: session.access_token, query: { select: "id,email,full_name,role,created_at", order: "created_at.desc", limit } })
}

export async function adminReviewPriceSubmission(id, action, note = "") {
  const session = await requireSession()
  return rpc("admin_review_price_submission", { payload: { id, action, review_note: note } }, session.access_token)
}

export async function adminReviewProductSubmission(id, action, note = "") {
  const session = await requireSession()
  return rpc("admin_review_product_submission", { payload: { id, action, review_note: note } }, session.access_token)
}

export async function adminUpsertProduct(payload) {
  const session = await requireSession()
  return rpc(payload.needs_details ? "admin_complete_scanned_product" : "admin_upsert_product", { payload }, session.access_token)
}

export async function adminUpsertStore(payload) {
  const session = await requireSession()
  return rpc("admin_upsert_store", { payload }, session.access_token)
}

export async function adminUpsertPrice(payload) {
  const session = await requireSession()
  const name = payload.barcode && !payload.product_id ? "admin_save_unlisted_shelf_price" : "admin_upsert_price"
  return rpc(name, { payload }, session.access_token)
}

export async function findAdminPriceSnapshot({ product_id, store_id, is_member_price, collected_at }) {
  const session = await requireSession()
  const rows = await request("prices", { token: session.access_token, query: {
    select: "id,price_yen", product_id: `eq.${product_id}`, store_id: `eq.${store_id}`,
    is_member_price: `eq.${is_member_price}`, collected_at: `eq.${collected_at}`, source: "eq.manual",
    note: "eq.价签快速录入", limit: 1,
  } })
  return rows?.[0] || null
}

export async function adminDeleteProduct(targetId) {
  const session = await requireSession()
  return rpc("admin_delete_product", { target_id: targetId }, session.access_token)
}

export async function adminDeleteStore(targetId) {
  const session = await requireSession()
  return rpc("admin_delete_store", { target_id: targetId }, session.access_token)
}

export async function adminDeletePrice(targetId) {
  const session = await requireSession()
  return rpc("admin_delete_price", { target_id: targetId }, session.access_token)
}

export async function adminAdjustCredits(payload) {
  const session = await requireSession()
  return rpc("admin_adjust_credits", { payload }, session.access_token)
}

export async function adminUpdateAppSetting(payload) {
  const session = await requireSession()
  return rpc("admin_update_app_setting", { payload }, session.access_token)
}

export async function adminFetchTelemetrySummary(payload = {}) {
  const session = await requireSession()
  const result = await rpc("admin_fetch_telemetry_summary", { payload }, session.access_token)
  return Array.isArray(result) ? result[0] || {} : result || {}
}

export async function adminFetchTelemetryRecent(payload = {}) {
  const session = await requireSession()
  const result = await rpc("admin_fetch_telemetry_recent", { payload }, session.access_token)
  const rows = Array.isArray(result) ? result[0] : result
  return Array.isArray(rows?.items) ? rows.items : []
}

export async function adminFetchPriceHealth(payload = {}) {
  const session = await requireSession()
  try {
    const result = await rpc("admin_fetch_price_health", { payload }, session.access_token)
    return Array.isArray(result) ? result[0] || {} : result || {}
  } catch (error) {
    if (/admin_fetch_price_health|PGRST202|schema cache/i.test(String(error?.message || error))) return {}
    throw error
  }
}

export async function adminFetchPriceAlertSummary(payload = {}) {
  const session = await requireSession()
  try {
    const result = await rpc("admin_fetch_price_alert_summary", { payload }, session.access_token)
    return Array.isArray(result) ? result[0] || {} : result || {}
  } catch (error) {
    if (/admin_fetch_price_alert_summary|PGRST202|schema cache/i.test(String(error?.message || error))) return {}
    throw error
  }
}

export async function adminFetchMembershipReadiness(payload = {}) {
  const session = await requireSession()
  try {
    const result = await rpc("admin_fetch_membership_readiness", { payload }, session.access_token)
    return Array.isArray(result) ? result[0] || {} : result || {}
  } catch (error) {
    if (/admin_fetch_membership_readiness|PGRST202|schema cache/i.test(String(error?.message || error))) return {}
    throw error
  }
}

export async function adminFetchCommercialOffers(payload = {}) {
  const session = await requireSession()
  const result = await rpc("admin_fetch_commercial_offers", { payload }, session.access_token)
  return Array.isArray(result) ? result : []
}

export async function adminFetchCommercialCandidates(payload = {}) {
  const session = await requireSession()
  try {
    const result = await rpc("admin_fetch_commercial_candidates", { payload }, session.access_token)
    return Array.isArray(result) ? result : []
  } catch (error) {
    if (/admin_fetch_commercial_candidates|PGRST202|schema cache/i.test(String(error?.message || error))) return []
    throw error
  }
}

export async function adminFetchCommercialValidation(payload = {}) {
  const session = await requireSession()
  try {
    const result = await rpc("admin_fetch_commercial_validation", { payload }, session.access_token)
    return Array.isArray(result) ? result[0] || {} : result || {}
  } catch (error) {
    if (/admin_fetch_commercial_validation|PGRST202|schema cache/i.test(String(error?.message || error))) return {}
    throw error
  }
}

export async function adminUpsertCommercialOffer(payload) {
  const session = await requireSession()
  return rpc("admin_upsert_commercial_offer", { payload }, session.access_token)
}

export async function adminBulkUpsertCommercialOffers(payload) {
  const session = await requireSession()
  return rpc("admin_bulk_upsert_commercial_offers", { payload }, session.access_token)
}

export async function adminFetchAffiliateReports(payload = {}) {
  const session = await requireSession()
  try {
    const result = await rpc("admin_fetch_affiliate_reports", { payload }, session.access_token)
    return Array.isArray(result) ? result[0] || {} : result || {}
  } catch (error) {
    if (/admin_fetch_affiliate_reports|PGRST202|schema cache/i.test(String(error?.message || error))) return {}
    throw error
  }
}

export async function adminUpsertAffiliateReport(payload) {
  const session = await requireSession()
  return rpc("admin_upsert_affiliate_report", { payload }, session.access_token)
}

const RECENT_VIEWS_KEY = "aprice:recent-views"

export function fetchRecentViews() {
  if (typeof window === "undefined") return []
  try {
    const rows = JSON.parse(window.localStorage.getItem(RECENT_VIEWS_KEY) || "[]")
    return Array.isArray(rows) ? rows : []
  } catch { return [] }
}

export function recordRecentView(product) {
  if (!product?.id || typeof window === "undefined") return []
  const next = {
    id: String(product.id),
    name: String(product.name || ""),
    brand: String(product.brand || product.maker || ""),
    pack: String(product.pack || ""),
    barcode: String(product.barcode || ""),
    viewed_at: new Date().toISOString(),
  }
  const rows = [next, ...fetchRecentViews().filter((item) => String(item.id) !== next.id)].slice(0, 12)
  try { window.localStorage.setItem(RECENT_VIEWS_KEY, JSON.stringify(rows)) } catch {}
  return rows
}

export function clearRecentViews() {
  if (typeof window !== "undefined") try { window.localStorage.removeItem(RECENT_VIEWS_KEY) } catch {}
}

export function mapProductRow(row) {
  const pack = String(row?.pack || "规格未登记")
  const match = pack.match(/([\d.]+)\s*(錠|粒|包|枚|本|個|mL|ml|g|kg)/i)
  const unit = match?.[2]?.toLowerCase() === "ml" ? "mL" : match?.[2] || "件"
  const sourceCategory = String(row?.category || "").trim()
  const productText = `${row?.name || ""} ${sourceCategory}`
  const category = sourceCategory || (
    /化粧|コスメ|美容|乳液|化粧水|ファンデ|リップ|ネイル|日焼け|UV|クレンジング|洗顔|美容液|スキンケア/.test(productText) ? "护肤美妆"
      : /シャンプー|コンディショナー|ボディソープ|歯磨|ハミガキ/.test(productText) ? "日常护理"
        : /医薬|目薬|点眼|カプセル|軟膏|鎮痛|鼻炎|胃腸|かぜ|風邪/.test(productText) ? "医药品"
          : /サプリ|ビタミン|健康食品|プロテイン/.test(productText) ? "营养保健"
            : "其他"
  )
  return {
    id: String(row.id),
    barcode: String(row.barcode || ""),
    name: String(row.name || "未命名商品"),
    maker: String(row.brand || "品牌未登记"),
    category,
    pack,
    amount: Number(match?.[1]) || 1,
    unit,
    active: String(row.description || "商品说明未登记"),
    target: category,
    score: 0,
    tags: [],
    image: String(row.image_url || "").trim(),
    offers: [],
    sourceRow: row,
  }
}

export function offersFromPriceRows(rows = []) {
  const latestByStore = new Map()
  for (const row of rows.toSorted((a, b) => new Date(b.collected_at || 0) - new Date(a.collected_at || 0))) {
    const store = row.stores || {}
    const storeId = String(row.store_id || store.id || "")
    const price = Number(row.price_yen)
    if (!storeId || latestByStore.has(storeId) || !Number.isFinite(price) || price <= 0) continue
    latestByStore.set(storeId, {
      id: storeId,
      name: String(store.name || "门店未登记"),
      chain: String(store.chain_name || ""),
      address: [store.pref, store.city, store.address].filter(Boolean).join(" "),
      lat: Number.isFinite(store.lat) && Math.abs(store.lat) <= 90 ? store.lat : null,
      lng: Number.isFinite(store.lng) && Math.abs(store.lng) <= 180 ? store.lng : null,
      price,
      member: Boolean(row.is_member_price),
      sampledAt: row.collected_at,
      distance: Number.isFinite(row.distance_km) && row.distance_km >= 0 ? row.distance_km : null,
    })
  }
  return [...latestByStore.values()]
}

export function friendlyApiError(error) {
  const message = String(error?.message || error || "")
  if (error?.name === "TimeoutError") return "请求超时，请稍后重试。"
  if (/invalid login credentials/i.test(message)) return "邮箱或密码不正确。"
  if (/insufficient|credit|quota/i.test(message)) return "价格查询额度不足，请稍后再试。"
  if (/no_price_tasks_available/i.test(message)) return "当前没有可领取的补价任务。"
  if (/daily_task_claim_limit_reached/i.test(message)) return "今天领取任务的次数已达上限。"
  if (/daily product registration limit reached/i.test(message)) return "今日新商品登记已达上限，请明天再试。"
  if (/real product name required|complete product details before approval/i.test(message)) return "请先填写真实商品名称并完善资料，再完成审核。"
  if (/failed to fetch|network/i.test(message)) return "网络连接失败，请检查后重试。"
  return message || "请求失败，请稍后再试。"
}

export const isMissingRelationError = (error) => /schema cache|relation .* does not exist|42P01/i.test(String(error?.message || error || ""))

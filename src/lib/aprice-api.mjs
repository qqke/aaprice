import { barcodeForms, catalogGtin } from "./gtin.mjs"
import { logDiagnostic } from "./logger.mjs"
import { authRedirectUrl } from "./paths.mjs"

const runtimeConfig = globalThis.__APriceConfig || {}
const SUPABASE_URL = String(import.meta.env?.PUBLIC_SUPABASE_URL || runtimeConfig.supabaseUrl || "").trim()
const SUPABASE_ANON_KEY = String(import.meta.env?.PUBLIC_SUPABASE_ANON_KEY || runtimeConfig.supabaseAnonKey || "").trim()
export const turnstileSiteKey = String(import.meta.env?.PUBLIC_TURNSTILE_SITE_KEY || runtimeConfig.turnstileSiteKey || "").trim()
export const turnstileEnabled = Boolean(turnstileSiteKey && String(import.meta.env?.PUBLIC_DISABLE_TURNSTILE || "0") !== "1")

export const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY)

let clientPromise

export class ApiError extends Error {
  constructor(message, { status = 0, code = "", endpoint = "", method = "GET", durationMs = 0, hint = "", cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.endpoint = endpoint
    this.method = method
    this.durationMs = durationMs
    this.hint = hint
  }
}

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

function quoteInList(values) {
  return values.map((id) => `"${id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")
}

function boundedInt(value, fallback, max = 500, min = 1) {
  return Math.max(min, Math.min(Math.trunc(Number(value)) || fallback, max))
}

async function request(path, { method = "GET", query, body, token, prefer, signal } = {}) {
  const url = buildUrl(path, query)
  const canRetry = method === "GET"
  const startedAt = performance.now()
  let lastError

  for (let attempt = 0; attempt < (canRetry ? 2 : 1); attempt++) {
    if (attempt > 0) {
      if (signal?.aborted) throw signal.reason
      await new Promise((resolve) => setTimeout(resolve, 120 + Math.floor(Math.random() * 80)))
      if (signal?.aborted) throw signal.reason
    }
    let response, text
    try {
      response = await fetch(url, {
        method,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token || SUPABASE_ANON_KEY}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(prefer ? { Prefer: prefer } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      text = await response.text()
    } catch (error) {
      const durationMs = Math.round(performance.now() - startedAt)
      lastError = new ApiError(error?.message || "Network request failed", {
        endpoint: path,
        method,
        durationMs,
        hint: "network_or_timeout",
        cause: error,
      })
      if (error?.name === "TimeoutError" || error?.name === "AbortError") lastError.name = error.name
      if (canRetry && attempt === 0 && error?.name !== "AbortError") continue
      logDiagnostic("api", "error", "request_network_failed", { endpoint: path, method, durationMs, error: lastError })
      throw lastError
    }

    const durationMs = Math.round(performance.now() - startedAt)
    let parsed
    if (text) {
      try { parsed = JSON.parse(text) } catch { parsed = undefined }
    }

    if (!response.ok) {
      if (canRetry && attempt === 0 && [502, 503, 504].includes(response.status)) continue
      const looksHtml = typeof text === "string" && /^\s*</.test(text)
      const message = parsed?.message || parsed?.error_description || parsed?.details
        || (looksHtml ? `Upstream gateway returned HTML (${response.status})` : text)
        || `Supabase request failed with ${response.status}`
      const error = new ApiError(message, {
        status: response.status,
        code: parsed?.code || "",
        endpoint: path,
        method,
        durationMs,
        hint: parsed?.hint || "",
      })
      logDiagnostic("api", response.status >= 500 ? "error" : "warn", "request_http_error", {
        endpoint: path,
        method,
        status: response.status,
        code: error.code,
        durationMs,
      })
      throw error
    }

    if (text && parsed === undefined) {
      const error = new ApiError(`Invalid JSON response from ${path} (${response.status})`, {
        status: response.status,
        endpoint: path,
        method,
        durationMs,
        hint: /^\s*</.test(text) ? "unexpected_html_payload" : "malformed_json",
      })
      logDiagnostic("api", "error", "request_invalid_json", { endpoint: path, method, status: response.status, durationMs })
      throw error
    }
    return text ? parsed : null
  }
  throw lastError
}

const rpc = (name, body = {}, token = "", signal) => request(`rpc/${name}`, { signal, method: "POST", body, token, prefer: "return=representation" })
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

export async function searchProducts(term = "", limit = 30, { offset = 0, curated = false, signal } = {}) {
  const boundedLimit = Math.max(1, Math.min(Math.trunc(Number(limit)) || 30, 500))
  const boundedOffset = Number.isSafeInteger(Number(offset)) ? Math.max(0, Number(offset)) : 0
  const value = String(term || "").trim()
  if (!value && curated) {
    try { return await rpc("fetch_public_ranked_products", { payload: { limit: Math.min(boundedLimit, 100), offset: boundedOffset } }, "", signal) }
    catch (error) { if (signal?.aborted) throw error }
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
  return request("products", { query, signal })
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
  if (!Array.isArray(codes)) throw new TypeError("fetchShelfProducts expects an array of barcode strings")
  const validCodes = codes.filter((code) => catalogGtin(String(code || "")))
  const forms = [...new Set(validCodes.flatMap((code) => barcodeForms(String(code))))]
  const grouped = new Map()
  const limit = 256
  for (let offset = 0; forms.length && offset < forms.length; offset += limit) {
    const slice = forms.slice(offset, offset + limit)
    for (let pageOffset = 0; ; pageOffset += limit) {
      const page = await request("products", { query: { select: "id,name,barcode", barcode: `in.(${slice.join(",")})`, order: "id", limit, offset: pageOffset } })
      for (const product of page) {
        const key = catalogGtin(product.barcode)
        if (!grouped.has(key)) grouped.set(key, [])
        grouped.get(key).push(product)
      }
      if (page.length < limit) break
    }
  }
  return new Map(codes.map(code => {
    const gtin = catalogGtin(String(code || ""))
    if (!gtin) return [code, { product: null }]
    try { return [code, { product: selectBarcodeMatch(code, grouped.get(gtin)) }] }
    catch (error) { return [code, { error: error.message }] }
  }))
}

export async function registerScannedProduct(barcode) {
  if (!/^\d{8}$|^\d{12,14}$/.test(String(barcode))) throw new Error("请提供有效的商品条码")
  const session = await requireSession()
  return rpc("register_scanned_product", { payload: { barcode: String(barcode) } }, session.access_token)
}

export async function fetchProductById(id, { signal } = {}) {
  if (!id) return null
  const rows = await request("products", { signal, query: { select: "*", id: `eq.${id}`, limit: 1 } })
  return rows?.[0] || null
}

async function fetchByIds(table, ids) {
  if (!Array.isArray(ids)) throw new TypeError(`fetchByIds(${table}) expects an array of IDs`)
  const values = [...new Set(ids.map(id => String(id ?? "").trim()).filter(Boolean))]
  const rows = []
  for (let offset = 0; offset < values.length; offset += 100) {
    const batch = values.slice(offset, offset + 100)
    const page = await request(table, { query: { select: "*", id: `in.(${quoteInList(batch)})`, limit: batch.length } })
    rows.push(...page)
  }
  return rows
}

export const fetchProductsByIds = (ids = []) => fetchByIds("products", ids)
export const fetchStoresByIds = (ids = []) => fetchByIds("stores", ids)

export async function searchStores(term = "", limit = 100, offset = 0, { location, physicalOnly = false } = {}) {
  return rpc("search_public_stores", { payload: {
    query: String(term || "").trim(), limit: Math.max(1, Math.min(Math.trunc(Number(limit)) || 100, 500)),
    offset: Math.max(0, Math.min(1_000_000, Math.trunc(Number(offset)) || 0)), physical_only: physicalOnly,
    ...(location && Number.isFinite(location.lat) && Number.isFinite(location.lng) ? { lat: location.lat, lng: location.lng } : {}),
  } })
}

export function fetchStoreQuotes(productId) {
  return rpc("public_store_quotes", { payload: { product_id: productId } })
}

export async function fetchPricesForProduct(productId, { token, lat, lng, limit = 120 } = {}) {
  if (!String(productId || "").trim()) throw new TypeError("fetchPricesForProduct requires a non-empty productId")
  if (!token) throw new Error("请先登录后再查询门店价格")
  const hasLat = lat !== undefined && lat !== null
  const hasLng = lng !== undefined && lng !== null
  if (hasLat !== hasLng || (hasLat && (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180))) {
    throw new RangeError("fetchPricesForProduct received invalid lat/lng coordinates")
  }
  const rows = await request("rpc/fetch_product_prices", {
    method: "POST",
    token,
    body: {
      payload: {
        product_id: productId,
        limit: boundedInt(limit, 120, 500),
        ...(hasLat ? { lat, lng } : {}),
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

export async function fetchPublicCatalogPricePreviews(productIds = [], { signal } = {}) {
  if (!Array.isArray(productIds)) throw new TypeError("fetchPublicCatalogPricePreviews expects an array of productIds")
  const ids = [...new Set(productIds.map(String).filter(Boolean))].slice(0, 100)
  if (!ids.length) return {}
  const rows = await rpc("fetch_public_catalog_price_previews", { payload: { product_ids: ids } }, "", signal)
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
  if (!Array.isArray(productIds)) throw new TypeError("fetchCommercialOffers expects an array of productIds")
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
    signal: AbortSignal.timeout(15000),
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "DELETE" }),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    throw new Error(result.error || "账户删除失败")
  }
}

async function userPage(table, select, userId, { limit, offset }, defaultLimit, maxLimit = 200) {
  const session = await requireSession()
  return request(table, {
    token: session.access_token,
    query: {
      select, user_id: `eq.${userId || session.user.id}`, order: "created_at.desc,id.desc",
      limit: boundedInt(limit, defaultLimit, maxLimit),
      offset: Math.max(0, Math.trunc(Number(offset)) || 0),
    },
  })
}

export const fetchPersonalLogs = (userId, options = {}) =>
  userPage("user_price_logs", "*,products:product_id(*),stores:store_id(*)", userId, options, 200)

export async function savePersonalLog(entry) {
  const price = Number(entry?.price_yen)
  if (!entry?.product_id || !Number.isSafeInteger(price) || price <= 0 || price > 2_147_483_647) throw new Error("请选择商品并输入有效的日元价格")
  const session = await requireSession()
  return insert("user_price_logs", { ...entry, price_yen: price, user_id: session.user.id }, session.access_token)
}

export async function submitStorePrice(entry) {
  const price = Number(entry?.price_yen)
  if (!entry?.product_id || !entry?.store_id || !Number.isSafeInteger(price) || price <= 0 || price > 2_147_483_647) throw new Error("请选择商品和门店并输入有效价格")
  const session = await requireSession()
  return rpc("submit_store_price", { payload: { ...entry, price_yen: price } }, session.access_token)
}

export const fetchFavorites = (userId, options = {}) => userPage("favorites", "*", userId, options, 200)

export async function fetchFavoritePriceChanges(payload = {}) {
  const summary = firstRow(await userRpc("fetch_favorite_price_changes", { payload }))
  return { days: Number(summary?.days) || 7, items: rows(summary?.items) }
}

export const fetchMyPriceAlerts = async () => rows(await userRpc("fetch_my_price_alerts"))
export const upsertPriceAlert = (payload) => userRpc("upsert_price_alert", { payload })

export async function toggleFavorite(entityType, entityId) {
  if (!["product", "store"].includes(entityType) || !String(entityId || "").trim()) {
    throw new TypeError("toggleFavorite requires entityType ('product' | 'store') and non-empty entityId")
  }
  const session = await requireSession()
  const existing = await request("favorites", {
    token: session.access_token,
    query: { select: "id", user_id: `eq.${session.user.id}`, entity_type: `eq.${entityType}`, entity_id: `eq.${entityId}`, limit: 1 },
  })
  if (existing?.[0]?.id) {
    await request("favorites", { method: "DELETE", token: session.access_token, query: { id: `eq.${existing[0].id}` }, prefer: "return=representation" })
    return { action: "removed" }
  }
  try {
    await insert("favorites", { user_id: session.user.id, entity_type: entityType, entity_id: entityId }, session.access_token)
  } catch (error) {
    // Concurrent double-tap may race into a unique violation (23505 / 409). Treat as idempotent add.
    if (error?.code === "23505" || error?.status === 409) return { action: "added" }
    throw error
  }
  return { action: "added" }
}

export const fetchCreditSummary = async () => report(await userRpc("fetch_credit_summary"))
export const fetchCreditLedger = (limit, offset) => userPage("credit_ledger", "*", null, { limit, offset }, 30, 100)
export const recordProductSearch = (value) => userRpc("record_product_search", { payload: { query: String(value || "") } })
export const claimRandomPriceTask = async () => firstRow(await userRpc("claim_random_price_task")) || null
export const fetchActivePriceTask = () => optionalRpc("get_active_price_task", {}, result => firstRow(result) || null)
export const skipPriceTask = (id) => userRpc("skip_price_task", { payload: { id } })

export async function fetchMyProductSubmissions(userId, limit, offset) {
  try {
    return await userPage("product_submissions", "*", userId, { limit, offset }, 30)
  } catch (error) {
    if (isMissingRelationError(error)) return []
    throw error
  }
}

export async function submitProductSubmission(payload) {
  const barcode = String(payload?.barcode || "").replace(/\D/g, "")
  if (!/^\d{8}$|^\d{12,14}$/.test(barcode) || !String(payload?.name || "").trim()) throw new Error("请填写有效 JAN 码和商品名称")
  const imageUrl = String(payload?.image_url || "").trim()
  if (imageUrl && !/^https?:\/\//i.test(imageUrl)) throw new Error("图片地址必须是 HTTP(S) URL")
  const session = await requireSession()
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
    query: { select: "*,products:product_id(*),stores:store_id(*)", share_to_public: "eq.true", review_status: "eq.pending", order: "created_at.desc", limit: boundedInt(limit, 50) },
  })
}

export async function fetchProductSubmissions(limit = 50) {
  const session = await requireSession()
  try {
    return await request("product_submissions", { token: session.access_token, query: { select: "*", review_status: "eq.pending", order: "created_at.desc", limit: boundedInt(limit, 50) } })
  } catch (error) {
    if (isMissingRelationError(error)) return []
    throw error
  }
}

const userRpc = async (name, body = {}) => rpc(name, body, (await requireSession()).access_token)
const firstRow = (result) => Array.isArray(result) ? result[0] : result
const rows = (result) => Array.isArray(result) ? result : []

async function optionalRpc(name, body, normalize) {
  try {
    return normalize(await userRpc(name, body))
  } catch (error) {
    if (error.code === "PGRST202" || /schema cache/i.test(error.message)) return normalize(null)
    throw error
  }
}

const report = (result) => firstRow(result) || {}

export const fetchRecentPrices = (limit = 50) => userRpc("admin_recent_prices", { payload: { limit: boundedInt(limit, 50) } })

export async function adminFetchProfiles(limit = 100) {
  const session = await requireSession()
  return request("profiles", { token: session.access_token, query: { select: "id,email,full_name,role,created_at", order: "created_at.desc", limit: boundedInt(limit, 100) } })
}

export const adminReviewPriceSubmission = (id, action, note = "") =>
  userRpc("admin_review_price_submission", { payload: { id, action, review_note: note } })
export const adminReviewProductSubmission = (id, action, note = "") =>
  userRpc("admin_review_product_submission", { payload: { id, action, review_note: note } })
export const adminUpsertProduct = (payload) =>
  userRpc(payload.needs_details ? "admin_complete_scanned_product" : "admin_upsert_product", { payload })
export const adminUpsertStore = (payload) => userRpc("admin_upsert_store", { payload })
export async function adminUpsertPrice(payload) {
  if (!payload?.store_id) throw new TypeError("adminUpsertPrice requires store_id")
  if (!payload.product_id && (!payload.barcode || !payload.id)) {
    throw new TypeError("adminUpsertPrice requires product_id, or barcode and a stable retry id")
  }
  if (!Number.isInteger(payload.price_yen) || payload.price_yen < 1 || payload.price_yen > 2147483647) {
    throw new RangeError("price_yen must be an integer from 1 to 2147483647")
  }
  return userRpc(payload.product_id ? "admin_upsert_price" : "admin_save_unlisted_shelf_price", { payload })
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

export const adminDeleteProduct = (targetId) => userRpc("admin_delete_product", { target_id: targetId })
export const adminDeleteStore = (targetId) => userRpc("admin_delete_store", { target_id: targetId })
export const adminDeletePrice = (targetId) => userRpc("admin_delete_price", { target_id: targetId })
export const adminAdjustCredits = (payload) => userRpc("admin_adjust_credits", { payload })
export const adminUpdateAppSetting = (payload) => userRpc("admin_update_app_setting", { payload })
export const adminUpsertCommercialOffer = (payload) => userRpc("admin_upsert_commercial_offer", { payload })
export const adminBulkUpsertCommercialOffers = (payload) => userRpc("admin_bulk_upsert_commercial_offers", { payload })
export const adminUpsertAffiliateReport = (payload) => userRpc("admin_upsert_affiliate_report", { payload })

export const adminFetchTelemetrySummary = async (payload = {}) => report(await userRpc("admin_fetch_telemetry_summary", { payload }))
export const adminFetchTelemetryRecent = async (payload = {}) => rows(firstRow(await userRpc("admin_fetch_telemetry_recent", { payload }))?.items)
export const adminFetchCommercialOffers = async (payload = {}) => rows(await userRpc("admin_fetch_commercial_offers", { payload }))
export const adminFetchPriceHealth = (payload = {}) => optionalRpc("admin_fetch_price_health", { payload }, report)
export const adminFetchPriceAlertSummary = (payload = {}) => optionalRpc("admin_fetch_price_alert_summary", { payload }, report)
export const adminFetchMembershipReadiness = (payload = {}) => optionalRpc("admin_fetch_membership_readiness", { payload }, report)
export const adminFetchCommercialCandidates = (payload = {}) => optionalRpc("admin_fetch_commercial_candidates", { payload }, rows)
export const adminFetchCommercialValidation = (payload = {}) => optionalRpc("admin_fetch_commercial_validation", { payload }, report)
export const adminFetchAffiliateReports = (payload = {}) => optionalRpc("admin_fetch_affiliate_reports", { payload }, report)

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

// O(N) single-pass per-store deduplication keeping the latest valid observation.
export function offersFromPriceRows(rows = []) {
  if (!Array.isArray(rows) || !rows.length) return []
  const latestByStore = new Map()
  for (const row of rows) {
    const store = row?.stores || {}
    const storeId = String(row?.store_id || store.id || "")
    const price = Number(row?.price_yen)
    if (!storeId || !Number.isFinite(price) || price <= 0) continue
    const parsedTime = row.collected_at ? Date.parse(row.collected_at) : 0
    const time = Number.isFinite(parsedTime) ? parsedTime : 0
    const prev = latestByStore.get(storeId)
    if (prev && prev.time >= time) continue
    latestByStore.set(storeId, {
      time,
      offer: {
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
      },
    })
  }
  return Array.from(latestByStore.values(), ({ offer }) => offer)
}

export function friendlyApiError(error) {
  const message = String(error?.message || error || "")
  if (message.startsWith("A newer shelf price exists")) return "门店已有更新的报价，请核对最新价格后重新采集。"
  if (error?.name === "TimeoutError") return "请求超时，请稍后重试。"
  if (error?.status === 401 || /jwt expired|invalid token/i.test(message)) return "登录状态已失效，请重新登录。"
  if (error?.status >= 500 || /upstream gateway returned html/i.test(message)) return "服务暂时不可用，请稍后重试。"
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

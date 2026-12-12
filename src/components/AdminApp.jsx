import { GlassAction } from "@/components/ui/button"
import { Activity, Boxes, Building2, ClipboardCopy, Coins, PackageCheck, RefreshCw, Save, ScanLine, ShieldAlert, Tags } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import AppShell, { AppLoading } from "@/components/AppShell"
import AdminShelfPrices from "@/components/AdminShelfPrices"
import CommercialProductSearch from "@/components/CommercialProductSearch"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassButton } from "@/components/liquid-glass/glass-button"
import { Input } from "@/components/ui/input"
import {
  adminAdjustCredits,
  adminBulkUpsertCommercialOffers,
  adminFetchAffiliateReports,
  adminDeletePrice,
  adminDeleteProduct,
  adminDeleteStore,
  adminFetchCommercialCandidates,
  adminFetchCommercialValidation,
  adminFetchCommercialOffers,
  adminFetchMembershipReadiness,
  adminFetchPriceAlertSummary,
  adminFetchPriceHealth,
  adminFetchProfiles,
  adminFetchTelemetryRecent,
  adminFetchTelemetrySummary,
  adminReviewPriceSubmission,
  adminReviewProductSubmission,
  adminUpdateAppSetting,
  adminUpsertPrice,
  adminUpsertProduct,
  adminUpsertStore,
  adminUpsertCommercialOffer,
  adminUpsertAffiliateReport,
  fetchAppSettings,
  fetchCurrentProfile,
  fetchPendingPriceSubmissions,
  fetchProductSubmissions,
  fetchRecentPrices,
  friendlyApiError,
  getSession,
  parseCommercialOfferRows,
  recordTelemetryEvent,
  searchProducts,
  searchStores,
  subscribeAuthState,
} from "@/lib/aprice-api.mjs"
import { formatPrice } from "@/lib/products.mjs"
import { appPath } from "@/lib/paths.mjs"

const blankProduct = { id: "", barcode: "", name: "", brand: "", pack: "", category: "", tone: "sunset", description: "", image_url: "" }
const blankStore = { id: "", name: "", chain_name: "", pref: "", city: "", address: "", lat: "", lng: "", hours: "" }
const blankPrice = { id: "", product_id: "", store_id: "", price_yen: "", is_member_price: false, source: "manual", note: "" }
const blankCommercialOffer = { id: "", product_id: "", store_id: "", partner: "rakuten", campaign: "", destination_url: "", is_active: false }
const blankAffiliateReport = { partner: "rakuten", period_start: "", period_end: "", result_status: "pending", clicks: "0", orders: "0", sales_yen: "0", commission_yen: "0", note: "" }
const settingOptions = [
  ["daily_free_searches", "每日免费商品检索"], ["daily_free_price_references", "每日免费价格查询"],
  ["search_cost_after_free", "超额检索积分"], ["price_reference_cost", "价格查询积分"],
  ["approved_contribution_reward", "贡献审核奖励"], ["consensus_required_users", "价格共识人数"],
  ["consensus_window_days", "共识有效天数"], ["task_claim_limit_per_day", "每日任务上限"],
  ["task_expiry_hours", "任务有效小时"], ["stale_price_days", "价格过期天数"], ["low_balance_threshold", "低积分提醒阈值"],
]

const dateText = (value) => {
  const date = new Date(value)
  return value && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(date) : "未知"
}

function Field({ label, children }) {
  return <label className="block"><span className="mb-2 block text-sm font-medium">{label}</span>{children}</label>
}

function FormInput({ label, field, form, setForm, ...props }) {
  return <Field label={label}><Input {...props} value={form[field] ?? ""} onChange={(event) => {
    const value = event.target.value
    setForm((previous) => ({ ...previous, [field]: value }))
  }} /></Field>
}

function EntitySelect({ label, placeholder, value, options, selectedName, onChange, required }) {
  return <Field label={label}><select className="h-11 w-full rounded-lg border bg-background px-3 text-sm"
    value={value || ""} onChange={(event) => onChange(event.target.value)} required={required}>
    <option value="">{placeholder}</option>
    {value && !options.some((item) => String(item.id) === String(value)) && <option value={value}>{selectedName || value}</option>}
    {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
  </select></Field>
}

function Metrics({ items, columns = 5, className = "mt-5" }) {
  return <dl className={className + " grid gap-x-6 gap-y-5 sm:grid-cols-2 " + (columns === 4 ? "lg:grid-cols-4" : "lg:grid-cols-5")}>
    {items.map(([label, value, suffix = ""]) => <div key={label} className="border-t pt-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-mono text-2xl font-semibold">{value ?? "—"}{value != null && suffix}</dd>
    </div>)}
  </dl>
}

function BusinessDetails({ title, children }) {
  return <details className="rounded-xl border bg-card px-4 lg:col-span-2">
    <summary className="cursor-pointer py-3 text-sm font-semibold">{title}</summary>
    <div className="pb-5">{children}</div>
  </details>
}

function TelemetrySummary({ data = {} }) {
  const groups = [
    ["查价与行动", [
      ["会话", data.sessions], ["完整查价", data.price_query_sessions], ["空查价率", data.price_query_empty_percent, "%"],
      ["查价 → 行动", data.price_to_action_percent, "%"], ["完成比价", data.compare_completed_sessions], ["商业出口", data.commercial_outbound_sessions],
    ]],
    ["供给效率", [
      ["领取任务", data.tasks_claimed], ["提交任务", data.tasks_submitted], ["通过任务", data.tasks_approved],
      ["领取 → 提交", data.task_claim_to_submit_percent, "%"], ["领取 → 通过", data.task_claim_to_approval_percent, "%"],
    ]],
    ["留存与积分", [
      ["活跃用户", data.active_users], ["7 日内回访", data.seven_day_return_percent, "%"], ["收藏回访", data.favorite_revisits],
      ["积分发放", data.credits_issued], ["积分消耗", data.credits_spent],
    ]],
    ["登录转化", [
      ["匿名预览", data.preview_sessions], ["登录成功", data.login_completed_sessions],
      ["预览 → 登录意图", data.preview_to_login_intent_percent, "%"], ["预览 → 登录成功", data.preview_to_login_percent, "%"],
    ]],
  ]
  return <div key={data.days || 7} className="app-enter mt-7 space-y-8">{groups.map(([title, metrics]) => <section key={title}><h3 className="text-sm font-semibold">{title}</h3><Metrics items={metrics} className="mt-3" /></section>)}</div>
}

function PriceHealthSummary({ data = {}, onOpenProduct }) {
  const enabled = Number.isFinite(data.total_products)
  const metrics = [
    ["近期报价覆盖率", data.fresh_coverage_percent, "%"],
    ["有近期价格", data.products_with_fresh_price],
    ["无近期价格", data.products_without_fresh_price],
    ["过期门店报价", data.stale_store_price_percent, "%"],
    ["每商品有效门店", data.average_fresh_stores_per_priced_product],
  ]
  const needsPrices = Array.isArray(data.products_needing_prices) ? data.products_needing_prices : []
  const sources = Array.isArray(data.price_sources) ? data.price_sources : []

  return <section className="border-t pt-6 lg:col-span-2">
    <p className="text-sm text-muted-foreground">近 {data.days || 30} 天 · 普通价（实体与在线来源）</p>

    <p className="mt-2 text-sm text-muted-foreground">优先补齐没有有效报价的商品，并持续降低过期报价比例。</p>
    {enabled ? <>
      <Metrics items={metrics} />
      <div className="mt-8"><div className="flex items-end justify-between gap-4"><div><h3 className="font-semibold">价格源运行状态</h3><p className="mt-1 text-xs text-muted-foreground">超过 8 天没有新采样会标记为过期</p></div><span className="font-mono text-sm text-muted-foreground">{sources.length} 个来源</span></div><div className="mt-3 divide-y border-y">{sources.length ? sources.map((source) => <div key={`${source.source}-${source.store_id}`} className="flex flex-wrap items-center justify-between gap-4 py-4"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="truncate font-medium">{source.store_name}</p><Badge variant={source.is_stale ? "outline" : "default"}>{source.is_stale ? "已过期" : "运行正常"}</Badge></div><p className="mt-1 text-xs text-muted-foreground">{source.source} · 最后采样 {dateText(source.last_collected_at)}</p></div><div className="text-right"><p className="font-mono font-semibold">{source.recent_product_count ?? 0} 件商品</p><p className="mt-1 text-xs text-muted-foreground">{source.recent_snapshot_count ?? 0} 条近期快照</p></div></div>) : <p className="py-8 text-center text-sm text-muted-foreground">暂无价格源记录。</p>}</div></div>
      <div className="mt-8"><div className="flex items-end justify-between gap-4"><div><h3 className="font-semibold">优先补价商品</h3><p className="mt-1 text-xs text-muted-foreground">按当前窗口没有任何有效门店报价</p></div><span className="font-mono text-sm text-muted-foreground">{data.products_without_fresh_price ?? 0} 件</span></div><div className="mt-3 divide-y border-y">{needsPrices.length ? needsPrices.map((item) => <GlassAction type="button" key={item.id} onClick={() => onOpenProduct(item)} className="flex min-h-14 w-full items-center justify-between gap-4 py-3 text-left transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="min-w-0"><span className="block truncate font-medium">{item.name || item.id}</span><span className="mt-1 block truncate text-xs text-muted-foreground">JAN {item.barcode || "未登记"}</span></span><span className="shrink-0 text-xs text-muted-foreground">查看商品</span></GlassAction>) : <p className="py-8 text-center text-sm text-muted-foreground">当前窗口内所有商品均有有效报价。</p>}</div></div>
    </> : <div className="mt-5 border-y py-8"><p className="font-medium">价格健康度尚未启用</p><p className="mt-1 text-sm text-muted-foreground">执行已准备的数据库迁移后，这里会自动显示覆盖指标。</p></div>}
  </section>
}

function PriceAlertHealth({ data = {} }) {
  const enabled = Number.isFinite(data.active_alerts)
  const failures = Array.isArray(data.recent_failures) ? data.recent_failures : []
  const metrics = [
    ["活跃提醒", data.active_alerts],
    ["等待发送", data.queued_deliveries],
    ["正在重试", data.retrying_deliveries],
    [`${data.days || 7} 天已发送`, data.sent_deliveries],
    ["发送成功率", data.delivery_success_percent, "%"],
  ]

  return <section className="border-t pt-6 lg:col-span-2">
    <p className="text-sm text-muted-foreground">通知运营</p>

    <p className="mt-2 text-sm text-muted-foreground">终止失败 {data.terminal_failures ?? 0} 条；失败任务最多自动尝试 5 次。</p>
    {enabled ? <><Metrics items={metrics} />{failures.length > 0 && <div className="mt-8"><h3 className="font-semibold">最近失败</h3><div className="mt-3 divide-y border-y">{failures.map((item) => <div key={item.id} className="flex flex-wrap items-start justify-between gap-3 py-4"><div className="min-w-0"><p className="truncate font-medium">{item.product_name || item.product_id}</p><p className="mt-1 max-w-3xl break-words text-xs text-muted-foreground">{item.error_message || "未知发送错误"}</p></div><div className="shrink-0 text-right text-xs text-muted-foreground"><Badge variant="outline">{item.will_retry ? "等待重试" : "已终止"}</Badge><p className="mt-2">第 {item.attempt_count} 次 · {dateText(item.created_at)}</p></div></div>)}</div></div>}</> : <div className="mt-5 border-y py-8"><p className="font-medium">发送健康度尚未启用</p><p className="mt-1 text-sm text-muted-foreground">执行管理员汇总迁移后，这里会显示提醒与失败状态。</p></div>}
  </section>
}

function CommercialCoverageSummary({ data = {} }) {
  const metrics = [["商品覆盖目标", `${data.covered_products ?? 0}/50`], ["启用链接", data.active_offers], ["有效曝光会话", data.eligible_sessions], ["归因点击会话", data.click_sessions], ["出口点击率", data.eligible_sessions > 0 ? `${data.outbound_click_percent ?? 0}%` : "—"]]

  return <section className="border-t pt-6 lg:col-span-2"><p className="text-sm text-muted-foreground">近 {data.days || 30} 天 · 商业验收</p><h2 className="mt-1 text-2xl font-semibold">联盟验证进度</h2><p className="mt-2 text-sm text-muted-foreground">先覆盖 50 件热门商品；出口点击率目标 ≥ 8%。购买按钮至少一半进入当前可见标签页的视口才计曝光；点击需匹配同一会话、入口来源和合作链接，且发生在曝光之后。旧版加载事件不计入，无曝光样本时显示 —。</p><Metrics items={metrics} /></section>
}

function CommercialCandidates({ items = [], onSelect }) {
  const [copyState, setCopyState] = useState("idle")
  const copyCandidates = async () => {
    const rows = [["product_id", "JAN", "product_name"], ...items.map((item) => [item.product_id, item.barcode || "", item.product_name || ""])]
    try {
      await navigator.clipboard.writeText(rows.map((row) => row.join("\t")).join("\n"))
      setCopyState("copied")
    } catch {
      setCopyState("failed")
    }
    window.setTimeout(() => setCopyState("idle"), 2000)
  }

  const copyLabel = copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制候选清单"
  return <section className="border-t pt-6 lg:col-span-2"><div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-sm text-muted-foreground">近 90 天行为优先 + 近期有价核心品类补足</p><h2 className="mt-1 text-2xl font-semibold">商业商品候选</h2><p className="mt-2 text-sm text-muted-foreground">先处理真实浏览、查价和收藏商品；0 个价格来源表示需要先补价。</p></div><div className="flex items-center gap-3"><span className="font-mono text-sm text-muted-foreground">{items.length}/50 件</span><Button type="button" size="sm" variant="outline" disabled={!items.length} onClick={copyCandidates}><ClipboardCopy />{copyLabel}</Button></div></div><div className="mt-5 max-h-[34rem] divide-y overflow-auto border-y">{items.length ? items.map((item, index) => <div key={item.product_id} className="flex flex-wrap items-center gap-4 py-4"><span className="w-7 shrink-0 font-mono text-sm text-muted-foreground">{index + 1}</span><div className="min-w-48 flex-1"><p className="truncate font-medium">{item.product_name}</p><p className="mt-1 truncate text-xs text-muted-foreground">{item.brand || "品牌未登记"} · JAN {item.barcode || "未登记"}</p></div><div className="text-right text-xs text-muted-foreground"><p><span className="font-mono font-semibold text-foreground">{item.interest_score ?? 0}</span> 意向分</p><p className="mt-1">浏览 {item.product_views ?? 0} · 查价 {item.price_queries ?? 0} · 收藏 {item.favorite_count ?? 0}</p></div><div className="w-24 text-right"><p className="font-mono font-semibold">{formatPrice(item.minimum_price_yen)}</p><p className="mt-1 text-xs text-muted-foreground">{item.price_source_count ?? 0} 个来源</p></div><Button size="sm" variant="outline" onClick={() => onSelect(item)}>配置链接</Button></div>) : <p className="py-10 text-center text-sm text-muted-foreground">暂无符合条件的候选商品。</p>}</div></section>
}

function CommercialBulkImport({ onImport }) {
  const [partner, setPartner] = useState("rakuten")
  const [campaign, setCampaign] = useState("")
  const [rows, setRows] = useState("")
  const [isActive, setIsActive] = useState(false)
  const [error, setError] = useState("")

  const submit = async (event) => {
    event.preventDefault()
    let items
    try { items = parseCommercialOfferRows(rows) } catch (parseError) { setError(parseError.message); return }
    setError("")
    if (await onImport({ partner, campaign, is_active: isActive, items })) setRows("")
  }

  return <details className="border-t pt-6 lg:col-span-2"><summary className="cursor-pointer font-semibold">批量导入商业链接</summary><p className="mt-2 text-sm text-muted-foreground">每行粘贴“商品 ID + 空格或 Tab + HTTPS 联盟链接”；相同商品和合作方会更新。</p><form onSubmit={submit} className="mt-5 grid gap-4 sm:grid-cols-2"><Field label="合作方"><Input value={partner} onChange={(event) => setPartner(event.target.value)} pattern={String.raw`[a-z0-9_\-]{2,40}`} required /></Field><Field label="Campaign"><Input value={campaign} onChange={(event) => setCampaign(event.target.value)} maxLength={100} /></Field><label className="sm:col-span-2"><span className="mb-2 block text-sm font-medium">商品 ID 与链接</span><textarea value={rows} onChange={(event) => setRows(event.target.value)} className="min-h-40 w-full rounded-lg border bg-background px-3 py-2 font-mono text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" placeholder={"4987240210535\thttps://affiliate.example/item\n4560309833212\thttps://affiliate.example/item-2"} required /></label><label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} /> 导入后立即启用</label><div className="flex items-center justify-end"><Button type="submit"><Save />批量保存</Button></div>{error && <p className="text-sm text-destructive sm:col-span-2" role="alert">{error}</p>}</form></details>
}

function MembershipReadiness({ data = {} }) {
  const enabled = Number.isFinite(data.active_users)
  const metrics = [
    ["7 日回访率", data.seven_day_return_percent, "15%"],
    ["重复查价用户", data.repeat_price_query_users, "10 人"],
    ["重复查价占比", data.repeat_price_query_percent, "20%"],
  ]

  return <section className="border-t pt-6 lg:col-span-2"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-sm text-muted-foreground">近 {data.days || 30} 天</p><p className="mt-2 text-sm text-muted-foreground">重复查价指登录用户在至少两个不同日期成功查询价格。</p></div>{enabled && <Badge variant={data.membership_ready ? "default" : "outline"}>{data.membership_ready ? "可以进入方案设计" : "继续验证留存"}</Badge>}</div>{enabled ? <div className="mt-5 grid gap-x-6 gap-y-5 sm:grid-cols-3">{metrics.map(([label, value, target]) => <div key={label} className="border-t pt-3"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 font-mono text-2xl font-semibold">{value ?? 0}{label.includes("率") || label.includes("占比") ? "%" : ""}</p><p className="mt-1 text-xs text-muted-foreground">门槛 {target}</p></div>)}</div> : <div className="mt-5 border-y py-8"><p className="font-medium">会员决策指标尚未启用</p><p className="mt-1 text-sm text-muted-foreground">执行准备好的数据库迁移后再判断，不提前建设支付系统。</p></div>}</section>
}

function AffiliateReportWorkspace({ data = {}, form, setForm, onSave }) {
  const items = Array.isArray(data.items) ? data.items : []
  const statusLabel = { pending: "未确定", confirmed: "已确定", discarded: "已作废" }
  const metrics = [["确定订单", data.confirmed_orders], ["确定销售额", formatPrice(data.confirmed_sales_yen || 0)], ["确定佣金", formatPrice(data.confirmed_commission_yen || 0)], ["待确定佣金", formatPrice(data.pending_commission_yen || 0)]]

  return <section className="border-t pt-6 lg:col-span-2"><p className="text-sm text-muted-foreground">楽天官方成果报表</p><p className="mt-2 text-sm text-muted-foreground">按报表周期录入汇总值；相同合作方、周期和状态会直接更新。</p><Metrics items={metrics} columns={4} /><div className="mt-8 grid gap-10 lg:grid-cols-[0.8fr_1.2fr]"><form onSubmit={onSave} className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><FormInput label="开始日期" field="period_start" form={form} setForm={setForm} type="date" required /><FormInput label="结束日期" field="period_end" form={form} setForm={setForm} type="date" required /></div><div className="grid gap-4 sm:grid-cols-2"><FormInput label="合作方" field="partner" form={form} setForm={setForm} pattern={String.raw`[a-z0-9_\-]{2,40}`} required /><Field label="成果状态"><select value={form.result_status} onChange={(event) => setForm({ ...form, result_status: event.target.value })} className="h-11 w-full rounded-lg border bg-background px-3 text-sm"><option value="pending">未确定</option><option value="confirmed">已确定</option><option value="discarded">已作废</option></select></Field></div><div className="grid grid-cols-2 gap-4">{[["点击", "clicks"], ["订单", "orders"], ["销售额（日元）", "sales_yen"], ["佣金（日元）", "commission_yen"]].map(([label, key]) => <Field key={key} label={label}><Input type="number" min="0" step="1" value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} required /></Field>)}</div><FormInput label="备注" field="note" form={form} setForm={setForm} maxLength={500} /><Button type="submit"><Save /> 保存周期汇总</Button></form><div className="divide-y border-y">{items.length ? items.map((item) => <GlassAction type="button" key={item.id} onClick={() => setForm({ partner: item.partner, period_start: item.period_start, period_end: item.period_end, result_status: item.result_status, clicks: String(item.clicks), orders: String(item.orders), sales_yen: String(item.sales_yen), commission_yen: String(item.commission_yen), note: item.note || "" })} className="flex min-h-16 w-full items-center justify-between gap-4 py-3 text-left transition-colors hover:text-primary"><span className="min-w-0"><span className="block font-medium">{item.period_start} ～ {item.period_end}</span><span className="mt-1 block truncate text-xs text-muted-foreground">{item.partner} · {statusLabel[item.result_status] || item.result_status} · {item.orders} 单</span></span><span className="shrink-0 text-right"><span className="block font-mono font-semibold">{formatPrice(item.commission_yen)}</span><span className="mt-1 block text-xs text-muted-foreground">佣金</span></span></GlassAction>) : <p className="py-10 text-center text-sm text-muted-foreground">尚未录入成果报表。</p>}</div></div></section>
}

const tabs = [["shelf", "采集", ScanLine], ["review", "复核", PackageCheck], ["products", "商品", Boxes], ["stores", "门店", Building2], ["prices", "价格", Tags], ["business", "业务", Activity]]

function tabFromAddress() {
  const name = typeof window === "undefined" ? "" : window.location.hash.slice(1)
  return tabs.some(([value]) => value === name) ? name : "shelf"
}

function Editor({ kind, title, expanded, toggle, onSubmit, children }) {
  return <section className="min-w-0 self-start rounded-2xl border bg-card p-4 sm:p-5">
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-xl font-semibold">{title}</h2>
      <Button type="button" size="sm" variant="outline" className="min-h-11 lg:hidden" aria-controls={`admin-form-${kind}`} aria-expanded={expanded} onClick={toggle}>{expanded ? "收起表单" : "展开表单"}</Button>
    </div>
    <form id={`admin-form-${kind}`} onSubmit={onSubmit} className={expanded ? "" : "hidden lg:block"}>{children}</form>
  </section>
}

export default function AdminApp() {
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [tab, setActiveTab] = useState(tabFromAddress)
  const [shelfPricesOpened, setShelfPricesOpened] = useState(tab === "shelf")
  const [expandedEditor, setExpandedEditor] = useState("")

  function selectTab(value) {
    setActiveTab(value)
    if (value === "shelf") setShelfPricesOpened(true)
  }
  function setTab(value) {
    if (value !== tab) window.history.pushState(window.history.state, "", "#" + value)
    selectTab(value)
  }
  useEffect(() => {
    const restore = () => selectTab(tabFromAddress())
    window.addEventListener("hashchange", restore)
    return () => window.removeEventListener("hashchange", restore)
  }, [])

  function showEditor(kind) {
    setExpandedEditor(kind)
    requestAnimationFrame(() => {
      const input = document.getElementById("admin-form-" + kind)?.querySelector("input:not(:disabled), select:not(:disabled), textarea:not(:disabled)")
      input?.focus({ preventScroll: true })
      input?.scrollIntoView({ block: "center" })
    })
  }
  const [products, setProducts] = useState([])
  const [stores, setStores] = useState([])
  const [prices, setPrices] = useState([])
  const [priceReviews, setPriceReviews] = useState([])
  const [productReviews, setProductReviews] = useState([])
  const [profiles, setProfiles] = useState([])
  const [settings, setSettings] = useState({})
  const [telemetry, setTelemetry] = useState({})
  const [telemetryRecent, setTelemetryRecent] = useState([])
  const [telemetryDays, setTelemetryDays] = useState(7)
  const telemetryVersion = useRef(0)
  const [telemetryLoading, setTelemetryLoading] = useState(false)
  const [priceHealth, setPriceHealth] = useState({})
  const [priceAlertHealth, setPriceAlertHealth] = useState({})
  const [membershipReadiness, setMembershipReadiness] = useState({})
  const [affiliateReports, setAffiliateReports] = useState({})
  const [commercialOffers, setCommercialOffers] = useState([])
  const [commercialCandidates, setCommercialCandidates] = useState([])
  const [commercialValidation, setCommercialValidation] = useState({})
  const [productForm, setProductForm] = useState(blankProduct)
  const [storeForm, setStoreForm] = useState(blankStore)
  const [priceForm, setPriceForm] = useState(blankPrice)
  const [commercialForm, setCommercialForm] = useState(blankCommercialOffer)
  const [affiliateReportForm, setAffiliateReportForm] = useState(blankAffiliateReport)
  const [creditForm, setCreditForm] = useState({ user_id: "", amount: "", note: "" })
  const [settingForm, setSettingForm] = useState({ setting_key: "daily_free_price_references", setting_value: "" })
  const [loading, setLoading] = useState(true)
  const [authError, setAuthError] = useState("")
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState("")
  const [productQuery, setProductQuery] = useState("")
  const [storeQuery, setStoreQuery] = useState("")

  const [loadErrors, setLoadErrors] = useState([])
  const [dataLoading, setDataLoading] = useState(false)
  const [authAttempt, setAuthAttempt] = useState(0)
  const [revision, setRevision] = useState(0)
  const retryResources = useRef(null)
  const mutation = useRef(false)
  const productSearch = useRef({ query: "", version: 0 })
  const storeSearch = useRef({ query: "", version: 0 })
  const managing = tab !== "shelf" && tab !== "review"
  const primary = [...tabs.slice(0, 2), [managing ? tab : "products", "管理", Boxes]]
  const scope = tab === "shelf" ? "shelf" : tab === "business" ? "business" : "catalog"

  useEffect(() => {
    let active = true
    setLoading(true)
    setAuthError("")
    async function authorize() {
      try {
        const currentSession = await getSession()
        const currentProfile = currentSession ? await fetchCurrentProfile() : null
        if (!active) return
        setSession(currentSession)
        setProfile(currentProfile?.id === currentSession?.user.id ? currentProfile : null)
      } catch (error) {
        if (active) setAuthError(friendlyApiError(error))
      } finally {
        if (active) setLoading(false)
      }
    }
    void authorize()
    return () => { active = false }
  }, [authAttempt])

  const userId = session?.user.id
  useEffect(() => {
    if (!userId) return
    let active = true
    let unsubscribe
    subscribeAuthState((current) => {
      if (!active || current?.user.id === userId) return
      window.location.reload()
    }).then((stop) => {
      if (active) unsubscribe = stop
      else stop()
    }).catch(() => {})
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [userId])

  useEffect(() => {
    setLoadErrors([])
    const retry = retryResources.current
    retryResources.current = null
    if (profile?.role !== "admin" || scope === "shelf") {
      setDataLoading(false)
      return
    }

    let active = true
    const productVersion = productSearch.current.version
    const storeVersion = storeSearch.current.version
    const windowVersion = telemetryVersion.current
    const resources = [
      ["商品库", () => searchProducts(productSearch.current.query, 500, { curated: false }), (value) => {
        if (productVersion === productSearch.current.version) setProducts(value)
      }],
      ["门店库", () => searchStores(storeSearch.current.query, 500), (value) => {
        if (storeVersion === storeSearch.current.version) setStores(value)
      }],
      ["最近价格", () => fetchRecentPrices(100), setPrices],
      ["价格审核", () => fetchPendingPriceSubmissions(100), setPriceReviews],
      ["商品审核", () => fetchProductSubmissions(100), setProductReviews],
    ]
    if (scope === "business") resources.push(
      ["用户资料", () => adminFetchProfiles(100), setProfiles],
      ["业务设置", () => fetchAppSettings(), setSettings],
      ["使用统计", () => adminFetchTelemetrySummary({ days: telemetryDays }), (value) => {
        if (windowVersion === telemetryVersion.current) setTelemetry(value)
      }],
      ["最近使用事件", () => adminFetchTelemetryRecent({ limit: 30 }), setTelemetryRecent],
      ["价格覆盖", () => adminFetchPriceHealth({ days: 30, limit: 20 }), setPriceHealth],
      ["商业链接", () => adminFetchCommercialOffers(), setCommercialOffers],
      ["降价提醒", () => adminFetchPriceAlertSummary({ days: 7 }), setPriceAlertHealth],
      ["会员指标", () => adminFetchMembershipReadiness({ days: 30 }), setMembershipReadiness],
      ["成交与佣金", () => adminFetchAffiliateReports({ days: 180 }), setAffiliateReports],
      ["商业候选商品", () => adminFetchCommercialCandidates({ days: 90, limit: 50 }), setCommercialCandidates],
      ["商业验证", () => adminFetchCommercialValidation({ days: 30 }), setCommercialValidation],
    )
    setDataLoading(true)
    const requested = retry?.scope === scope ? resources.filter(([label]) => retry.labels.includes(label)) : resources
    Promise.allSettled(requested.map(async ([label, load, apply]) => {
      try {
        const value = await load()
        if (active) apply(value)
      } catch (error) {
        if (active) setLoadErrors((errors) => [...errors, { label, message: friendlyApiError(error) }])
      }
    })).then(() => { if (active) setDataLoading(false) })
    return () => { active = false }
  }, [profile, revision, scope])

  const refresh = () => setRevision((value) => value + 1)
  const retryFailed = () => {
    retryResources.current = { scope, labels: loadErrors.map(({ label }) => label) }
    refresh()
  }
  const act = async (work, success) => {
    if (mutation.current) return false
    mutation.current = true
    setBusy(true)
    setStatus("正在处理中…")
    try {
      await work()
      setStatus(success)
      refresh()
      return true
    } catch (error) {
      setStatus(friendlyApiError(error))
      return false
    } finally {
      mutation.current = false
      setBusy(false)
    }
  }

  const saveProduct = async (event) => { event.preventDefault(); if (await act(() => adminUpsertProduct(productForm), "商品已保存。")) setProductForm(blankProduct) }
  const saveStore = async (event) => {
    event.preventDefault()
    const lat = Number(storeForm.lat)
    const lng = Number(storeForm.lng)
    if (!String(storeForm.lat).trim() || !String(storeForm.lng).trim() || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) { setStatus("请输入有效的纬度（-90～90）和经度（-180～180）。"); return }
    if (await act(() => adminUpsertStore({ ...storeForm, lat, lng }), "门店已保存。")) setStoreForm(blankStore)
  }
  const savePrice = async (event) => {
    event.preventDefault()
    const price = Number(priceForm.price_yen)
    if (!Number.isSafeInteger(price) || price <= 0 || price > 2147483647) { setStatus("请输入大于 0 的整数日元价格。"); return }
    if (await act(() => adminUpsertPrice({ ...priceForm, price_yen: price, collected_at: priceForm.collected_at || new Date().toISOString() }), "价格已保存。")) setPriceForm(blankPrice)
  }
  const reviewPrice = async (id, action) => {
    if (!window.confirm(`确认${action === "approve" ? "通过" : "拒绝"}这条价格提交？`)) return
    if (await act(() => adminReviewPriceSubmission(id, action), "价格审核已完成。") && action === "approve") void recordTelemetryEvent("task_approved", { submission_type: "price" }).catch(() => {})
  }
  const reviewProduct = (id, action) => { if (window.confirm(`确认${action === "approve" ? "通过" : "拒绝"}这条商品提交？`)) act(() => adminReviewProductSubmission(id, action), "商品审核已完成。") }
  const remove = (type, id) => {
    if (!window.confirm(`确认删除 ${id}？此操作不可撤销。`)) return
    const action = type === "product" ? adminDeleteProduct : type === "store" ? adminDeleteStore : adminDeletePrice
    act(() => action(id), "记录已删除。")
  }
  const adjustCredits = async (event) => {
    event.preventDefault()
    const amount = Number(creditForm.amount)
    if (!Number.isInteger(amount) || amount === 0 || !creditForm.note.trim()) { setStatus("积分调整必须是非零整数，并填写原因。"); return }
    if (await act(() => adminAdjustCredits({ ...creditForm, amount }), "积分已调整。")) setCreditForm({ user_id: "", amount: "", note: "" })
  }
  const saveSetting = (event) => {
    event.preventDefault()
    const numeric = Number(settingForm.setting_value)
    if (!Number.isInteger(numeric) || numeric < 0) { setStatus("业务参数必须是大于或等于 0 的整数。"); return }
    act(() => adminUpdateAppSetting({ setting_key: settingForm.setting_key, setting_value: numeric }), "业务参数已更新。")
  }
  const saveCommercialOffer = async (event) => {
    event.preventDefault()
    if (await act(() => adminUpsertCommercialOffer(commercialForm), "商业链接已保存。")) setCommercialForm(blankCommercialOffer)
  }
  const importCommercialOffers = (payload) => act(() => adminBulkUpsertCommercialOffers(payload), `已批量保存 ${payload.items.length} 条商业链接。`)
  const saveAffiliateReport = async (event) => {
    event.preventDefault()
    const numeric = Object.fromEntries(["clicks", "orders", "sales_yen", "commission_yen"].map((key) => [key, Number(affiliateReportForm[key])]))
    if (affiliateReportForm.period_end < affiliateReportForm.period_start || Object.values(numeric).some((value) => !Number.isInteger(value) || value < 0)) { setStatus("请检查报表周期与非负整数金额。"); return }
    if (await act(() => adminUpsertAffiliateReport({ ...affiliateReportForm, ...numeric }), "联盟成果汇总已保存。")) setAffiliateReportForm(blankAffiliateReport)
  }
  const toggleCommercialOffer = (offer) => act(() => adminUpsertCommercialOffer({ ...offer, is_active: !offer.is_active }), offer.is_active ? "商业链接已停用。" : "商业链接已启用。")
  const selectCommercialCandidate = (candidate) => {
    setProducts((items) => items.some((item) => item.id === candidate.product_id) ? items : [{ id: candidate.product_id, name: candidate.product_name }, ...items])
    setCommercialForm({ ...blankCommercialOffer, product_id: candidate.product_id })
  }
  const selectCommercialProduct = (item) => {
    setProducts((items) => items.some((product) => String(product.id) === String(item.id)) ? items : [item, ...items])
    setCommercialForm((form) => ({ ...form, product_id: item.id, product_name: item.name }))
  }
  async function searchCatalog(search, load, apply, query) {
    const version = ++search.current.version
    search.current.query = query
    try {
      const rows = await load(query)
      if (version !== search.current.version) return null
      apply(rows)
      return rows
    } catch (error) {
      if (version === search.current.version) setStatus(friendlyApiError(error))
      return null
    }
  }

  const findProducts = (event) => {
    event.preventDefault()
    void searchCatalog(productSearch, (query) => searchProducts(query, 500, { curated: false }), setProducts, productQuery)
  }
  const findStores = (event) => {
    event.preventDefault()
    void searchCatalog(storeSearch, (query) => searchStores(query, 500), setStores, storeQuery)
  }
  const openProduct = async (item) => {
    const query = item.barcode || item.name || item.id
    setProductQuery(query)
    setTab("products")
    const rows = await searchCatalog(productSearch, (query) => searchProducts(query, 500, { curated: false }), setProducts, query)
    if (!rows || !item.promoted_product_id) return
    const product = rows.find(row => row.id === item.promoted_product_id)
    if (!product) {
      setStatus("暂时无法找到已晋升的临时商品，请重试。")
      return
    }
    setProductForm({ ...blankProduct, ...product, name: product.name.startsWith("待完善商品") ? (item.name.startsWith("待完善商品") ? "" : item.name) : product.name })
    showEditor("products")
  }
  const changeTelemetryWindow = async (days) => {
    if (telemetryLoading || days === telemetryDays) return
    telemetryVersion.current++
    setTelemetryLoading(true)
    try { setTelemetry(await adminFetchTelemetrySummary({ days })); setTelemetryDays(days) }
    catch (error) { setStatus(friendlyApiError(error)) }
    finally { setTelemetryLoading(false) }
  }

  if (loading) return <AppShell title="管理后台"><AppLoading label="正在核验管理员权限" /></AppShell>
  if (authError) return <AppShell title="无法核验管理员权限" description={authError}>
    <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8">
      <Button onClick={() => setAuthAttempt((value) => value + 1)}><RefreshCw />重试</Button>
    </div>
  </AppShell>
  if (!session) return <AppShell eyebrow="管理后台" title="需要登录" description="请使用管理员账号继续。"><div className="mx-auto max-w-[1440px] px-4 pb-24"><Button asChild><a href={appPath(`/login/?redirect=${encodeURIComponent(appPath("/admin/"))}`)}>登录</a></Button></div></AppShell>
  if (profile?.role !== "admin") return <AppShell eyebrow="管理后台" title="没有管理员权限" description="当前账号只能使用个人功能。" session={session} profile={profile}><div className="mx-auto max-w-[1440px] px-4 pb-24"><Button asChild><a href={appPath("/me/")}>返回个人中心</a></Button></div></AppShell>

  const pendingReviews = priceReviews.length + productReviews.length
  const staleDays = Math.max(1, Number(settings.stale_price_days) || 30)
  const staleBefore = Date.now() - staleDays * 86400000
  const operations = [
    ["待审核", pendingReviews, "review"],
    ["商品资料缺项", products.filter((item) => !item.brand || !item.pack || !item.image_url).length, "products"],
    ["门店资料缺项", stores.filter((item) => !item.address || item.lat == null || item.lng == null || !Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lng))).length, "stores"],
    [`近期过期报价（${staleDays} 天）`, prices.filter((item) => { const time = new Date(item.collected_at).getTime(); return !Number.isFinite(time) || time < staleBefore }).length, "prices"],
    ["通知终止失败", priceAlertHealth.terminal_failures ?? 0, "business"],
  ]
  return (
    <AppShell session={session} profile={profile}>
      <section className="mx-auto max-w-[1320px] px-3 pb-24 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between gap-3 py-4 sm:py-6">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">管理工作台</h1>
          {tab !== "shelf" && <GlassButton size="lg" pull={false} onClick={refresh} disabled={busy || dataLoading}><RefreshCw className={dataLoading ? "animate-spin" : ""} /> 刷新</GlassButton>}
        </header>
        <div className="admin-tabs flex gap-1 overflow-x-auto rounded-2xl p-1.5" role="tablist" aria-label="管理功能">
          {primary.map(([value, label, Icon], i) => <GlassAction key={value} type="button" disabled={busy} id={`admin-tab-${value}`} role="tab" tabIndex={tab === value ? 0 : -1}
            aria-selected={tab === value} aria-controls={`admin-panel-${value}`}
            aria-description={value === "review" && pendingReviews > 0 ? `待审核 ${pendingReviews} 条` : undefined}
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-medium text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-selected:bg-primary aria-selected:text-primary-foreground"
            onClick={() => setTab(value)} onKeyDown={event => {
              const target = { ArrowRight: (i+1) % primary.length, ArrowLeft: (i+primary.length-1) % primary.length, Home: 0, End: primary.length-1 }[event.key]
              if (target === undefined) return
              event.preventDefault()
              const [next] = primary[target]
              setTab(next)
              document.getElementById("admin-tab-" + next)?.focus()
            }}><Icon aria-hidden="true" className="size-4 shrink-0" />{label}
              {value === "review" && pendingReviews > 0 && <span aria-hidden="true" className="rounded-full bg-current/10 px-1.5 text-xs tabular-nums">{pendingReviews > 99 ? "99+" : pendingReviews}</span>}
            </GlassAction>)}
        </div>
        {managing && <nav aria-label="数据管理" className="mt-3 flex flex-wrap gap-2">
          {tabs.slice(2).map(([value,label]) => <Button key={value} size="sm" variant={tab === value ? "default" : "outline"} aria-pressed={tab === value} disabled={busy} onClick={() => setTab(value)}>{label}</Button>)}
        </nav>}
        <div inert={busy || undefined} aria-busy={busy} className={busy ? "opacity-70" : ""}>
        {status && <div className="mt-6 rounded-xl border bg-card px-4 py-3 text-sm" role="status">{status}</div>}
        {dataLoading && <p className="mt-4 text-sm text-muted-foreground" role="status">正在加载当前工作区…</p>}
        {loadErrors.length > 0 && <div className="mt-4 rounded-xl border px-4 py-3 text-sm">
          <details><summary className="cursor-pointer">未加载：{loadErrors.map(({ label }) => label).join("、")}</summary>
            <ul className="mt-2 space-y-1">{loadErrors.map(({ label, message }) => <li key={label}>{label}：{message}</li>)}</ul>
          </details>
          <Button variant="link" size="sm" disabled={busy || dataLoading} onClick={retryFailed}>重试未加载的数据</Button>
        </div>}
        {tab !== "shelf" && <details className="mt-4 rounded-xl border bg-card px-4" aria-label="运营待办概览"><summary className="cursor-pointer py-3 text-sm font-medium">运营待办概览</summary><div className="grid grid-cols-2 gap-3 pb-4 sm:grid-cols-5">{operations.map(([label, value, target]) => <GlassAction type="button" key={label} onClick={() => setTab(target)} className="min-h-16 border-t pt-3 text-left transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="block text-xs text-muted-foreground">{label}</span><span className="mt-1 block font-mono text-2xl font-semibold">{value}</span></GlassAction>)}</div></details>}

        {shelfPricesOpened && <div id="admin-panel-shelf" role="tabpanel" aria-labelledby="admin-tab-shelf" hidden={tab !== "shelf"} className="mt-6">
          <AdminShelfPrices key={session.user.id} userId={session.user.id} loadedStores={stores} visible={tab === "shelf"} onSaved={refresh} />
        </div>}

        {tab === "review" && <div id="admin-panel-review" role="tabpanel" aria-labelledby="admin-tab-review" className="app-enter mt-5 grid gap-6 lg:grid-cols-2">
          <section><div className="flex items-end justify-between"><div><p className="text-sm text-muted-foreground">社区价格</p><h2 className="mt-1 text-2xl font-semibold">待审核价格</h2></div><Badge>{priceReviews.length}</Badge></div><div className="mt-5 divide-y border-y">{priceReviews.length ? priceReviews.map((item) => <div key={item.id} className="py-5"><div className="flex items-start justify-between gap-4"><div><p className="font-medium">{item.products?.name || item.product_id}</p><p className="mt-1 text-xs text-muted-foreground">{item.stores?.name || item.store_id} · {dateText(item.created_at)} · {item.note || "无备注"}</p></div><span className="font-mono font-semibold">{formatPrice(item.price_yen)}</span></div><div className="mt-4 flex gap-2"><Button size="sm" onClick={() => reviewPrice(item.id, "approve")}>通过</Button><Button size="sm" variant="outline" onClick={() => reviewPrice(item.id, "reject")}>拒绝</Button></div></div>) : <p className="py-8 text-center text-sm text-muted-foreground">没有待审核价格。</p>}</div></section>
          <section><div className="flex items-end justify-between"><div><p className="text-sm text-muted-foreground">扫码补录</p><h2 className="mt-1 text-2xl font-semibold">待审核商品</h2></div><Badge>{productReviews.length}</Badge></div><div className="mt-5 divide-y border-y">{productReviews.length ? productReviews.map((item) => <div key={item.id} className="py-5"><div><p className="font-medium">{item.name}</p><p className="mt-1 text-xs text-muted-foreground">{item.brand || "品牌未登记"} · JAN {item.barcode} · {item.pack || "规格未登记"}</p></div><div className="mt-4 flex gap-2">{item.promoted_product_id ? <Button size="sm" onClick={() => openProduct(item)}>完善资料</Button> : <><Button size="sm" onClick={() => reviewProduct(item.id, "approve")}>通过</Button><Button size="sm" variant="outline" onClick={() => reviewProduct(item.id, "reject")}>拒绝</Button></>}</div></div>) : <p className="py-8 text-center text-sm text-muted-foreground">没有待审核商品。</p>}</div></section>
        </div>}

        {tab === "products" && <div id="admin-panel-products" role="tabpanel" aria-labelledby="admin-tab-products" className="mt-4 grid gap-5 lg:grid-cols-[0.75fr_1.25fr]"><Editor kind="products" title={productForm.needs_details ? "完善商品资料" : productForm.id ? "编辑商品" : "新增商品"} expanded={expandedEditor === "products"} toggle={() => expandedEditor === "products" ? setExpandedEditor("") : showEditor("products")} onSubmit={saveProduct}><div className="mt-6 space-y-4"><Field label="商品 ID"><Input disabled={Boolean(productForm.needs_details)} value={productForm.id} onChange={(e) => setProductForm({ ...productForm, id: e.target.value })} placeholder="可与 JAN 相同" /></Field><Field label="JAN 码"><Input disabled={Boolean(productForm.needs_details)} value={productForm.barcode} onChange={(e) => setProductForm({ ...productForm, barcode: e.target.value })} inputMode="numeric" required /></Field><FormInput label="商品名称" field="name" form={productForm} setForm={setProductForm} required /><FormInput label="品牌" field="brand" form={productForm} setForm={setProductForm} /><div className="grid gap-4 sm:grid-cols-2"><FormInput label="规格" field="pack" form={productForm} setForm={setProductForm} /><FormInput label="分类" field="category" form={productForm} setForm={setProductForm} /></div><FormInput label="图片 URL" field="image_url" form={productForm} setForm={setProductForm} type="url" /><Field label="商品说明"><textarea value={productForm.description} onChange={(e) => setProductForm({ ...productForm, description: e.target.value })} className="min-h-24 w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" /></Field><div className="flex gap-2"><Button type="submit"><Save /> 保存</Button><Button type="button" variant="outline" onClick={() => setProductForm(blankProduct)}>清空</Button></div></div></Editor><section><h2 className="text-2xl font-semibold">商品库</h2><form onSubmit={findProducts} className="mt-4 flex gap-2"><Input type="search" value={productQuery} onChange={(event) => setProductQuery(event.target.value)} placeholder="商品名、品牌、分类或 JAN 码" aria-label="搜索后台商品" /><Button type="submit" variant="outline">搜索</Button></form><div className="mt-5 divide-y border-y">{products.map((item) => <div key={item.id} className="flex items-center gap-2 py-4 sm:gap-4"><div className="min-w-0 flex-1"><p className="truncate font-medium">{item.name}</p><p className="mt-1 truncate text-xs text-muted-foreground">{item.brand || "品牌未登记"} · {item.pack || "规格未登记"} · JAN {item.barcode}</p></div><Button size="sm" variant="ghost" onClick={() => { setProductForm({ ...blankProduct, ...item }); showEditor("products") }} aria-label={`编辑 ${item.name}`}>编辑</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => remove("product", item.id)} aria-label={`删除 ${item.name}`}>删除</Button></div>)}</div></section></div>}

        {tab === "stores" && <div id="admin-panel-stores" role="tabpanel" aria-labelledby="admin-tab-stores" className="mt-4 grid gap-5 lg:grid-cols-[0.75fr_1.25fr]"><Editor kind="stores" title={storeForm.id ? "编辑门店" : "新增门店"} expanded={expandedEditor === "stores"} toggle={() => expandedEditor === "stores" ? setExpandedEditor("") : showEditor("stores")} onSubmit={saveStore}><div className="mt-6 space-y-4"><FormInput label="门店 ID" field="id" form={storeForm} setForm={setStoreForm} /><FormInput label="门店名称" field="name" form={storeForm} setForm={setStoreForm} required /><FormInput label="连锁名" field="chain_name" form={storeForm} setForm={setStoreForm} /><div className="grid gap-4 sm:grid-cols-2"><FormInput label="都道府县" field="pref" form={storeForm} setForm={setStoreForm} /><FormInput label="城市" field="city" form={storeForm} setForm={setStoreForm} /></div><FormInput label="地址" field="address" form={storeForm} setForm={setStoreForm} /><div className="grid gap-4 sm:grid-cols-2"><Field label="纬度"><Input type="number" step="any" value={storeForm.lat} onChange={(e) => setStoreForm({ ...storeForm, lat: e.target.value })} required /></Field><Field label="经度"><Input type="number" step="any" value={storeForm.lng} onChange={(e) => setStoreForm({ ...storeForm, lng: e.target.value })} required /></Field></div><FormInput label="营业时间" field="hours" form={storeForm} setForm={setStoreForm} /><div className="flex gap-2"><Button type="submit"><Save /> 保存</Button><Button type="button" variant="outline" onClick={() => setStoreForm(blankStore)}>清空</Button></div></div></Editor><section><h2 className="text-2xl font-semibold">门店库</h2><form onSubmit={findStores} className="mt-4 flex gap-2"><Input type="search" value={storeQuery} onChange={(event) => setStoreQuery(event.target.value)} placeholder="店名、连锁、城市或地址" aria-label="搜索后台门店" /><Button type="submit" variant="outline">搜索</Button></form><div className="mt-5 divide-y border-y">{stores.map((item) => <div key={item.id} className="flex items-center gap-2 py-4 sm:gap-4"><div className="min-w-0 flex-1"><p className="truncate font-medium">{item.name}</p><p className="mt-1 truncate text-xs text-muted-foreground">{item.chain_name || "独立门店"} · {[item.pref, item.city, item.address].filter(Boolean).join(" ")}</p></div><Button size="sm" variant="ghost" onClick={() => { setStoreForm({ ...blankStore, ...item, lat: String(item.lat ?? ""), lng: String(item.lng ?? "") }); showEditor("stores") }} aria-label={`编辑 ${item.name}`}>编辑</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => remove("store", item.id)} aria-label={`删除 ${item.name}`}>删除</Button></div>)}</div></section></div>}

        {tab === "prices" && <div id="admin-panel-prices" role="tabpanel" aria-labelledby="admin-tab-prices" className="mt-4 grid gap-5 lg:grid-cols-[0.75fr_1.25fr]"><Editor kind="prices" title={priceForm.id ? "编辑门店价格" : "录入门店价格"} expanded={expandedEditor === "prices"} toggle={() => expandedEditor === "prices" ? setExpandedEditor("") : showEditor("prices")} onSubmit={savePrice}><div className="mt-6 space-y-4"><EntitySelect label="商品" placeholder="选择商品" value={priceForm.product_id} options={products} selectedName={priceForm.products?.name} onChange={(value) => setPriceForm((form) => ({ ...form, product_id: value }))} required /><EntitySelect label="门店" placeholder="选择门店" value={priceForm.store_id} options={stores} selectedName={priceForm.stores?.name} onChange={(value) => setPriceForm((form) => ({ ...form, store_id: value }))} required /><Field label="价格（日元）"><Input type="number" min="1" step="1" value={priceForm.price_yen} onChange={(e) => setPriceForm({ ...priceForm, price_yen: e.target.value })} required /></Field><FormInput label="备注" field="note" form={priceForm} setForm={setPriceForm} /><label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={priceForm.is_member_price} onChange={(e) => setPriceForm({ ...priceForm, is_member_price: e.target.checked })} /> 会员价</label><Button type="submit"><Save /> 保存价格</Button></div></Editor><section><h2 className="text-2xl font-semibold">最近价格</h2><div className="mt-5 divide-y border-y">{prices.map((item) => <div key={item.id} className="flex flex-wrap items-center gap-2 py-4 sm:gap-4"><div className="min-w-48 flex-1"><p className="truncate font-medium">{item.products?.name || item.product_id}</p><p className="mt-1 truncate text-xs text-muted-foreground">{item.stores?.name || item.store_id} · {dateText(item.collected_at)}</p></div><span className="font-mono font-semibold">{formatPrice(item.price_yen)}</span><Button size="sm" variant="ghost" onClick={() => { setPriceForm({ ...blankPrice, ...item, price_yen: String(item.price_yen) }); showEditor("prices") }} aria-label="编辑价格">编辑</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => remove("price", item.id)} aria-label="删除价格">删除</Button></div>)}</div></section></div>}

        {tab === "business" && <div id="admin-panel-business" role="tabpanel" aria-labelledby="admin-tab-business" className="mt-5 grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border bg-card p-5 sm:p-6"><div className="flex items-start justify-between"><div><h2 className="text-xl font-semibold">调整用户积分</h2></div><Coins className="size-5 text-primary" /></div><form onSubmit={adjustCredits} className="mt-6 space-y-4"><Field label="用户"><select value={creditForm.user_id} onChange={(e) => setCreditForm({ ...creditForm, user_id: e.target.value })} className="h-11 w-full rounded-lg border bg-background px-3 text-sm" required><option value="">选择用户</option>{profiles.map((item) => <option key={item.id} value={item.id}>{item.email || item.id}</option>)}</select></Field><Field label="增减积分"><Input type="number" step="1" value={creditForm.amount} onChange={(e) => setCreditForm({ ...creditForm, amount: e.target.value })} placeholder="例如 10 或 -10" required /></Field><FormInput label="调整原因" field="note" form={creditForm} setForm={setCreditForm} placeholder="必填，写入积分流水" required /><Button type="submit">调整积分</Button></form></section>
          <section className="rounded-2xl border bg-card p-5 sm:p-6"><div className="flex items-start justify-between"><div><h2 className="text-xl font-semibold">业务参数</h2></div><ShieldAlert className="size-5 text-primary" /></div><form onSubmit={saveSetting} className="mt-6 space-y-4"><Field label="参数"><select value={settingForm.setting_key} onChange={(e) => setSettingForm({ ...settingForm, setting_key: e.target.value })} className="h-11 w-full rounded-lg border bg-background px-3 text-sm">{settingOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field><Field label="新值"><Input type="number" min="0" step="1" value={settingForm.setting_value} onChange={(e) => setSettingForm({ ...settingForm, setting_value: e.target.value })} required /></Field><Button type="submit">更新参数</Button></form><pre className="mt-6 max-h-56 overflow-auto rounded-xl bg-muted p-4 text-xs">{JSON.stringify(settings, null, 2)}</pre></section>
          <CommercialCoverageSummary data={commercialValidation} />
          <CommercialCandidates items={commercialCandidates} onSelect={selectCommercialCandidate} />
          <CommercialBulkImport onImport={importCommercialOffers} />
          <CommercialProductSearch onSelect={selectCommercialProduct} />
          <section className="border-t pt-6 lg:col-span-2"><div><p className="text-sm text-muted-foreground">楽天联盟 MVP</p><h2 className="mt-1 text-2xl font-semibold">商业链接</h2><p className="mt-2 text-sm text-muted-foreground">仅启用已核对商品与目标地址的链接；点击数来自服务端归因记录。</p></div><div className="mt-7 grid gap-10 lg:grid-cols-[0.8fr_1.2fr]"><form onSubmit={saveCommercialOffer} className="space-y-4 lg:sticky lg:top-24 lg:self-start"><EntitySelect label="商品" placeholder="选择商品" value={commercialForm.product_id} options={products} selectedName={commercialForm.product_name || commercialForm.product_id} onChange={(value) => setCommercialForm((form) => ({ ...form, product_id: value }))} required /><EntitySelect label="门店（可选）" placeholder="不限门店" value={commercialForm.store_id} options={stores} selectedName={commercialForm.store_name} onChange={(value) => setCommercialForm((form) => ({ ...form, store_id: value }))} /><div className="grid gap-4 sm:grid-cols-2"><FormInput label="合作方" field="partner" form={commercialForm} setForm={setCommercialForm} pattern={String.raw`[a-z0-9_\-]{2,40}`} required /><FormInput label="Campaign" field="campaign" form={commercialForm} setForm={setCommercialForm} maxLength={100} /></div><FormInput label="HTTPS 跳转地址" field="destination_url" form={commercialForm} setForm={setCommercialForm} type="url" pattern="https://.*" required /><label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={commercialForm.is_active} onChange={(e) => setCommercialForm({ ...commercialForm, is_active: e.target.checked })} /> 保存后立即启用</label><div className="flex gap-2"><Button type="submit"><Save />{commercialForm.id ? "保存修改" : "新增链接"}</Button>{commercialForm.id && <Button type="button" variant="outline" onClick={() => setCommercialForm(blankCommercialOffer)}>取消编辑</Button>}</div></form><div className="divide-y border-y">{commercialOffers.length ? commercialOffers.map((offer) => <div key={offer.id} className="py-4"><div className="flex flex-wrap items-start justify-between gap-4"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="font-medium">{offer.product_name || offer.product_id}</p><Badge variant={offer.is_active ? "default" : "outline"}>{offer.is_active ? "已启用" : "已停用"}</Badge></div><p className="mt-1 truncate text-xs text-muted-foreground">{offer.partner} · {offer.campaign || "无 campaign"} · {offer.store_name || "不限门店"}</p><p className="mt-1 font-mono text-xs text-muted-foreground">点击 {offer.click_count ?? 0}</p></div><div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setCommercialForm({ ...blankCommercialOffer, ...offer })}>编辑</Button><Button size="sm" variant="outline" onClick={() => toggleCommercialOffer(offer)}>{offer.is_active ? "停用" : "启用"}</Button></div></div></div>) : <p className="py-10 text-center text-sm text-muted-foreground">还没有商业链接。</p>}</div></div></section>
          <BusinessDetails title="价格覆盖健康度"><PriceHealthSummary data={priceHealth} onOpenProduct={openProduct} /></BusinessDetails>
          <BusinessDetails title="成交与佣金"><AffiliateReportWorkspace data={affiliateReports} form={affiliateReportForm} setForm={setAffiliateReportForm} onSave={saveAffiliateReport} /></BusinessDetails>
          <BusinessDetails title="降价提醒发送健康度"><PriceAlertHealth data={priceAlertHealth} /></BusinessDetails>
          <BusinessDetails title="会员功能决策门槛"><MembershipReadiness data={membershipReadiness} /></BusinessDetails>
          <section className="border-t pt-6 lg:col-span-2"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-sm text-muted-foreground">近 {telemetry.days || telemetryDays} 天</p><h2 className="mt-1 text-2xl font-semibold">商业与供给漏斗</h2><p className="mt-2 text-sm text-muted-foreground">会话转化按匿名会话去重，任务与积分按窗口内业务流水统计。</p></div><div className="flex gap-1" aria-label="商业漏斗统计窗口">{[7, 30, 90].map((days) => <Button key={days} size="sm" variant={telemetryDays === days ? "default" : "ghost"} aria-pressed={telemetryDays === days} disabled={telemetryLoading} onClick={() => changeTelemetryWindow(days)}>{days} 天</Button>)}</div></div><TelemetrySummary data={telemetry} /><div className="mt-10"><h3 className="font-semibold">最近事件</h3><div className="mt-3 divide-y border-y">{telemetryRecent.length ? telemetryRecent.slice(0, 12).map((item, index) => <div key={item.id || `${item.event_name}-${index}`} className="flex flex-wrap items-center justify-between gap-3 py-4"><div className="min-w-0"><p className="font-medium">{item.event_name || "unknown"}</p><p className="mt-1 truncate text-xs text-muted-foreground">{item.email || item.user_id || "anonymous"} · {dateText(item.occurred_at)}</p></div><code className="max-w-full truncate text-xs text-muted-foreground">{JSON.stringify(item.payload || {})}</code></div>) : <p className="py-8 text-center text-sm text-muted-foreground">暂无最近事件。</p>}</div></div></section>
        </div>}
        </div>
      </section>
    </AppShell>
  )
}

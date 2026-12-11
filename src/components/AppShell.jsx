import { GlassAction } from "@/components/ui/button"
import { useEffect, useState } from "react"
import { Moon, ScanLine, Search, ShieldCheck, Sun, UserRound } from "lucide-react"

import BrandLink from "@/components/BrandLink"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/liquid-glass/glass-card"
import { appPath } from "@/lib/paths.mjs"

function ThemeButton() {
  const toggle = () => {
    const next = !document.documentElement.classList.contains("dark")
    document.documentElement.classList.toggle("dark", next)
    try { localStorage.setItem("theme", next ? "dark" : "light") } catch {}
  }
  return <Button variant="ghost" size="icon" className="size-11" onClick={toggle} aria-label="切换颜色模式"><Moon className="dark:hidden" /><Sun className="hidden dark:block" /></Button>
}

function NavAction({ icon: Icon, label, name = label, href, onClick, current, primary }) {
  const props = { className: primary ? "app-tab app-tab-scan" : "app-tab", "aria-label": name, "aria-current": current ? "location" : undefined }
  const content = <><Icon aria-hidden="true" /><span>{label}</span></>
  return href ? <GlassAction asChild><a {...props} href={href}>{content}</a></GlassAction> : <GlassAction {...props} type="button" onClick={onClick}>{content}</GlassAction>
}

export function SiteHeader({ session, isAdmin, catalogHref = appPath("/"), onSearch, onScan, onLogin, showLogin = true, section }) {
  const [route, setRoute] = useState("")
  useEffect(() => {
    setRoute(window.location.pathname.replace(/\/$/, "").split("/").pop())
  }, [])
  const active = section || ({ product: "catalog", me: "account", login: "account", admin: "admin" }[route])
  return <>
    <header className="site-header app-topbar">
      <BrandLink />
      <div className="flex items-center gap-1">
        {isAdmin && <NavAction href={appPath("/admin/")} icon={ShieldCheck} label="管理" name="管理后台" current={active === "admin"} />}
        <ThemeButton />
      </div>
    </header>
    <nav className="app-nav" aria-label="主导航">
      <NavAction href={onSearch ? undefined : catalogHref} onClick={onSearch} icon={Search} label="比价" name={onSearch ? "搜索商品" : "商品比价"} current={active === "catalog"} />
      <NavAction href={onScan ? undefined : appPath("/scan/")} onClick={onScan} icon={ScanLine} label="扫码" name="扫码检索" primary current={active === "scan"} />
      {session ? <NavAction href={appPath("/me/")} icon={UserRound} label="我的" name="我的账户" current={active === "account"} />
        : showLogin && <NavAction href={onLogin ? undefined : appPath("/login/")} onClick={onLogin} icon={UserRound} label="登录" current={active === "account"} />}
    </nav>
  </>
}

export function AppLoading({ label = "正在加载" }) {
  return (
    <div className="mx-auto max-w-[1200px] px-4 pb-24 sm:px-6 lg:px-8" role="status" aria-live="polite">
      <span className="mb-4 block text-sm text-foreground">{label}</span>
      <div className="grid gap-5 motion-safe:animate-pulse" aria-hidden="true">
        <div className="h-36 rounded-3xl bg-muted sm:h-44" />
        <div className="grid gap-5 sm:grid-cols-[0.8fr_1.2fr]">
          <div className="h-64 rounded-3xl bg-muted/80" />
          <div className="space-y-4 rounded-3xl border p-6"><div className="h-5 w-1/3 rounded bg-muted" /><div className="h-12 rounded-xl bg-muted" /><div className="h-12 rounded-xl bg-muted" /><div className="h-12 w-2/3 rounded-xl bg-muted" /></div>
        </div>
      </div>
    </div>
  )
}

export default function AppShell({ children, eyebrow, title, description, session, profile, actions }) {
  return (
      <div className="app-frame min-h-[100dvh] bg-background text-foreground">
      <SiteHeader session={session} isAdmin={profile?.role === "admin"} />
      <main id="main-content" tabIndex={-1}>
        {(title || eyebrow) && (
          <section className="app-enter mx-auto max-w-[1200px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
            <GlassCard className="page-heading grid gap-3 rounded-[1.75rem] p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
              <div className="min-w-0 max-w-5xl">
                {eyebrow && <p className="text-xs font-semibold tracking-[0.08em] text-primary">{eyebrow}</p>}
                {title && <h1 className="mt-1 break-words text-2xl font-semibold leading-tight tracking-[-0.035em] sm:text-3xl">{title}</h1>}
                {description && <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{description}</p>}
              </div>
              {actions}
            </GlassCard>
          </section>
        )}
        {children}
      </main>
      </div>
  )
}

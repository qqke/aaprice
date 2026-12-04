import { useEffect, useRef } from "react"
import { turnstileEnabled, turnstileSiteKey } from "@/lib/aprice-api.mjs"

export default function Turnstile({ onToken }) {
  const mountRef = useRef(null)
  useEffect(() => {
    if (!turnstileEnabled) return undefined
    let active = true, script, widget
    const update = (token) => { if (active) onToken(String(token || "")) }
    const render = () => {
      if (!active || !mountRef.current || !window.turnstile || widget !== undefined) return
      widget = window.turnstile.render(mountRef.current, {
        sitekey: turnstileSiteKey,
        callback: update,
        "expired-callback": () => update(""),
        "error-callback": () => update(""),
      })
    }
    if (window.turnstile) render()
    else {
      script = document.querySelector("script[data-aprice-turnstile]")
      if (!script) {
        script = document.createElement("script")
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        script.async = true
        script.defer = true
        script.dataset.apriceTurnstile = "true"
        document.head.append(script)
      }
      script.addEventListener("load", render, { once: true })
    }
    return () => {
      active = false
      script?.removeEventListener("load", render)
      if (widget !== undefined) window.turnstile?.remove(widget)
      onToken("")
    }
  }, [])
  return turnstileEnabled ? <div ref={mountRef} className="min-h-[65px]" aria-label="人机验证" /> : null
}

import { useEffect, useState } from "react"
import { Check } from "lucide-react"

export default function SaveNotice({ notice }) {
  const [dismissed, setDismissed] = useState(null)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setDismissed(notice), 3000)
    return () => clearTimeout(timer)
  }, [notice])

  if (!notice || notice === dismissed) return null
  return <div role="status" className="pointer-events-none fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top))] z-[80] mx-auto flex w-fit max-w-sm items-center gap-3 rounded-2xl border bg-popover px-5 py-3 text-popover-foreground shadow-xl">
    <Check aria-hidden="true" className="size-5 shrink-0 text-primary" />
    <div><strong>{notice.text}</strong><p className="text-sm text-muted-foreground">{notice.detail}</p></div>
  </div>
}

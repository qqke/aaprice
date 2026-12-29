import type { HTMLAttributes } from "react"
import { cn } from "@/lib/utils"

export function GlassCard({ material = "clear", className, ...props }: HTMLAttributes<HTMLDivElement> & { material?: "clear" | "tinted" }) {
  return <div className={cn("rounded-3xl border shadow-sm", material === "clear" && "bg-card text-card-foreground", className)} {...props} />
}

export default GlassCard

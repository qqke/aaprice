import { Popover } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export const GlassPopover = Popover.Root
export const GlassPopoverTrigger = Popover.Trigger
export const GlassPopoverTitle = "h2"
export function GlassPopoverContent({ className, ...props }: ComponentProps<typeof Popover.Content>) {
  return <Popover.Portal>
    <Popover.Content aria-label="筛选与排序" collisionPadding={12} sideOffset={8}
      className={cn("flex flex-col gap-3 rounded-2xl border bg-popover text-popover-foreground shadow-lg", className)} {...props} />
  </Popover.Portal>
}
export const GlassPopoverClose = Popover.Close

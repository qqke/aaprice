import { GlassLayer } from "@/components/liquid-glass/glass-layer"
import * as React from "react"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const base = "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
const variants = {
  default: "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
  outline: "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
  secondary: "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
  ghost: "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
  destructive: "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
  link: "text-primary underline-offset-4 hover:underline",
}
const sizes = {
  default: "h-11 gap-1.5 px-3 md:h-10 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
  sm: "h-11 gap-1 rounded-[min(var(--radius-md),12px)] px-3 text-[0.8rem] md:h-9 in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
  lg: "h-12 gap-1.5 px-4 md:h-11 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
  icon: "size-11 md:size-10",
  "icon-sm": "size-11 rounded-[min(var(--radius-md),12px)] md:size-9 in-data-[slot=button-group]:rounded-lg",
  "icon-lg": "size-12 md:size-11",
}

type Props = React.ComponentProps<"button"> & {
  variant?: keyof typeof variants
  size?: keyof typeof sizes
  asChild?: boolean
}

export function Button({ className, variant = "default", size = "default", asChild = false, ...props }: Props) {
  return <GlassAction asChild={asChild} data-slot="button" data-variant={variant} data-size={size}
    className={cn(base, variants[variant], sizes[size], className)} {...props} />
}

// Keep native submit, ref and link semantics. Only interactive hosts need live optics.
export function GlassAction({ asChild = false, children, ...props }: React.ComponentProps<"button"> & { asChild?: boolean }) {
  const [active, setActive] = React.useState(false)
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp {...props} data-glass-host="" data-action=""
      onPointerEnter={event => { setActive(true); props.onPointerEnter?.(event) }}
      onPointerLeave={event => { setActive(false); props.onPointerLeave?.(event) }}
      onFocus={event => { setActive(true); props.onFocus?.(event) }}
      onBlur={event => { setActive(false); props.onBlur?.(event) }}>
      {active && <GlassLayer material="tinted" pull={false} />}
      <Slot.Slottable>{children}</Slot.Slottable>
    </Comp>
  )
}

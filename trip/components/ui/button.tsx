import * as React from "react"
import { Slot, Slottable } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { Loader2 } from "lucide-react"

import { cn } from "@/lib/utils"

// The filled and outline looks are the `.btn` recipe in app/globals.css, so there is one copy
// of the fill, edge, hover, press, disabled and focus rules. A disabled control never dims:
// `opacity-50` would drop its label through the contrast floor (see FADE_FLOOR, lib/motion.ts).
// Focus is the app-wide outline; adding `outline-none` here would remove it.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[24px] font-sans text-t-body font-bold tracking-[0.01em] transition-all [transition-duration:var(--duration-press)] disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:w-4 [&_svg]:h-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "btn",
        destructive: "btn btn--danger",
        outline: "btn btn--2",
        secondary:
          "bg-[rgb(var(--surface-raised))] text-[color:var(--text-hi)] border-2 border-border hover:bg-[rgb(var(--surface-overlay))] active:translate-y-[2px] disabled:text-[color:var(--text-lo)] disabled:cursor-not-allowed",
        ghost:
          "text-[color:var(--text-mid)] hover:bg-tint/5 hover:text-[color:var(--text-hi)] disabled:text-[color:var(--text-lo)] disabled:cursor-not-allowed",
        link:
          "text-[color:hsl(var(--accent))] text-t-body underline underline-offset-4 disabled:text-[color:var(--text-lo)]",
      },
      // Nothing goes under --tap. The two full sizes match .btn's own 48px.
      size: {
        default: "min-h-[max(var(--tap),48px)] px-4 py-2",
        xs: "min-h-tap px-2 text-t-micro",
        sm: "min-h-tap px-3",
        lg: "min-h-[max(var(--tap),48px)] py-3 px-6 text-t-body",
        icon: "h-tap w-tap",
        "icon-sm": "min-h-tap min-w-tap",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
  loading?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, disabled, children, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {/* `motion-safe:` — a 1s infinite spin is under D-293 rule 2's floor, so it carries
            its own reduced-motion fork rather than leaning on the globals.css collapse.
            `aria-busy` above is what actually reports the state (rule 9). */}
        {loading && <Loader2 className="h-4 w-4 motion-safe:animate-spin" />}
        <Slottable>{loading && asChild ? null : children}</Slottable>
      </Comp>
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
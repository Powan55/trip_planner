"use client"

import * as React from "react"
import { ThemeProvider as NextThemesProvider, useTheme, type ThemeProviderProps } from "next-themes"
import { MotionConfig, LazyMotion, domAnimation } from "framer-motion"

/** The browser bar follows the page colour. Hardcoded copies of --background in each theme. */
function BrowserBarColour() {
  const { resolvedTheme } = useTheme()
  React.useEffect(() => {
    const paint = () =>
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", resolvedTheme === "light" ? "#EEF2F3" : "#0E1B20")
    paint()
    // Every route change adds the tag again, with the colour from app/layout.tsx.
    const added = new MutationObserver(paint)
    added.observe(document.head, { childList: true })
    return () => added.disconnect()
  }, [resolvedTheme])
  return null
}

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  return (
    <NextThemesProvider {...props}>
      <BrowserBarColour />
      {/* reducedMotion="user" makes every framer-motion animation respect the
          OS "reduce motion" setting app-wide. The CSS @media block in
          globals.css covers non-framer CSS animations/transitions.

          LazyMotion + the lightweight `m` component shrink the shared
          bundle by lazy-loading the animation feature set. `domAnimation` covers
          everything this app uses (animations, variants, exit, whileInView,
          hover/tap/focus gestures) — no framer layout/layoutId/drag in use.
          `strict` throws in dev if any `motion.*` slips through, guaranteeing the
          migration is complete. Order MUST stay MotionConfig → LazyMotion →
          children so reduced-motion still gates the whole tree. */}
      <MotionConfig reducedMotion="user">
        <LazyMotion features={domAnimation} strict>
          {children}
        </LazyMotion>
      </MotionConfig>
    </NextThemesProvider>
  )
}

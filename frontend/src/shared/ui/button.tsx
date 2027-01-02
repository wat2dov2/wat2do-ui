"use client"

import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { Check } from "lucide-react"
import { cn } from "@/shared/lib/utils"
import { createAdaptivePressHandlers } from "@/shared/hooks/useMouseDownPress"
import { SteadyLabel } from "@/shared/ui/steady-label"
import { TapTooltip } from "@/shared/ui/tooltip"

const OUTLINE_CONTROL_STYLES =
  "border border-border/60 bg-background text-foreground hover:bg-surface-hover active:bg-surface-active dark:border-secondary dark:bg-secondary dark:hover:bg-secondary-hover dark:active:bg-secondary-active"

/** The words of menus, filters and outlined buttons: soft, so events and titles stand out. The page a menu is on and a chosen button stay strong. */
const CONTROL_TEXT_STYLES =
  "text-control-foreground aria-[current=page]:text-foreground"

/**
 * `data-selected` marks a toggleable button that is currently "on". Selected
 * styling is defined once per variant here so no call site hand-rolls it.
 */
const buttonVariants = cva(
  "relative inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-transparent text-sm font-medium transition-all duration-150 active:not-disabled:scale-[0.97] cursor-pointer disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-2 aria-invalid:ring-destructive/50 aria-invalid:bg-destructive/10 dark:aria-invalid:bg-destructive/20",
  {
    variants: {
      variant: {
        link: "bg-transparent text-primary underline-offset-4 hover:text-primary-hover hover:underline",
        avatar:
          "rounded-full bg-secondary text-secondary-foreground hover:ring-2 hover:ring-ring/50 [&>*]:rounded-full [&_img]:size-full [&_img]:object-cover",
        primary:
          "bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-active",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary-hover active:bg-secondary-active",
        outline:
          `${OUTLINE_CONTROL_STYLES} ${CONTROL_TEXT_STYLES} data-[selected=true]:border-selected-border data-[selected=true]:bg-selected data-[selected=true]:text-selected-foreground data-[selected=true]:hover:bg-selected-hover dark:data-[selected=true]:text-foreground`,
        ghost:
          `bg-transparent ${CONTROL_TEXT_STYLES} hover:bg-surface-hover active:bg-surface-active data-[selected=true]:bg-selected data-[selected=true]:text-selected-foreground data-[selected=true]:hover:bg-selected-hover`,
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive-hover active:bg-destructive-active focus-visible:ring-destructive/20",
        warning:
          "bg-warning text-warning-foreground hover:bg-warning-hover active:bg-warning-active focus-visible:ring-warning/20",
      },
      size: {
        inline: "h-auto rounded-none border-0 p-0 font-normal whitespace-normal",
        navigation: "h-9 w-full justify-start px-3 py-2",
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-11 px-5 has-[>svg]:px-4",
        // A whole question to tap, which wraps where the line ends instead of running past it, with a 44px press on touch screens.
        question: "hit-area min-h-8 shrink rounded-2xl px-3 py-1.5 text-start leading-5 whitespace-normal",
        // What a surface is there for, such as the share window's: bold, and taller where a thumb presses it.
        cta: "h-11.5 rounded-[14px] px-5 text-[15px] font-bold [&_svg:not([class*='size-'])]:size-5",
        "cta-lg": "h-13 rounded-[14px] px-3 text-base font-bold [&_svg:not([class*='size-'])]:size-5",
        // Icon-only buttons are smaller than a fingertip, so they take a 44px press on touch screens.
        icon: "size-9 hit-area",
        "icon-sm": "size-8 hit-area",
        "icon-lg": "size-10",
        "icon-round": "size-10 rounded-full hit-area",
        // The round button that floats over a page's corner.
        "icon-floating": "size-12 rounded-full shadow-lg [&_svg:not([class*='size-'])]:size-6",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  }
)

/** Icon-only sizes have no room for the trailing check glyph. */
const ICON_ONLY_SIZES = new Set(["icon", "icon-sm", "icon-lg", "icon-round", "icon-floating"])

const Button = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> &
    VariantProps<typeof buttonVariants> & {
      asChild?: boolean
      /** Filters retain native click activation. */
      activation?: "press" | "click"
      /**
       * Marks a toggleable button as "on": applies the selected styling for the
       * variant, exposes `aria-pressed`, and appends a check glyph on sizes that
       * have room for one.
       */
      selected?: boolean
      /** Selection may be conveyed by the label or icon instead of a check. */
      selectionIndicator?: "check" | "none"
      /** Why a disabled button is off: hovering, focusing or tapping it says so. */
      disabledReason?: string
      "data-slot"?: string
    }
>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      activation = "press",
      selected,
      selectionIndicator = "check",
      children,
      onClick,
      onMouseDown,
      onPointerDown,
      disabled,
      disabledReason,
      type = "button",
      "data-slot": dataSlot = "button",
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot : "button"
    // Radix pointer triggers already activate on press. Other controls share
    // one press policy, including slotted links and form submission.
    const pressHandlers = activation === "click" || onPointerDown
      ? { onClick, onMouseDown }
      : createAdaptivePressHandlers({
          disabled,
          nativeActivation: asChild || type !== "button",
          onMouseDown: onMouseDown
            ? event => onMouseDown(event as React.MouseEvent<HTMLButtonElement>)
            : undefined,
          onClick: onClick
            ? event => onClick(event as React.MouseEvent<HTMLButtonElement>)
            : undefined,
        })
    const showSelectedCheck =
      Boolean(selected) && selectionIndicator === "check" && !asChild && !ICON_ONLY_SIZES.has(size ?? "default")
    // One that turns on and off keeps its width, so its neighbours stay where they are.
    const turnsOn = selected !== undefined || props["aria-pressed"] !== undefined
    const label = turnsOn && typeof children === "string" ? <SteadyLabel>{children}</SteadyLabel> : children
    // A ghost button has no fill, so it has nothing to raise off the page and
    // the control shadow reads as a shadow cast by nothing; a secondary one is a
    // quiet fill, flat on its surface. Every other variant paints a surface and
    // keeps it.
    const elevation = variant === "ghost" || variant === "link" || variant === "secondary" ? undefined : "control"

    const button = (
      <Comp
        ref={ref}
        data-slot={dataSlot}
        data-elevation={elevation}
        data-selected={selected === undefined ? undefined : selected}
        aria-pressed={selected}
        type={asChild ? undefined : type}
        disabled={disabled}
        className={cn(buttonVariants({ variant, size, className }))}
        {...pressHandlers}
        onPointerDown={onPointerDown}
        {...props}
      >
        {showSelectedCheck ? (
          <>
            {label}
            <Check aria-hidden="true" />
          </>
        ) : (
          label
        )}
      </Comp>
    )

    if (!disabled || !disabledReason) return button

    return (
      <DisabledButtonReason
        reason={disabledReason}
        label={props["aria-label"] ?? (typeof children === "string" ? children : undefined)}
      >
        {button}
      </DisabledButtonReason>
    )
  },
)

Button.displayName = "Button"

/**
 * A disabled button with the reason it is off. A disabled button takes no
 * pointer events or focus, so a focusable box around it holds the reason:
 * hovering, focusing or tapping the box shows it, and screen readers hear it
 * as the box's description.
 */
function DisabledButtonReason({
  reason,
  label,
  children,
}: {
  reason: string
  /** The button's name, so the box is announced as the button it stands for. */
  label: string | undefined
  children: React.ReactElement
}) {
  const descriptionId = React.useId()
  return (
    <TapTooltip content={reason}>
      <span
        data-slot="disabled-button-trigger"
        className="inline-flex has-[>button.w-full]:w-full"
        role="group"
        tabIndex={0}
        aria-label={label}
        aria-disabled="true"
        aria-describedby={descriptionId}
      >
        {children}
        <span id={descriptionId} hidden>
          {reason}
        </span>
      </span>
    </TapTooltip>
  )
}

export { Button, buttonVariants, OUTLINE_CONTROL_STYLES }

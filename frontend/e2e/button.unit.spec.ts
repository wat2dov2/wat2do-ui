import { expect, test } from "@playwright/test";
import type { ComponentProps, MouseEvent } from "react";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ReactElement } from "react";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createAdaptivePressHandlers, isNestedInteractiveTarget } from "../src/shared/hooks/useMouseDownPress";

// Inspect the real primitives using their JSX event props without a browser.
const require = createRequire(import.meta.url);
/** `react` stands in for React's hooks; `globals` adds browser globals the primitive reads. */
function loadUI(name: string, { react, globals }: { react?: object; globals?: object } = {}) {
  const source = readFileSync(new URL(`../src/shared/ui/${name}.tsx`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const componentModule = { exports: {} as Record<string, unknown> };
  runInNewContext(outputText, {
    ...globals,
    require: (id: string) => {
      if (id === "react" && react) return react;
      if (id === "@/shared/hooks/useMouseDownPress") return { createAdaptivePressHandlers, isNestedInteractiveTarget };
      if (["@/shared/layout/stack", "@/shared/ui/Pagination", "@/shared/ui/skeleton"].includes(id)) return {};
      if (id === "lucide-react") return { Check: () => null, CheckIcon: () => null };
      if (id === "@/shared/ui/button") return { OUTLINE_CONTROL_STYLES: "" };
      if (id === "@/shared/ui/tooltip") return { TapTooltip: "TapTooltip", Tooltip: "Tooltip", TooltipContent: "TooltipContent", TooltipTrigger: "TooltipTrigger" };
      if (id === "@/shared/ui/drawer" || id === "@/shared/hooks/useExclusiveDisclosure") return {};
      if (id === "@/shared/lib/utils") return { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") };
      return require(id);
    },
    exports: componentModule.exports,
  });
  return componentModule.exports;
}
const { Button } = loadUI("button") as unknown as typeof import("../src/shared/ui/button");

function handlers(props: ComponentProps<typeof Button>) {
  // forwardRef's render has no hooks; exercise the actual rendered event props.
  const render = (Button as unknown as {
    render: (props: ComponentProps<typeof Button>, ref: null) => { props: ComponentProps<"button"> };
  }).render;
  return render(props, null).props;
}

function event(button = 0, detail = 1) {
  return {
    button, detail, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  } as unknown as MouseEvent<HTMLButtonElement>;
}

test("ordinary button actions fire once on left mouse down and support keyboard clicks", () => {
  let calls = 0;
  const button = handlers({ onClick: () => calls++ });
  button.onMouseDown?.(event());
  expect(calls).toBe(1);
  button.onClick?.(event());
  expect(calls).toBe(1);
  button.onClick?.(event(0, 0));
  expect(calls).toBe(2);
  button.onMouseDown?.(event(2));
  expect(calls).toBe(2);
});

test("filter buttons wait for click and disabled buttons never activate", () => {
  let calls = 0;
  const filter = handlers({ activation: "click", onClick: () => calls++ });
  expect(filter.onMouseDown).toBeUndefined();
  filter.onClick?.(event());
  expect(calls).toBe(1);
  const disabled = handlers({ disabled: true, onClick: () => calls++ });
  disabled.onMouseDown?.(event());
  disabled.onClick?.(event(0, 0));
  expect(calls).toBe(1);
});

test("disabled buttons explain why on a box that hover, focus and a tap reach, without enabling the action", () => {
  const { Button: ButtonWithReason } = loadUI("button", {
    react: { ...require("react"), useId: () => "reason-id" },
  }) as unknown as typeof import("../src/shared/ui/button");
  let calls = 0;
  const render = (ButtonWithReason as unknown as { render: (props: ComponentProps<typeof Button>, ref: null) => ReactElement }).render;
  const reason = "Your club is hosting this event.";
  const tree = render({ disabled: true, disabledReason: reason, className: "w-full", children: "Going", onClick: () => calls++ }, null);
  // The box around the button holds the reason; the button gets no pointer events or focus.
  const box = (tree.type as (props: unknown) => ReactElement)(tree.props);
  // A tap tooltip: hover and focus show it, and so does a tap on a phone.
  expect(box.type).toBe("TapTooltip");
  expect(box.props.content).toBe(reason);
  const target = box.props.children;
  expect(target.props.role).toBe("group");
  expect(target.props.tabIndex).toBe(0);
  expect(target.props["aria-disabled"]).toBe("true");
  expect(target.props["aria-label"]).toBe("Going");
  // Screen readers hear the reason as the box's description.
  expect(target.props["aria-describedby"]).toBe("reason-id");
  const [button, description] = target.props.children;
  expect(description.props).toMatchObject({ id: "reason-id", hidden: true, children: reason });
  expect(button.props.disabled).toBe(true);
  expect(button.props).not.toHaveProperty("disabledReason");
  button.props.onMouseDown?.(event());
  button.props.onClick?.(event(0, 0));
  expect(calls).toBe(0);
  expect(render({ disabled: false, disabledReason: "Unavailable", children: "Going" }, null).type).toBe("button");
});

test("native click activation survives the map preventing marker mouse down", () => {
  let calls = 0;
  const button = handlers({ activation: "click", onClick: () => calls++ });
  const mouseDown = event();
  mouseDown.preventDefault(); // The map's Marker prevents this before React sees it.
  button.onMouseDown?.(mouseDown);
  expect(calls).toBe(0);
  button.onClick?.(event());
  expect(calls).toBe(1);
  button.onClick?.(event(0, 0));
  expect(calls).toBe(2);
});

test("links and submit buttons activate their native click once at mouse down", () => {
  for (const props of [{ asChild: true }, { type: "submit" as const }]) {
    let calls = 0;
    const button = handlers({ ...props, onClick: () => calls++ });
    const target = { closest: () => null, getAttribute: () => null, click: () => button.onClick?.(Object.assign(event(0, 0), { currentTarget: target })) };
    button.onMouseDown?.(Object.assign(event(), { currentTarget: target }));
    expect(calls).toBe(1);
    button.onClick?.(Object.assign(event(), { currentTarget: target }));
    expect(calls).toBe(1);
  }
});

test("propagation handlers compose with the action instead of disabling press activation", () => {
  const calls: string[] = [];
  const button = handlers({ onMouseDown: () => calls.push("guard"), onClick: () => calls.push("action") });
  button.onMouseDown?.(event());
  button.onClick?.(event());
  expect(calls).toEqual(["guard", "action"]);
});

test("nested filter controls wait for click through their shared container", () => {
  let calls = 0;
  const button = handlers({ onClick: () => calls++ });
  const target = { closest: () => ({}) };
  button.onMouseDown?.(Object.assign(event(), { currentTarget: target }));
  expect(calls).toBe(0);
  button.onClick?.(Object.assign(event(), { currentTarget: target }));
  expect(calls).toBe(1);
});

test("modifier clicks keep native navigation and do not navigate at mouse down", () => {
  let calls = 0;
  const button = handlers({ asChild: true, onClick: () => calls++ });
  const target = { closest: () => null, getAttribute: () => null, click: () => { throw new Error("must wait for modified click"); } };
  button.onMouseDown?.(Object.assign(event(), { currentTarget: target, ctrlKey: true }));
  expect(calls).toBe(0);
  const click = Object.assign(event(), { currentTarget: target, ctrlKey: true });
  button.onClick?.(click);
  expect(calls).toBe(1);
  expect(click.defaultPrevented).toBe(false);
});

test("touch activation waits for click so scrolling does not activate actions", () => {
  let calls = 0;
  const touch = createAdaptivePressHandlers({ preferClick: true, onClick: () => calls++ });
  expect(touch).not.toHaveProperty("onMouseDown");
  touch.onClick?.(event());
  expect(calls).toBe(1);
});


test("mobile widths wait for click regardless of pointer type", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    matchMedia: (query: string) => ({ matches: query.includes("max-width") }),
  } });
  try {
    let calls = 0;
    const button = handlers({ onClick: () => calls++ });
    expect(button.onMouseDown).toBeUndefined();
    expect(calls).toBe(0);
    button.onClick?.(event());
    expect(calls).toBe(1);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});


test("Radix toggles receive one native activation on press and still support the keyboard", () => {
  for (const [name, symbol] of [["switch", "Switch"], ["checkbox", "Checkbox"]]) {
    type Render = (props: object, ref?: null) => { props: ComponentProps<"button"> };
    const component = loadUI(name)[symbol] as Render | { render: Render };
    const control = (typeof component === "function" ? component : component.render)({}, null).props;
    let toggles = 0;
    const target = {
      closest: () => null, getAttribute: () => null,
      click: () => {
        const click = Object.assign(event(0, 0), { currentTarget: target });
        control.onClick?.(click);
        if (!click.defaultPrevented) toggles++;
      },
    };
    control.onMouseDown?.(Object.assign(event(), { currentTarget: target }));
    expect(toggles).toBe(1);
    const release = Object.assign(event(), { currentTarget: target });
    control.onClick?.(release);
    expect(release.defaultPrevented).toBe(true);
    target.click();
    expect(toggles).toBe(2);
  }
});

test("popover filters retain native click while ordinary disclosures toggle on press only once", () => {
  let opens = 0;
  const disclosure = { open: false, setOpen: () => { opens++; } };
  const { PopoverTrigger } = loadUI("popover", { react: { ...require("react"), useContext: () => disclosure } }) as unknown as typeof import("../src/shared/ui/popover");
  type Render = (props: ComponentProps<typeof PopoverTrigger>) => { props: ComponentProps<"button"> };
  const render = PopoverTrigger as unknown as Render;
  const ordinary = render({}).props;
  ordinary.onMouseDown?.(event());
  expect(opens).toBe(1);
  ordinary.onClick?.(event());
  expect(opens).toBe(1);
  const filter = render({ activation: "click", asChild: true, children: require("react").createElement(Button, { activation: "click" }) }).props;
  expect(filter.onMouseDown).toBeUndefined();
  expect(filter.onClick).toBeUndefined();
  expect((filter as Record<string, unknown>)["data-activation"]).toBe("click");
});

test("selection can retain pressed styling without adding a check glyph", () => {
  const button = handlers({ selected: true, selectionIndicator: "none", children: "Free" });
  expect(button["aria-pressed"]).toBe(true);
  expect((button.children as ReactElement<{ children: string }>).props.children).toBe("Free");
  expect(button).not.toHaveProperty("selectionIndicator");
});

test("a button that turns on and off holds the room of its bold words, any other keeps them as they are", () => {
  for (const on of [true, false]) {
    const { type, props } = handlers({ "aria-pressed": on, children: "Free food" }).children as ReactElement<{ children: string }>;
    expect((type as { name: string }).name).toBe("SteadyLabel");
    expect(props.children).toBe("Free food");
  }
  expect(handlers({ children: "Sign in" }).children).toBe("Sign in");
});

test("interactive table rows activate once and keyboard clicks open details", () => {
  const { TableRow } = loadUI("table") as typeof import("../src/shared/ui/table");
  const row = TableRow({ interactive: true, onClick: () => calls++ });
  let calls = 0;
  row.props.onMouseDown?.(event());
  row.props.onClick?.(event());
  expect(calls).toBe(1);
  row.props.onClick?.(event(0, 0));
  expect(calls).toBe(2);
  expect(row.props.tabIndex).toBe(0);
});

test("interactive table rows ignore nested action controls", () => {
  class FakeElement { closest() { return this; } }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Element");
  Object.defineProperty(globalThis, "Element", { value: FakeElement, configurable: true });
  try {
    const { TableRow } = loadUI("table") as typeof import("../src/shared/ui/table");
    let calls = 0;
    const row = TableRow({ interactive: true, onClick: () => calls++ });
    row.props.onMouseDown?.(Object.assign(event(), { target: new FakeElement(), currentTarget: {} }));
    expect(calls).toBe(0);
    const nestedClick = Object.assign(event(), { target: new FakeElement(), currentTarget: {} });
    row.props.onClick?.(nestedClick);
    expect(calls).toBe(0);
    expect(nestedClick.defaultPrevented).toBe(false);
  } finally {
    if (previous) Object.defineProperty(globalThis, "Element", previous);
    else Reflect.deleteProperty(globalThis, "Element");
  }
});

test("a tapped tooltip shows for a moment and keeps the press from the card around it", () => {
  class FakeNode { contains(node: unknown) { return node === this; } }
  const timers = new Map<number, { run: () => void; ms: number }>();
  let lastTimer = 0;
  const microtasks: Array<() => void> = [];
  let open = false;
  const { TapTooltip } = loadUI("tooltip", {
    react: {
      ...require("react"),
      useState: () => [open, (next: boolean) => { open = next; }],
      useRef: (current: unknown) => ({ current }),
      useEffect: () => {},
    },
    globals: {
      Node: FakeNode,
      queueMicrotask: (run: () => void) => microtasks.push(run),
      window: {
        setTimeout: (run: () => void, ms: number) => { timers.set(++lastTimer, { run, ms }); return lastTimer; },
        clearTimeout: (id: number) => timers.delete(id),
      },
    },
  }) as typeof import("../src/shared/ui/tooltip");
  type Handler = (event?: unknown) => void;
  const tree = TapTooltip({ content: "Registration required", children: require("react").createElement("button") }) as unknown as {
    props: { onOpenChange: (open: boolean) => void; children: [{ ref: { current: unknown }; props: Record<string, Handler> }, { props: Record<string, Handler> & { children: string } }] };
  };
  const [trigger, content] = tree.props.children;
  const press = () => ({
    key: "", target: null as unknown, defaultPrevented: false, propagationStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
  });
  expect(content.props.children).toBe("Registration required");

  // A tap shows it and never follows a link around it; the click still reaches an open menu, which closes.
  const click = press();
  trigger.props.onClick?.(click);
  expect(open).toBe(true);
  expect(click.defaultPrevented).toBe(true);
  expect(click.propagationStopped).toBe(false);
  // Then it hides on its own.
  expect([...timers.values()].map(timer => timer.ms)).toEqual([2000]);
  [...timers.values()][0]!.run();
  expect(open).toBe(false);

  // Pressing it while it shows keeps it up rather than flickering; any later close still closes it.
  open = true;
  trigger.props.onPointerDown?.();
  tree.props.onOpenChange(false);
  expect(open).toBe(true);
  microtasks.splice(0).forEach(run => run());
  tree.props.onOpenChange(false);
  expect(open).toBe(false);

  // The card around it never sees the mouse press, or Enter and Space.
  const mouseDown = press();
  trigger.props.onMouseDown?.(mouseDown);
  expect(mouseDown.propagationStopped).toBe(true);
  for (const key of ["Enter", " ", "Escape"]) {
    const keyDown = Object.assign(press(), { key });
    trigger.props.onKeyDown?.(keyDown);
    expect(keyDown.propagationStopped).toBe(key !== "Escape");
  }

  // A press on the trigger is not a press outside the tooltip; a press anywhere else is.
  const element = new FakeNode();
  trigger.ref.current = element;
  const onTrigger = Object.assign(press(), { target: element });
  content.props.onPointerDownOutside?.(onTrigger);
  expect(onTrigger.defaultPrevented).toBe(true);
  const elsewhere = Object.assign(press(), { target: new FakeNode() });
  content.props.onPointerDownOutside?.(elsewhere);
  expect(elsewhere.defaultPrevented).toBe(false);
});

test("date and time inputs drop iOS's native control theme so they fit their column", () => {
  // iOS Safari's theme gives an appearance:auto date or time input a min-width for its
  // longest value, which overflowed the filters sheet's two-column start row.
  const react = { ...require("react"), useRef: (current: unknown) => ({ current }) };
  const { Input } = loadUI("input", { react }) as unknown as typeof import("../src/shared/ui/input");
  const classOf = (type: string) => (Input({ type }) as ReactElement<{ className: string }>).props.className.split(" ");
  for (const type of ["date", "time", "datetime-local"]) expect(classOf(type)).toContain("appearance-none");
  expect(classOf("text")).not.toContain("appearance-none");
});

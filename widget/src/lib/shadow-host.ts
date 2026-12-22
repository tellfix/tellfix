/** The widget's foothold in the host page: one element for `<body>` with a
 *  shadow root, and inside it the container the React tree renders into. */
export interface ShadowHost {
  /** The element for the host document. Hidden while screenshotting. */
  element: HTMLElement;
  /** Where to render. Carries `.bb-root`, plus the `.dark` class the
   *  stylesheet keys colours off when the theme is dark (lib/theme.ts). It is
   *  the shadow part `root`, so the host page can set the design tokens on it:
   *  `[data-tellfix-host]::part(root) { --bg-brand: #6d28d9 }`. */
  container: HTMLElement;
}

/** The `id` of the widget's element on the host page. Exported so a host can
 *  exempt it (see `isTellfixEvent`) without hard-coding the string. Only
 *  the widget's own host has it; a page can hold one widget but any number
 *  of `<TellfixShadow>`s, and ids must be unique. */
export const TELLFIX_HOST_ID = "tellfix-widget";

/** The `id` of the browser extension's widget host, kept distinct from
 *  `TELLFIX_HOST_ID` so the extension and a site's embedded widget coexist on
 *  the same page without colliding. */
export const TELLFIX_EXTENSION_HOST_ID = "tellfix-extension-widget";

/** On the widget's host while its panel is open. */
export const OPEN_ATTRIBUTE = "data-tellfix-open";

/** On the widget's host while closing it would lose something: a recording, a
 *  report being sent, marks or a comment not finished yet. The browser
 *  extension reads it before it closes one widget to open the other. */
export const BUSY_ATTRIBUTE = "data-tellfix-busy";

/** On every Tellfix shadow host, the widget's and each standalone one: what
 *  `isTellfixEvent` and page theming (`[data-tellfix-host]::part(root)`)
 *  match. */
const HOST_ATTRIBUTE = "data-tellfix-host";

/**
 * Whether an event came from inside the widget, or any other Tellfix shadow
 * root (`<TellfixShadow>`). Its UI lives in a shadow root,
 * so outside it `event.target` is our host element, never the textarea or
 * button underneath: to a focus trap on `document` the widget looks like page
 * background. A trap that cancels keys aimed outside its modal can call this
 * first and let the widget's events through.
 */
export function isTellfixEvent(event: Event): boolean {
  const path = event.composedPath();
  const nodes = path.length > 0 ? path : [event.target];
  return nodes.some((n) => n instanceof Element && n.hasAttribute(HOST_ATTRIBUTE));
}

/** Pointer events a host commonly treats as "clicked outside". */
const ISOLATED_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "touchstart",
  "touchend",
] as const;

/**
 * The host element is a `<div>` in the page's own DOM, so the page's CSS
 * reaches it: a site's `div { display: flex; transform: ...; overflow:
 * hidden }` or `body > * { opacity: 0 }` lands on it, and whatever it
 * inherits (`color`, `font-size`, `line-height`, `visibility`,
 * `pointer-events`, ...) flows on into the shadow tree. A `transform`,
 * `filter` or `contain` there makes the host the containing block of the
 * widget's fixed panels, which then sit in a zero-height box: an empty card.
 *
 * `:host` rules marked `!important` beat the page's, its `!important` ones
 * and inline styles included (for important declarations the inner context
 * wins). `all: initial` resets every property but the custom ones (so the
 * design tokens a page sets on `::part(root)` still apply) and `direction`,
 * which `.bb-root` sets in index.css. The three declarations after it put
 * back the box the widget needs.
 *
 * So a page can no longer hide the widget with its own CSS; the `hidden`
 * attribute on the host element is the way to, and the second rule keeps it.
 */
export const HOST_CSS =
  ":host{all:initial!important;display:block!important;position:relative!important;" +
  "z-index:2147483647!important}:host([hidden]){display:none!important}";

function stopAtHost(event: Event): void {
  event.stopPropagation();
}

/** Build the shadow host (host CSS cannot reach in, ours cannot leak
 *  out). The stylesheet arrives with the UI chunk (`widget-ui.tsx`), which renders it
 *  into `container`. Detached: the caller appends `element` to `<body>` when
 *  it is ready to show it. `id` is for the widget's own host
 *  (`TELLFIX_HOST_ID`); others go without one. */
export function createShadowHost({ id }: { id?: string } = {}): ShadowHost {
  const element = document.createElement("div");
  if (id) element.id = id;
  element.setAttribute(HOST_ATTRIBUTE, "");
  // keep the widget's own UI out of rrweb session recordings (core's blockClass)
  element.classList.add("rr-block");

  // The host page must not hear the widget's clicks. Pages close their open
  // menus on any click elsewhere, and to them a click on the widget is
  // elsewhere, so picking Screenshot lost the very menu being reported.
  // Listeners inside the shadow root (React's) have already run by the time
  // the event reaches this element; it stops here, before the host's document.
  // Capture-phase listeners still see it. Keys are left alone: the widget's
  // own shortcuts listen on window.
  for (const type of ISOLATED_EVENTS) element.addEventListener(type, stopAtHost);

  const shadow = element.attachShadow({ mode: "open" });

  // Before anything renders: the host element sits in the page's own DOM,
  // so it needs its pin from the start, not when the UI chunk loads.
  const pin = document.createElement("style");
  pin.textContent = HOST_CSS;
  shadow.appendChild(pin);

  const container = document.createElement("div");
  container.className = "bb-root dark";
  // Page styles on `::part(root)` beat the tokens the stylesheet declares on
  // `.dark`, in either theme: across shadow boundaries the outer rule wins.
  container.setAttribute("part", "root");
  shadow.appendChild(container);

  return { element, container };
}

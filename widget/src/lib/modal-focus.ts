import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { TriggerMode } from "@tellfix/shared";
import type { StepName } from "./flow.ts";

const TABBABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "audio[controls]",
  "video[controls]",
  '[contenteditable]:not([contenteditable="false"])',
  "[tabindex]",
].join(",");

/** Walk nested open shadow roots to find the deepest active HTMLElement. */
export function deepActiveElement(root: Document | ShadowRoot = document): HTMLElement | null {
  let active: Element | null = root.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active instanceof HTMLElement ? active : null;
}

/** Whether `el` is hidden via `[hidden]`, `[inert]`, or CSS visibility/display. */
function isHidden(el: HTMLElement): boolean {
  if (el.closest("[hidden], [inert]")) return true;
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.style.display === "none" || cur.style.visibility === "hidden") return true;
    cur = cur.parentElement;
  }
  if (typeof getComputedStyle === "function") {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return true;
  }
  return false;
}

function isDisabled(el: HTMLElement): boolean {
  if (el.hasAttribute("disabled")) return true;
  const fieldset = el.closest("fieldset[disabled]");
  if (!fieldset) return false;
  // Controls inside the fieldset's first <legend> remain enabled.
  const firstLegend = fieldset.querySelector(":scope > legend");
  return !(firstLegend && firstLegend.contains(el));
}

/** Whether `el` is currently visible, enabled, and reachable via Tab. */
export function isVisibleTabbable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (!el.matches(TABBABLE_SELECTOR)) return false;
  if (el.tabIndex < 0) return false;
  if (isDisabled(el) || isHidden(el)) return false;
  return true;
}

/** Comment pins (CommentPins.tsx) sit on the page, not in a panel: opening,
 *  trapping and closing the widget never send focus to them. */
const OUTSIDE_PANELS = "[data-tellfix-pins]";

/** Whether `root` itself sits inside `OUTSIDE_PANELS` (e.g. a PinCard inside CommentPins). */
function isInsideOutsidePanels(root: ParentNode): boolean {
  return root instanceof Element && root.closest(OUTSIDE_PANELS) !== null;
}

/** All visible, enabled tabbable elements inside `root`, in Tab order. */
export function getTabbableElements(root: ParentNode): HTMLElement[] {
  const skipPins = !isInsideOutsidePanels(root);
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !isDisabled(el) &&
      !isHidden(el) &&
      (!skipPins || !el.closest(OUTSIDE_PANELS)),
  );
  const positive: Array<{ el: HTMLElement; order: number; index: number }> = [];
  const natural: HTMLElement[] = [];
  candidates.forEach((el, index) => {
    if (el.tabIndex > 0) positive.push({ el, order: el.tabIndex, index });
    else natural.push(el);
  });
  positive.sort((a, b) => a.order - b.order || a.index - b.index);
  return [...positive.map((item) => item.el), ...natural];
}

/** Pick the element to focus when a modal panel opens or unhides. */
export function findInitialFocusTarget(root: ParentNode): HTMLElement | null {
  const skipPins = !isInsideOutsidePanels(root);
  const auto = Array.from(
    root.querySelectorAll<HTMLElement>("[data-autofocus], [autofocus]"),
  ).find((el) => !isDisabled(el) && !isHidden(el) && (!skipPins || !el.closest(OUTSIDE_PANELS)));
  if (auto) return auto;

  const tabbables = getTabbableElements(root);
  if (tabbables.length > 0) return tabbables[0] ?? null;

  const fallback = Array.from(root.querySelectorAll<HTMLElement>('[tabindex="-1"]')).find(
    (el) => !isHidden(el) && (!skipPins || !el.closest(OUTSIDE_PANELS)),
  );
  return fallback ?? null;
}

function isInsideHost(el: HTMLElement, hostEl: HTMLElement): boolean {
  if (el === hostEl || hostEl.contains(el)) return true;
  const shadow = hostEl.shadowRoot;
  return !!shadow && shadow.contains(el);
}

function focusElement(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false;
  el.focus();
  return true;
}

interface UseModalDialogOptions {
  hostEl: HTMLElement;
  open: boolean;
  modal: boolean;
  stepName: StepName;
  formHidden: boolean;
  confirming?: boolean;
  trigger: TriggerMode;
}

/**
 * Centralized focus controller for the widget's shadow-DOM modal panels:
 * - Captures the previously focused element (walking nested shadow roots) before panels commit.
 * - Places focus into the active panel on every modal step change and when a hidden form unhides.
 * - Traps Tab / Shift+Tab inside the open shadow root and guards document `focusin`.
 * - Restores focus on return to `idle` (remounted Launcher in floating mode, host trigger in manual mode).
 */
export function useModalDialog({
  hostEl,
  open,
  modal,
  stepName,
  formHidden,
  confirming = false,
  trigger,
}: UseModalDialogOptions) {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const preCommitActiveRef = useRef<Element | null>(null);
  const wasOpenRef = useRef(false);
  const prevStateRef = useRef<{
    modal: boolean;
    stepName: StepName;
    formHidden: boolean;
    confirming: boolean;
  }>({ modal: false, stepName: "idle", formHidden: true, confirming: false });

  /** Called from DialogMark's layout effect, before panel children commit autoFocus. */
  const onBeforeCommit = useCallback(() => {
    const shadow = hostEl.shadowRoot;
    preCommitActiveRef.current = shadow?.activeElement ?? null;

    if ((open || modal) && !previousFocusRef.current) {
      const active = deepActiveElement();
      if (
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        !isInsideHost(active, hostEl)
      ) {
        previousFocusRef.current = active;
      }
    }
  }, [hostEl, open, modal]);

  const focusPanel = useCallback(() => {
    const shadow = hostEl.shadowRoot;
    if (!shadow) return;
    const target = findInitialFocusTarget(shadow);
    if (target) {
      focusElement(target);
      return;
    }
    const container = shadow.firstElementChild;
    if (container instanceof HTMLElement) {
      if (!container.hasAttribute("tabindex")) container.setAttribute("tabindex", "-1");
      focusElement(container);
    }
  }, [hostEl]);

  // Trap Tab / Shift+Tab and pull stray document focusin back inside the shadow root.
  // Registered in useLayoutEffect ahead of focus restoration so cleanup detaches
  // the focusin guard before focus returns to a host element on close.
  useLayoutEffect(() => {
    if (!modal) return;
    const shadow = hostEl.shadowRoot;
    if (!shadow) return;

    const handled = new WeakSet<Event>();
    let live = true;
    let pullingFocus = false;

    const onKeyDown = (e: KeyboardEvent) => {
      if (!live) return;
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      if (handled.has(e)) return;
      handled.add(e);

      const tabbables = getTabbableElements(shadow);
      const first = tabbables[0];
      const last = tabbables[tabbables.length - 1];
      if (!first || !last) {
        e.preventDefault();
        focusPanel();
        return;
      }

      const active = shadow.activeElement;
      const index = active instanceof HTMLElement ? tabbables.indexOf(active) : -1;

      if (tabbables.length === 1) {
        e.preventDefault();
        focusElement(first);
        return;
      }

      if (index === -1) {
        e.preventDefault();
        focusElement(e.shiftKey ? last : first);
        return;
      }

      if (e.shiftKey && index === 0) {
        e.preventDefault();
        focusElement(last);
      } else if (!e.shiftKey && index === tabbables.length - 1) {
        e.preventDefault();
        focusElement(first);
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (!live || pullingFocus) return;
      const path = e.composedPath();
      if (path.includes(hostEl)) return;
      if (e.target instanceof Node && (e.target === hostEl || hostEl.contains(e.target))) return;
      pullingFocus = true;
      try {
        focusPanel();
      } finally {
        pullingFocus = false;
      }
    };

    shadow.addEventListener("keydown", onKeyDown as EventListener);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      live = false;
      shadow.removeEventListener("keydown", onKeyDown as EventListener);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [hostEl, modal, focusPanel]);

  // Runs after panel children commit (including Launcher remount and autoFocus).
  useLayoutEffect(() => {
    const prev = prevStateRef.current;
    const modalEntered = modal && !prev.modal;
    const stepChanged = modal && prev.stepName !== stepName;
    const formUnhidden = modal && prev.formHidden && !formHidden;
    const confirmingChanged = modal && prev.confirming !== confirming;

    if (modalEntered || stepChanged || formUnhidden || confirmingChanged) {
      const shadow = hostEl.shadowRoot;
      const current = shadow?.activeElement ?? null;
      const childAutofocused =
        current !== null && current !== preCommitActiveRef.current && isVisibleTabbable(current);
      if (!childAutofocused) {
        focusPanel();
      }
    } else if (stepName === "idle" && wasOpenRef.current) {
      const saved = previousFocusRef.current;
      previousFocusRef.current = null;
      if (trigger === "floating") {
        const shadow = hostEl.shadowRoot;
        const launcher = shadow ? getTabbableElements(shadow)[0] ?? null : null;
        if (!focusElement(launcher)) focusElement(saved);
      } else {
        focusElement(saved);
      }
    }

    wasOpenRef.current = open;
    prevStateRef.current = { modal, stepName, formHidden, confirming };
  }, [hostEl, open, modal, stepName, formHidden, confirming, trigger, focusPanel]);

  return { onBeforeCommit };
}

export interface UseFocusTrapOptions {
  /** Whether the trap is active. Default `true`. */
  active?: boolean;
  /** Restore focus on cleanup: `true` restores the prior active element,
   *  `false` leaves restoration to the caller, or a function returns the target. */
  restoreFocus?: boolean | (() => HTMLElement | null);
}

/**
 * Container-scoped focus trap for standalone `role="dialog"` surfaces such as
 * comment popovers and pin cards. Reuses `getTabbableElements`,
 * `findInitialFocusTarget`, and `deepActiveElement`, and works both inside a
 * shadow root (including inside `[data-tellfix-pins]`) and in light DOM.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  options: UseFocusTrapOptions = {},
): void {
  const { active = true, restoreFocus = true } = options;
  const restoreRef = useRef(restoreFocus);
  useLayoutEffect(() => {
    restoreRef.current = restoreFocus;
  }, [restoreFocus]);

  useLayoutEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const prior = deepActiveElement();
    const savedFocus = prior && !container.contains(prior) ? prior : null;

    const focusContainer = () => {
      const target = findInitialFocusTarget(container);
      if (target) {
        focusElement(target);
        return;
      }
      if (!container.hasAttribute("tabindex")) container.setAttribute("tabindex", "-1");
      focusElement(container);
    };

    const current = deepActiveElement();
    if (!current || !container.contains(current)) {
      focusContainer();
    }

    const rootNode = container.getRootNode();
    const shadow = rootNode instanceof ShadowRoot ? rootNode : null;
    const handled = new WeakSet<Event>();
    let live = true;
    let pullingFocus = false;

    const onKeyDown = (e: KeyboardEvent) => {
      if (!live) return;
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      if (handled.has(e)) return;
      handled.add(e);

      const tabbables = getTabbableElements(container);
      const first = tabbables[0];
      const last = tabbables[tabbables.length - 1];
      if (!first || !last) {
        e.preventDefault();
        focusContainer();
        return;
      }

      const activeEl = deepActiveElement();
      const index = activeEl ? tabbables.indexOf(activeEl) : -1;

      if (tabbables.length === 1) {
        e.preventDefault();
        focusElement(first);
        return;
      }

      if (index === -1) {
        e.preventDefault();
        focusElement(e.shiftKey ? last : first);
        return;
      }

      if (e.shiftKey && index === 0) {
        e.preventDefault();
        focusElement(last);
      } else if (!e.shiftKey && index === tabbables.length - 1) {
        e.preventDefault();
        focusElement(first);
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (!live || pullingFocus) return;
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      if (path.includes(container)) return;
      if (e.target instanceof Node && container.contains(e.target)) return;
      pullingFocus = true;
      try {
        focusContainer();
      } finally {
        pullingFocus = false;
      }
    };

    shadow?.addEventListener("keydown", onKeyDown as EventListener);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn, true);

    return () => {
      live = false;
      shadow?.removeEventListener("keydown", onKeyDown as EventListener);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn, true);

      const restore = restoreRef.current;
      if (typeof restore === "function") {
        const custom = restore();
        if (!focusElement(custom)) focusElement(savedFocus);
      } else if (restore) {
        focusElement(savedFocus);
      }
    };
  }, [containerRef, active]);
}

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
function isVisibleTabbable(el: Element | null): el is HTMLElement {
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
    (el) => el.tabIndex >= 0 && !isDisabled(el) && !isHidden(el) && (!skipPins || !el.closest(OUTSIDE_PANELS)),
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
  const auto = Array.from(root.querySelectorAll<HTMLElement>("[data-autofocus], [autofocus]")).find(
    (el) => !isDisabled(el) && !isHidden(el) && (!skipPins || !el.closest(OUTSIDE_PANELS)),
  );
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

/** The traps in force, innermost last. Only the innermost one handles Tab and
 *  stray focus, so a card trapped inside the modal widget isn't fought over. */
const traps: object[] = [];

interface TrapFocusOptions {
  /** What Tab cycles through: the widget's shadow root, or one panel. */
  root: ShadowRoot | HTMLElement;
  /** Focus on this node or inside it counts as inside too, such as the
   *  widget's host element around its shadow root. */
  boundary: Node;
  /** Put focus back inside: when it strays, or when nothing is tabbable. */
  focusInside: () => void;
}

/**
 * Keep Tab / Shift+Tab cycling inside `root` and pull stray document focus
 * back. Listens on the shadow root as well as the document, so it holds both
 * inside the widget's shadow DOM and in light DOM. Returns the release.
 */
function trapFocus({ root, boundary, focusInside }: TrapFocusOptions): () => void {
  const token = {};
  traps.push(token);
  const scope = root instanceof ShadowRoot ? root : root.getRootNode();
  const shadow = scope instanceof ShadowRoot ? scope : null;
  const handled = new WeakSet<Event>();
  let live = true;
  let pullingFocus = false;
  const innermost = () => live && traps[traps.length - 1] === token;

  const onKeyDown = (e: KeyboardEvent) => {
    if (!innermost()) return;
    if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
    if (handled.has(e)) return;
    handled.add(e);

    const tabbables = getTabbableElements(root);
    const first = tabbables[0];
    const last = tabbables[tabbables.length - 1];
    if (!first || !last) {
      e.preventDefault();
      focusInside();
      return;
    }

    const active = (shadow ?? document).activeElement;
    const index = active instanceof HTMLElement ? tabbables.indexOf(active) : -1;

    if (tabbables.length === 1) {
      e.preventDefault();
      focusElement(first);
      return;
    }

    if (index === -1) {
      // A box that scrolls: Chrome lets Tab stop on it, though it isn't a
      // control. The browser goes on from there, unless that leads out.
      const beyond = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
      if (active && root.contains(active) && tabbables.some((el) => active.compareDocumentPosition(el) & beyond))
        return;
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
    if (!innermost() || pullingFocus) return;
    if (handled.has(e)) return;
    handled.add(e);
    // Seen from the shadow root, a move inside it has a path that stops there.
    const path = e.composedPath();
    if (path.includes(root) || path.includes(boundary)) return;
    if (e.target instanceof Node && boundary.contains(e.target)) return;
    pullingFocus = true;
    try {
      focusInside();
    } finally {
      pullingFocus = false;
    }
  };

  // On the shadow root too: focus moving between two controls of one shadow
  // root never reaches the document, so the document alone can't see it.
  shadow?.addEventListener("keydown", onKeyDown as EventListener);
  shadow?.addEventListener("focusin", onFocusIn as EventListener, true);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn, true);
  return () => {
    live = false;
    traps.splice(traps.indexOf(token), 1);
    shadow?.removeEventListener("keydown", onKeyDown as EventListener);
    shadow?.removeEventListener("focusin", onFocusIn as EventListener, true);
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("focusin", onFocusIn, true);
  };
}

interface UseModalDialogOptions {
  hostEl: HTMLElement;
  open: boolean;
  modal: boolean;
  /** Whether focus is kept inside while `modal`: not once a report is sent,
   *  when the panel only says so and the page is the user's again. */
  trap: boolean;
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
  trap,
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
      if (active && active !== document.body && active !== document.documentElement && !isInsideHost(active, hostEl)) {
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
    if (!modal || !trap) return;
    const shadow = hostEl.shadowRoot;
    if (!shadow) return;
    return trapFocus({ root: shadow, boundary: hostEl, focusInside: focusPanel });
  }, [hostEl, modal, trap, focusPanel]);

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
      const childAutofocused = current !== null && current !== preCommitActiveRef.current && isVisibleTabbable(current);
      if (!childAutofocused) {
        focusPanel();
      }
    } else if (stepName === "idle" && wasOpenRef.current) {
      const saved = previousFocusRef.current;
      previousFocusRef.current = null;
      const active = deepActiveElement();
      if (prev.stepName === "done" && active && active !== document.body && !isInsideHost(active, hostEl)) {
        // The user went back to the page before closing "sent": stay there.
      } else if (trigger === "floating") {
        const shadow = hostEl.shadowRoot;
        const launcher = shadow ? (getTabbableElements(shadow)[0] ?? null) : null;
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

/**
 * Focus trap for one panel that is a dialog of its own, such as a comment
 * pin's card: focus moves in when it opens, Tab stays in `containerRef`, and
 * when it closes focus goes to what `restoreTo` returns then, its trigger
 * (null leaves focus alone). Asked as it closes, not as it opens, since a
 * child's `autoFocus` has already moved focus by the time this runs. Works
 * inside the widget's shadow DOM and in light DOM, and inside the modal
 * widget's own trap, which leaves Tab to it while it is open.
 */
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, restoreTo: () => HTMLElement | null): void {
  const restoreRef = useRef(restoreTo);
  useLayoutEffect(() => {
    restoreRef.current = restoreTo;
  });

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const focusInside = () => {
      const target = findInitialFocusTarget(container);
      if (target) {
        focusElement(target);
        return;
      }
      if (!container.hasAttribute("tabindex")) container.setAttribute("tabindex", "-1");
      focusElement(container);
    };

    const current = deepActiveElement();
    if (!current || !container.contains(current)) focusInside();

    const release = trapFocus({ root: container, boundary: container, focusInside });
    return () => {
      // Released first, so its focus guard doesn't pull the restore back in.
      release();
      focusElement(restoreRef.current());
    };
  }, [containerRef]);
}

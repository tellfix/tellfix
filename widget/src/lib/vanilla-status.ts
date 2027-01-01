import { launcherCss } from "./launcher-css.ts";
import { LAUNCHER_MESSAGES, type LauncherMessages } from "./i18n/launcher-messages.ts";
import type { Position } from "./position.ts";

// Dependency-free corner status popover used by `widget.js` while `widget-app.js`
// is loading or after a load failure. Styled via `launcherCss` so it matches the
// React fallback and works without Tailwind or React in `widget.js`.

export const LOADING_DELAY_MS = 150;
/** Puts keyboard focus back once the error it was in is gone: on the launcher,
 *  or without one on `before`, what had focus when the error came up. */
export function returnFocus(root: Node, before: Element | null): void {
  const launcher = (root as ParentNode).querySelector?.<HTMLElement>("[data-tellfix-launcher]");
  const to = launcher ?? before;
  if (to instanceof HTMLElement && to.isConnected) to.focus({ preventScroll: true });
}

export type LauncherStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; onRetry: () => void; onDismiss: () => void };

interface VanillaStatusPopoverOptions {
  container: HTMLElement;
  position: Position;
  aboveLauncher: boolean;
}

export interface VanillaStatusPopoverHandle {
  setStatus(status: LauncherStatus): void;
  setPosition(position: Position, aboveLauncher?: boolean): void;
  /** The language to speak from now on; what is on screen changes with it. */
  setMessages(messages: LauncherMessages): void;
  isShown(): boolean;
  destroy(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function createErrorIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  for (const d of ["M18 6 6 18", "m6 6 12 12"]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export function createVanillaStatusPopover({
  container,
  position: initialPosition,
  aboveLauncher: initialAboveLauncher,
}: VanillaStatusPopoverOptions): VanillaStatusPopoverHandle {
  let position = initialPosition;
  let aboveLauncher = initialAboveLauncher;
  let status: LauncherStatus = { kind: "idle" };
  let popoverEl: HTMLDivElement | null = null;
  let ownStyleEl: HTMLStyleElement | null = null;
  let loadingTimer: ReturnType<typeof setTimeout> | null = null;
  let focusedBefore: Element | null = null;
  let destroyed = false;
  let messages = LAUNCHER_MESSAGES.en;

  const clearTimer = () => {
    if (loadingTimer !== null) {
      clearTimeout(loadingTimer);
      loadingTimer = null;
    }
  };

  const ensureStyle = () => {
    if (container.querySelector("[data-tellfix-launcher-style]")) return;
    if (!ownStyleEl) {
      ownStyleEl = document.createElement("style");
      ownStyleEl.setAttribute("data-tellfix-launcher-style", "");
      ownStyleEl.textContent = launcherCss;
    }
    if (!ownStyleEl.isConnected) container.appendChild(ownStyleEl);
  };

  const applyPosition = (el: HTMLDivElement) => {
    el.setAttribute("data-position", position);
    if (aboveLauncher) el.setAttribute("data-above-launcher", "true");
    else el.removeAttribute("data-above-launcher");
  };

  const removePopover = () => {
    const focused = !!popoverEl?.contains((container.getRootNode() as Document | ShadowRoot).activeElement ?? null);
    popoverEl?.remove();
    popoverEl = null;
    ownStyleEl?.remove();
    if (focused) returnFocus(container, focusedBefore);
  };

  const renderLoading = () => {
    if (destroyed) return;
    ensureStyle();
    const card = document.createElement("div");
    card.setAttribute("data-tellfix-status", "loading");
    applyPosition(card);

    const p = document.createElement("p");
    p.setAttribute("role", "status");
    p.setAttribute("aria-live", "polite");
    p.textContent = messages.opening;
    card.appendChild(p);

    popoverEl?.remove();
    popoverEl = card;
    container.appendChild(card);
  };

  const renderError = (onRetry: () => void, onDismiss: () => void) => {
    if (destroyed) return;
    ensureStyle();
    const card = document.createElement("div");
    card.setAttribute("data-tellfix-status", "error");
    applyPosition(card);

    const p = document.createElement("p");
    p.setAttribute("role", "alert");
    p.setAttribute("aria-live", "assertive");
    p.setAttribute("data-tellfix-status-error", "");
    p.appendChild(createErrorIcon());
    const text = document.createElement("span");
    text.textContent = messages.loadFailed;
    p.appendChild(text);
    card.appendChild(p);

    const actions = document.createElement("div");
    actions.setAttribute("data-tellfix-status-actions", "");

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.setAttribute("data-tellfix-action", "retry");
    retryBtn.textContent = messages.tryAgain;
    retryBtn.addEventListener("click", onRetry);

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.setAttribute("data-tellfix-action", "dismiss");
    dismissBtn.textContent = messages.dismiss;
    dismissBtn.addEventListener("click", onDismiss);

    card.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onDismiss();
    });

    actions.appendChild(retryBtn);
    actions.appendChild(dismissBtn);
    card.appendChild(actions);

    focusedBefore = document.activeElement;
    popoverEl?.remove();
    popoverEl = card;
    container.appendChild(card);
  };

  return {
    setStatus(next) {
      if (destroyed) return;
      if (next.kind === "loading") {
        // Keep the single loading timer or visible popover steady on repeat clicks.
        if (status.kind === "loading") return;
        status = next;
        removePopover();
        clearTimer();
        loadingTimer = setTimeout(() => {
          loadingTimer = null;
          if (!destroyed && status.kind === "loading") renderLoading();
        }, LOADING_DELAY_MS);
        return;
      }

      clearTimer();
      status = next;
      if (next.kind === "idle") {
        removePopover();
      } else {
        renderError(next.onRetry, next.onDismiss);
      }
    },
    setPosition(nextPosition, nextAboveLauncher) {
      position = nextPosition;
      if (nextAboveLauncher !== undefined) aboveLauncher = nextAboveLauncher;
      if (popoverEl) applyPosition(popoverEl);
    },
    setMessages(next) {
      messages = next;
      const say = (selector: string, text: string) => {
        const el = popoverEl?.querySelector(selector);
        if (el) el.textContent = text;
      };
      say('[role="status"]', next.opening);
      say("[data-tellfix-status-error] span", next.loadFailed);
      say('[data-tellfix-action="retry"]', next.tryAgain);
      say('[data-tellfix-action="dismiss"]', next.dismiss);
    },
    isShown: () => popoverEl !== null && popoverEl.isConnected,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimer();
      removePopover();
      ownStyleEl = null;
      status = { kind: "idle" };
    },
  };
}

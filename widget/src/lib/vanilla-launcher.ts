import type { WidgetLauncherStyle } from "@tellfix/shared";
import { applyBrandTokens, DEFAULT_LAUNCHER_LABEL } from "./branding.ts";
import { launcherCss } from "./launcher-css.ts";
import { loadCorner, saveCorner } from "./launcher-corner.ts";
import {
  adjacentCorner,
  clampOffset,
  isArrowDirection,
  nearestCorner,
  POSITION_LABELS,
  type Insets,
  type Position,
} from "./position.ts";
import { createVanillaStatusPopover, type LauncherStatus } from "./vanilla-status.ts";

export type { LauncherStatus };

// Vanilla-DOM floating launcher rendered by the thin `widget.js` loader inside
// the Shadow DOM host before `widget-app.js` is ever fetched. Visual appearance,
// drag-to-corner persistence, and accessibility match `components/Launcher.tsx`.

const DRAG_THRESHOLD = 6;
/** Tailwind's `sr-only`: this launcher's CSS has no Tailwind. */
const SR_ONLY =
  "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;" +
  "clip:rect(0,0,0,0);white-space:nowrap;border-width:0";
const SVG_NS = "http://www.w3.org/2000/svg";

export interface VanillaLauncherOptions {
  container: HTMLElement;
  position: Position;
  draggable: boolean;
  onClick: () => void;
}

export interface VanillaLauncherHandle {
  /** Where the user dragged it, or null for `position`. */
  corner(): Position | null;
  setStatus(status: LauncherStatus): void;
  setBranding(branding: { color?: string; style?: WidgetLauncherStyle; label?: string }): void;
  show(): void;
  hide(): void;
  destroy(): void;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  rect: DOMRect;
  insets: Insets;
  moved: boolean;
}

function createIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  for (const d of [
    "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z",
    "M12 8v6",
    "M9 11h6",
  ]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function safeInsets(el: Element): Insets {
  const parent = el.parentNode;
  if (!parent) return { top: 0, right: 0, bottom: 0, left: 0 };
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) " +
    "env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
  parent.appendChild(probe);
  const style = getComputedStyle(probe);
  const px = (v: string) => Number(v.replace(/px$/, "")) || 0;
  const insets = {
    top: px(style.paddingTop),
    right: px(style.paddingRight),
    bottom: px(style.paddingBottom),
    left: px(style.paddingLeft),
  };
  probe.remove();
  return insets;
}

export function createVanillaLauncher({
  container,
  position,
  draggable,
  onClick,
}: VanillaLauncherOptions): VanillaLauncherHandle {
  let styleEl: HTMLStyleElement | null = null;
  let buttonEl: HTMLButtonElement | null = null;
  let labelEl: HTMLSpanElement | null = null;
  let statusEl: HTMLSpanElement | null = null;
  let visible = false;
  let busy = false;
  let destroyed = false;
  let launcherStyle: WidgetLauncherStyle = "circle";
  let launcherLabel: string | undefined;
  let brandColor: string | undefined;
  let moved: Position | null = draggable ? loadCorner() : null;
  const activePosition = () => (draggable ? (moved ?? position) : position);
  const popover = createVanillaStatusPopover({
    container,
    position: activePosition(),
    aboveLauncher: false,
  });

  let drag: DragState | null = null;
  let swallowClick = false;

  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  const endDrag = () => {
    drag = null;
    if (buttonEl) {
      buttonEl.style.transform = "";
      buttonEl.removeAttribute("data-dragging");
    }
  };

  const moveTo = (next: Position) => {
    moved = next === position ? null : next;
    saveCorner(moved);
    const corner = activePosition();
    buttonEl?.setAttribute("data-position", corner);
    popover.setPosition(corner);
  };

  const syncBranding = () => {
    applyBrandTokens(container, brandColor);
    if (!buttonEl) return;
    const text = launcherLabel || DEFAULT_LAUNCHER_LABEL;
    if (launcherStyle === "circle") {
      buttonEl.removeAttribute("data-shape");
      buttonEl.setAttribute("aria-label", text);
      labelEl?.remove();
      labelEl = null;
    } else {
      buttonEl.setAttribute("data-shape", launcherStyle);
      buttonEl.removeAttribute("aria-label");
      if (!labelEl) {
        labelEl = document.createElement("span");
        labelEl.setAttribute("data-tellfix-launcher-label", "");
        buttonEl.appendChild(labelEl);
      }
      labelEl.textContent = text;
    }
  };

  const ensureElements = () => {
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.setAttribute("data-tellfix-launcher-style", "");
      styleEl.textContent = launcherCss;
    }
    if (!buttonEl) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-tellfix-launcher", "");
      btn.setAttribute("aria-label", "Send feedback");
      btn.setAttribute("data-position", activePosition());
      if (draggable) btn.setAttribute("data-draggable", "true");
      if (busy) btn.setAttribute("aria-busy", "true");
      btn.appendChild(createIcon());

      btn.addEventListener("click", () => {
        if (swallowClick) {
          swallowClick = false;
          return;
        }
        onClick();
      });

      if (draggable) {
        btn.addEventListener("pointerdown", (e) => {
          if (!e.isPrimary || e.button !== 0) return;
          drag = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            rect: btn.getBoundingClientRect(),
            insets: safeInsets(btn),
            moved: false,
          };
          swallowClick = false;
          btn.setPointerCapture?.(e.pointerId);
        });

        btn.addEventListener("pointermove", (e) => {
          if (!drag || e.pointerId !== drag.pointerId) return;
          if ((e.buttons & 1) === 0) {
            endDrag();
            return;
          }
          const dx = e.clientX - drag.startX;
          const dy = e.clientY - drag.startY;
          if (!drag.moved) {
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
            drag.moved = true;
          }
          const offset = clampOffset(drag.rect, dx, dy, viewport(), drag.insets);
          btn.style.transform = `translate(${offset.dx}px, ${offset.dy}px)`;
          btn.setAttribute("data-dragging", "true");
        });

        btn.addEventListener("pointerup", (e) => {
          const d = drag;
          if (!d || e.pointerId !== d.pointerId) return;
          endDrag();
          if (!d.moved) return;
          swallowClick = true;
          setTimeout(() => {
            swallowClick = false;
          }, 0);
          const { dx, dy } = clampOffset(d.rect, e.clientX - d.startX, e.clientY - d.startY, viewport(), d.insets);
          const x = (d.rect.left + d.rect.right) / 2 + dx;
          const y = (d.rect.top + d.rect.bottom) / 2 + dy;
          moveTo(nearestCorner(x, y, viewport(), d.insets));
        });

        // Arrow keys move it a corner at a time, as the React launcher does.
        btn.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown ArrowLeft ArrowRight");
        btn.addEventListener("keydown", (e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || !isArrowDirection(e.key)) return;
          e.preventDefault();
          const current = moved ?? position;
          const next = adjacentCorner(current, e.key);
          if (next === current) return;
          moveTo(next);
          // Each move lands on another corner, so the words always change.
          if (statusEl) statusEl.textContent = `Feedback button moved to ${POSITION_LABELS[next]}`;
        });

        btn.addEventListener("pointercancel", endDrag);
        btn.addEventListener("lostpointercapture", (e) => {
          if (drag?.pointerId === e.pointerId) endDrag();
        });
      }

      buttonEl = btn;
      syncBranding();
    }
    if (draggable && !statusEl) {
      statusEl = document.createElement("span");
      statusEl.setAttribute("aria-live", "polite");
      statusEl.setAttribute("aria-atomic", "true");
      statusEl.style.cssText = SR_ONLY;
    }
  };

  return {
    corner: () => moved,
    setStatus(next) {
      if (destroyed) return;
      busy = next.kind === "loading";
      if (buttonEl) {
        if (busy) buttonEl.setAttribute("aria-busy", "true");
        else buttonEl.removeAttribute("aria-busy");
      }
      popover.setPosition(activePosition(), visible);
      popover.setStatus(next);
    },
    setBranding(branding) {
      if (destroyed) return;
      brandColor = branding.color;
      launcherStyle = branding.style ?? "circle";
      launcherLabel = branding.label;
      syncBranding();
    },
    show() {
      if (destroyed || visible) return;
      ensureElements();
      if (styleEl && !styleEl.isConnected) container.appendChild(styleEl);
      if (buttonEl && !buttonEl.isConnected) container.appendChild(buttonEl);
      if (statusEl && !statusEl.isConnected) container.appendChild(statusEl);
      visible = true;
      popover.setPosition(activePosition(), true);
    },
    hide() {
      if (!visible) return;
      endDrag();
      buttonEl?.remove();
      statusEl?.remove();
      if (!popover.isShown()) styleEl?.remove();
      visible = false;
      popover.setPosition(activePosition(), false);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      busy = false;
      endDrag();
      popover.destroy();
      buttonEl?.remove();
      statusEl?.remove();
      styleEl?.remove();
      buttonEl = null;
      labelEl = null;
      statusEl = null;
      styleEl = null;
      visible = false;
    },
  };
}

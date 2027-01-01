import type { WidgetLauncherStyle } from "@tellfix/shared";
import { applyBrandTokens } from "./branding.ts";
import { LAUNCHER_MESSAGES, type LauncherMessages } from "./i18n/launcher-messages.ts";
import { formatMessage } from "./i18n/types.ts";
import { launcherCss } from "./launcher-css.ts";
import { loadCorner, saveCorner } from "./launcher-corner.ts";
import { createLauncherDragController } from "./launcher-drag.ts";
import type { Position } from "./position.ts";
import { createVanillaStatusPopover, type LauncherStatus } from "./vanilla-status.ts";

export type { LauncherStatus };

// Vanilla-DOM floating launcher rendered by the thin `widget.js` loader inside
// the Shadow DOM host before `widget-app.js` is ever fetched. Visual appearance,
// drag-to-corner persistence, and accessibility match `components/Launcher.tsx`.

/** Tailwind's `sr-only`: this launcher's CSS has no Tailwind. */
const SR_ONLY =
  "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;" +
  "clip:rect(0,0,0,0);white-space:nowrap;border-width:0";
const SVG_NS = "http://www.w3.org/2000/svg";

interface VanillaLauncherOptions {
  container: HTMLElement;
  position: Position;
  draggable: boolean;
  onClick: () => void;
  /** The language it speaks to begin with; English if left out. */
  messages?: LauncherMessages;
}

export interface VanillaLauncherHandle {
  /** Where the user dragged it, or null for `position`. */
  corner(): Position | null;
  setStatus(status: LauncherStatus): void;
  setBranding(branding: { color?: string; style?: WidgetLauncherStyle; label?: string }): void;
  setMessages(messages: LauncherMessages): void;
  show(): void;
  hide(): void;
  destroy(): void;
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

export function createVanillaLauncher({
  container,
  position,
  draggable,
  onClick,
  messages: initialMessages = LAUNCHER_MESSAGES.en,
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
  let messages = initialMessages;
  let brandColor: string | undefined;
  let moved: Position | null = draggable ? loadCorner() : null;
  const activePosition = () => (draggable ? (moved ?? position) : position);
  const popover = createVanillaStatusPopover({
    container,
    position: activePosition(),
    aboveLauncher: false,
  });
  popover.setMessages(messages);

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
    const text = launcherLabel || messages.launcherLabel;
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

  const drag = createLauncherDragController({
    isEnabled: () => draggable,
    getPosition: activePosition,
    onOffsetChange(offset) {
      if (!buttonEl) return;
      if (offset) {
        buttonEl.style.transform = `translate(${offset.dx}px, ${offset.dy}px)`;
        buttonEl.setAttribute("data-dragging", "true");
      } else {
        buttonEl.style.transform = "";
        buttonEl.removeAttribute("data-dragging");
      }
    },
    onMove: moveTo,
    formatAnnouncement: (corner) => formatMessage(messages.launcherMoved, { corner: messages.corners[corner] }),
    onAnnounce(message) {
      // Each move lands on another corner, so the words always change.
      if (statusEl) statusEl.textContent = message;
    },
  });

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
      btn.setAttribute("data-position", activePosition());
      if (draggable) btn.setAttribute("data-draggable", "true");
      if (busy) btn.setAttribute("aria-busy", "true");
      btn.appendChild(createIcon());

      btn.addEventListener("click", () => {
        if (drag.shouldSwallowClick()) return;
        onClick();
      });

      if (draggable) {
        btn.addEventListener("pointerdown", drag.onPointerDown);
        btn.addEventListener("pointermove", drag.onPointerMove);
        btn.addEventListener("pointerup", drag.onPointerUp);
        btn.addEventListener("pointercancel", drag.onPointerCancel);
        btn.addEventListener("lostpointercapture", drag.onLostPointerCapture);
        // Arrow keys move it a corner at a time, as the React launcher does.
        btn.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown ArrowLeft ArrowRight");
        btn.addEventListener("keydown", drag.onKeyDown);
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
    setMessages(next) {
      if (destroyed) return;
      messages = next;
      popover.setMessages(next);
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
      drag.cancel();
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
      drag.cancel();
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

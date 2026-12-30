import { useEffect, useId, useRef, useState } from "react";
import { CompactActionButton } from "./Buttons.tsx";
import { Camera, Lightbulb, Maximize2, MessageSquarePlus, RotateCcw, Video } from "./icons.tsx";
import { PanelHeader } from "./PanelHeader.tsx";
import { useLiveAnnouncer } from "../lib/live-announcer-context.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { panelClass, type Position } from "../lib/position.ts";
import { shortcutHint } from "../lib/shortcuts.ts";

/** As they sit on the screen, unlike `POSITIONS`. */
const CORNERS: readonly Position[] = ["top-left", "top-right", "bottom-left", "bottom-right"];

/** The first panel after opening: what kind of report this is. */
export interface ChooserProps {
  /** The viewport corner it sits in. */
  position: Position;
  /** Whether this browser can record a session (`canSessionRecord()` from
   *  core). The built-in chooser hides Record when it can't. */
  canRecord: boolean;
  /** Freeze the page and mark it up. */
  onScreenshot: () => void;
  /** Scroll and stitch the full page, then mark it up. */
  onFullPageScreenshot?: () => void;
  /** Start a session recording. */
  onRecord: () => void;
  /** Attach recent browser activity from the opt-in rolling replay buffer.
   *  Unset when the buffer is disabled or has not captured any events yet. */
  onAttachReplay?: () => void;
  /** Duration of the rolling replay window in seconds (e.g. 60). */
  replayWindowSeconds?: number;
  /** Open the feature-request form. Unset when the host turned feature
   *  requests off, and the option should not be offered. */
  onFeature?: () => void;
  /** Comment on the live page: pick an element or select text, then write
   *  about it. Unset, the option is not offered. */
  onComment?: () => void;
  /** Close the widget. */
  onCancel: () => void;
  /** Set when the end user may move our button to another corner. Unset when
   *  dragging is off, or the launcher is the host's own. */
  onMove?: (corner: Position) => void;
  /** Whether global capture shortcuts are enabled, to show hints in tooltips. */
  shortcuts?: boolean;
  /** A line under the panel's title, such as which project reports go to.
   *  The browser extension sets it; a page's own widget has none. */
  caption?: string;
  /** Undefined shows Tellfix, empty hides the footer, otherwise plain text. */
  widgetBrand?: string;
  /** Optional company logo URL shown in the chooser header (up to 24px tall). */
  widgetLogoUrl?: string;
}

export function Chooser({
  position,
  canRecord,
  onScreenshot,
  onFullPageScreenshot,
  onRecord,
  onAttachReplay,
  replayWindowSeconds,
  onFeature,
  onComment,
  onCancel,
  onMove,
  shortcuts = false,
  caption,
  widgetBrand,
  widgetLogoUrl,
}: ChooserProps) {
  const m = useWidgetMessages();
  return (
    <div className={`${panelClass(position)} w-72 rounded-2xl bg-elevated p-4 shadow-3xl`}>
      <PanelHeader title={m.panelTitle} logoUrl={widgetLogoUrl} onClose={onCancel} />
      {caption && (
        <p title={caption} className="-mt-2 mb-3 truncate text-xs text-muted">
          {caption}
        </p>
      )}

      <div className="mb-2 flex flex-col gap-1.5">
        <button
          onClick={onScreenshot}
          title={shortcuts ? `${m.screenshotLabel} (${shortcutHint("screenshot")})` : undefined}
          className="flex w-full items-center gap-3 rounded-xl border border-default p-3 text-left focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
        >
          <Camera className="h-5 w-5 shrink-0 text-emphasis" />
          <span>
            <span className="block text-sm font-bold text-emphasis">{m.screenshotLabel}</span>
            <span className="block text-sm text-default">{m.screenshotDescription}</span>
          </span>
        </button>

        {onFullPageScreenshot && (
          <button
            type="button"
            onClick={onFullPageScreenshot}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-default px-3 py-1.5 text-xs text-default focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
          >
            <Maximize2 className="h-3.5 w-3.5 shrink-0" />
            <span>{m.fullPageLabel}</span>
          </button>
        )}
      </div>

      {canRecord && (
        <button
          onClick={onRecord}
          title={shortcuts ? `${m.recordLabel} (${shortcutHint("record")})` : undefined}
          className="mb-2 flex w-full items-center gap-3 rounded-xl border border-default p-3 text-left focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
        >
          <Video className="h-5 w-5 shrink-0 text-emphasis" />
          <span>
            <span className="block text-sm font-bold text-emphasis">{m.recordLabel}</span>
            <span className="block text-sm text-default">{m.recordDescription}</span>
          </span>
        </button>
      )}

      {onAttachReplay && (
        <button
          onClick={onAttachReplay}
          className="mb-2 flex w-full items-center gap-3 rounded-xl border border-default p-3 text-left focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
        >
          <RotateCcw className="h-5 w-5 shrink-0 text-emphasis" />
          <span>
            <span className="block text-sm font-bold text-emphasis">
              {formatMessage(m.attachReplayLabel, { seconds: replayWindowSeconds ?? 60 })}
            </span>
            <span className="block text-sm text-default">{m.attachReplayDescription}</span>
          </span>
        </button>
      )}

      {onComment && (
        <button
          onClick={onComment}
          className="mb-2 flex w-full items-center gap-3 rounded-xl border border-default p-3 text-left focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
        >
          <MessageSquarePlus className="h-5 w-5 shrink-0 text-emphasis" />
          <span>
            <span className="block text-sm font-bold text-emphasis">{m.commentLabel}</span>
            <span className="block text-sm text-default">{m.commentDescription}</span>
          </span>
        </button>
      )}

      {onFeature && (
        <button
          onClick={onFeature}
          className="flex w-full items-center gap-3 rounded-xl border border-default p-3 text-left focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
        >
          <Lightbulb className="h-5 w-5 shrink-0 text-emphasis" />
          <span>
            <span className="block text-sm font-bold text-emphasis">{m.featureLabel}</span>
            <span className="block text-sm text-default">{m.featureDescription}</span>
          </span>
        </button>
      )}

      {onMove && <CornerPicker position={position} onMove={onMove} />}

      {widgetBrand === undefined ? (
        <a
          href="https://tellfix.app?ref=widget"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 block rounded-md text-center text-xs text-muted focus-ring hover:text-emphasis"
        >
          {m.poweredBy}
        </a>
      ) : widgetBrand ? (
        <p className="mt-3 break-words text-center text-xs text-muted">{widgetBrand}</p>
      ) : null}
    </div>
  );
}

/** Moving our button without dragging it. Closed at first: few need it, and
 *  the chooser should fit a small screen. */
function CornerPicker({ position, onMove }: { position: Position; onMove: (corner: Position) => void }) {
  const m = useWidgetMessages();
  const [open, setOpen] = useState(false);
  const toggle = useId();
  const { announce } = useLiveAnnouncer();
  const forget = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => forget.current?.(), []);

  return (
    <div className="mt-3">
      <CompactActionButton
        id={toggle}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="text-muted hover:text-emphasis"
      >
        {m.moveButtonLabel}
      </CompactActionButton>
      {open && (
        <div role="group" aria-labelledby={toggle} className="mt-1.5 grid grid-cols-2 gap-1.5">
          {CORNERS.map((corner) => {
            const active = position === corner;
            const cornerLabel = m.corners[corner];
            return (
              <CompactActionButton
                key={corner}
                aria-pressed={active}
                onClick={() => {
                  if (active) return;
                  onMove(corner);
                  forget.current = announce(formatMessage(m.launcherMoved, { corner: cornerLabel }));
                }}
                className={`w-full rounded-lg border px-2 py-1.5 ${
                  active
                    ? "border-interactive bg-interactive-hover font-bold text-emphasis"
                    : "border-default text-default hover:text-emphasis"
                }`}
              >
                {cornerLabel}
              </CompactActionButton>
            );
          })}
        </div>
      )}
    </div>
  );
}

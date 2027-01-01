import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Crop,
  Grid3x3,
  Keyboard,
  KeyboardOff,
  MousePointer2,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from "./icons.tsx";
import {
  MARK_COLORS,
  SHORTCUT_MODES,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  type ShortcutMode,
  type Tool,
} from "@tellfix/core";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { colorLabel, toolLabels } from "../lib/mark-label.ts";
import { useShortcutMode } from "../lib/shortcut-mode.ts";
import { IconButton } from "./Buttons.tsx";

/** Single-key shortcuts, the way every markup tool does it. Shown in the
 *  tooltip so they're discoverable without a legend. */
const TOOLS: { tool: Tool; key: string; Icon: typeof Square }[] = [
  { tool: "select", key: "v", Icon: MousePointer2 },
  { tool: "box", key: "r", Icon: Square },
  { tool: "arrow", key: "a", Icon: ArrowUpRight },
  { tool: "pen", key: "p", Icon: Pencil },
  { tool: "text", key: "t", Icon: Type },
  { tool: "blur", key: "b", Icon: Grid3x3 },
  { tool: "crop", key: "x", Icon: Crop },
];

/** The markup step's tools, colour, undo, redo and Next. Controlled: it holds
 *  only whether its popovers are open. Sits at the bottom of a positioned drawing
 *  surface and keeps its own presses off it. */
export interface MarkupToolbarProps {
  tool: Tool;
  color: string;
  canUndo: boolean;
  canRedo?: boolean;
  /** A mark is selected. */
  canDelete: boolean;
  /** Active keyboard shortcut mode (defaults to the persisted origin preference). */
  shortcutMode?: ShortcutMode;
  onShortcutMode?: (mode: ShortcutMode) => void;
  /** Disable drawing, colour, and history controls (e.g. when capture failed). */
  disabled?: boolean;
  /** Optional status, discard, or error strip rendered in the dock slot
   *  directly above the toolbar whenever no popover is open. */
  statusSlot?: React.ReactNode;
  /** Called when a toolbar popover opens, so the overlay can clear transient
   *  prompts like discard confirmation. */
  onPopoverOpen?: () => void;
  onTool: (t: Tool) => void;
  onColor: (c: string) => void;
  onUndo: () => void;
  onRedo?: () => void;
  onDelete: () => void;
  onCancel: () => void;
  /** Next can't be pressed yet. */
  doneDisabled?: boolean;
  /** Next: the marks are done. */
  onDone: () => void;
}

export function MarkupToolbar({
  tool,
  color,
  canUndo,
  canRedo = false,
  canDelete,
  shortcutMode: controlledShortcutMode,
  onShortcutMode: controlledOnShortcutMode,
  disabled = false,
  statusSlot,
  onPopoverOpen,
  onTool,
  onColor,
  onUndo,
  onRedo,
  onDelete,
  onCancel,
  doneDisabled = false,
  onDone,
}: MarkupToolbarProps) {
  const m = useWidgetMessages();
  const labels = toolLabels(m);
  const [storedMode, setStoredMode, hostOff] = useShortcutMode();
  // The host's off wins over a mode handed in, and leaves no choice to show.
  const shortcutMode = hostOff ? "off" : (controlledShortcutMode ?? storedMode);
  const onShortcutMode = controlledOnShortcutMode ?? setStoredMode;

  const [pickerOpen, setPickerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const pickerPanelRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const shortcutsToggleRef = useRef<HTMLButtonElement>(null);
  const showPicker = pickerOpen && !disabled;

  const dismissPicker = useCallback(() => {
    setPickerOpen(false);
    toggleRef.current?.focus();
  }, []);

  const dismissShortcuts = useCallback(() => {
    setShortcutsOpen(false);
    shortcutsToggleRef.current?.focus();
  }, []);

  useDismissLayer(showPicker, dismissPicker, 20);
  useDismissLayer(shortcutsOpen, dismissShortcuts, 20);

  // The swatches come before the toolbar, so Tab from the colour button would
  // go past them: focus moves to the colour in use instead.
  useEffect(() => {
    if (!showPicker) return;
    pickerPanelRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [showPicker]);

  // A menu: focus goes to the mode in use when it opens, and the arrow keys,
  // Home and End move between modes; Enter, Space or a click picks one.
  const shortcutsMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shortcutsOpen) return;
    shortcutsMenuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [shortcutsOpen]);
  const moveInShortcutsMenu = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const at = items.indexOf(e.target as HTMLElement);
    const to =
      e.key === "ArrowDown" || e.key === "ArrowRight"
        ? (at + 1) % items.length
        : e.key === "ArrowUp" || e.key === "ArrowLeft"
          ? (at - 1 + items.length) % items.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    items[to]?.focus();
  };

  // Popovers are transient - anything else the user reaches for closes them.
  useEffect(() => {
    if (!showPicker && !shortcutsOpen) return;
    const close = (e: Event) => {
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      const isInside = (el: HTMLElement | null) =>
        el ? (path.length > 0 ? path.includes(el) : el.contains(e.target as Node)) : false;
      if (showPicker && !isInside(toggleRef.current) && !isInside(pickerPanelRef.current)) setPickerOpen(false);
      if (shortcutsOpen && !isInside(shortcutsToggleRef.current) && !isInside(shortcutsMenuRef.current))
        setShortcutsOpen(false);
    };
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [showPicker, shortcutsOpen]);

  const colorHint = formatShortcutHint("c", shortcutMode);
  const colorTitle = formatMessage(m.colorLabel, { color: colorLabel(color, m) });
  const shortcutsLabel = formatMessage(m.shortcutsLabel, { mode: m.shortcutModes[shortcutMode] });

  return (
    // Centred with flex rather than `left-1/2 -translate-x-1/2`: transforms are
    // the thing that breaks first inside a shadow root (see `shadowCss`), and a
    // centring rule that can silently no-op isn't worth the risk.
    // A single flex-column dock holds the active secondary slot (popover,
    // discard strip, capture error, selection guidance, or hint) directly above
    // the toolbar so panels never overlap on desktop or wrapped mobile rows.
    // On a phone under 32rem the bar breaks into two rows (drawing, then undo,
    // delete, shortcuts and Next), and under 24rem the nine first-row buttons
    // drop their horizontal gap and narrow slightly to fit. Under a finger the
    // buttons keep their 44px, so there the bar wraps wherever they don't fit.
    // Lifted by the safe area, so it clears the home indicator where the page
    // draws under it.
    <div
      data-tellfix-dock="true"
      className="pointer-events-none absolute inset-x-0 bottom-[calc(1.5rem+env(safe-area-inset-bottom,0px))] flex flex-col items-center gap-2 px-2"
    >
      {showPicker ? (
        <div
          ref={pickerPanelRef}
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-xl bg-elevated p-1.5 shadow-3xl"
        >
          {MARK_COLORS.map((c) => {
            const name = colorLabel(c, m);
            return (
              <button
                key={c}
                type="button"
                title={name}
                aria-label={name}
                aria-pressed={c === color}
                onClick={() => {
                  onColor(c);
                  dismissPicker();
                }}
                className={`flex h-7 w-7 pointer-coarse:h-[44px] pointer-coarse:w-[44px] items-center justify-center rounded-lg focus-ring hover:bg-interactive-hover active:bg-interactive-hover ${
                  c === color ? "bg-interactive-hover active:opacity-80" : ""
                }`}
              >
                <span className="h-5 w-5 rounded-full border border-default" style={{ background: c }} />
              </button>
            );
          })}
        </div>
      ) : shortcutsOpen && !hostOff ? (
        <div
          ref={shortcutsMenuRef}
          role="menu"
          tabIndex={-1}
          aria-label={m.keyboardShortcuts}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={moveInShortcutsMenu}
          className="pointer-events-auto flex min-w-36 max-w-full flex-col gap-0.5 rounded-xl bg-elevated p-1.5 shadow-3xl"
        >
          {SHORTCUT_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              role="menuitemradio"
              aria-checked={mode === shortcutMode}
              tabIndex={mode === shortcutMode ? 0 : -1}
              onClick={() => {
                onShortcutMode(mode);
                setShortcutsOpen(false);
                shortcutsToggleRef.current?.focus();
              }}
              className={`flex items-center justify-between gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs pointer-coarse:min-h-[44px] focus-ring hover:bg-interactive-hover active:bg-interactive-hover ${
                mode === shortcutMode ? "bg-interactive-hover text-emphasis active:opacity-80" : "text-default"
              }`}
            >
              <span>{m.shortcutModes[mode]}</span>
              {mode === shortcutMode && <Check className="h-3.5 w-3.5 shrink-0" />}
            </button>
          ))}
        </div>
      ) : (
        (statusSlot ?? null)
      )}
      {/* The toolbar sits inside the drawing surface, so without this a press on
          any button is also a press on the canvas - with Text armed that plants
          a caret over the toolbar itself. The popovers' own dismiss listener is
          capture-phase on `window`, so it still fires. */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="pointer-events-auto flex max-w-full items-center gap-1 rounded-2xl bg-elevated p-1.5 shadow-3xl [&>button]:shrink max-[32rem]:flex-wrap max-[32rem]:justify-center pointer-coarse:flex-wrap pointer-coarse:justify-center pointer-fine:max-[24rem]:gap-x-0 pointer-fine:max-[24rem]:[&>button]:min-w-8 pointer-fine:max-[24rem]:[&>button[aria-label]]:w-8"
      >
        {/* Leaving is a corner action, not something competing with the tools -
            so it's an icon on the far left, opposite the one button that moves
            the flow forward. */}
        <IconButton
          title={m.cancelEsc}
          aria-label={m.cancelEsc}
          data-autofocus=""
          onClick={() => {
            setPickerOpen(false);
            setShortcutsOpen(false);
            onCancel();
          }}
          className="h-9 w-9 rounded-xl text-default hover:bg-interactive-hover hover:text-emphasis"
        >
          <X className="h-4 w-4" />
        </IconButton>

        <Gap />

        {TOOLS.map(({ tool: t, key, Icon }) => {
          const label = labels[t];
          const hint = formatShortcutHint(key, shortcutMode);
          return (
            <button
              key={t}
              type="button"
              title={hint ? `${label} (${hint})` : label}
              aria-label={label}
              aria-keyshortcuts={formatAriaKeyShortcuts(key, shortcutMode)}
              aria-pressed={!disabled && t === tool}
              disabled={disabled}
              onClick={() => onTool(t)}
              className={`flex h-9 w-9 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-xl focus-ring disabled:cursor-not-allowed disabled:opacity-60 disabled:bg-transparent disabled:text-muted disabled:hover:bg-transparent disabled:hover:text-muted disabled:active:bg-transparent disabled:active:text-muted ${
                !disabled && t === tool
                  ? "bg-brand text-on-brand active:bg-brand-hover"
                  : "text-default hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
              }`}
            >
              <Icon className="h-4 w-4" />
            </button>
          );
        })}

        <Gap />

        {/* One swatch showing the current colour; the palette opens in the dock's
            secondary slot above the toolbar. */}
        <button
          ref={toggleRef}
          type="button"
          title={colorHint ? `${colorTitle} (${colorHint})` : colorTitle}
          aria-label={colorTitle}
          aria-keyshortcuts={formatAriaKeyShortcuts("c", shortcutMode)}
          aria-expanded={showPicker}
          disabled={disabled}
          onClick={() => {
            setShortcutsOpen(false);
            if (!showPicker) onPopoverOpen?.();
            setPickerOpen(!showPicker);
          }}
          className="flex h-9 w-9 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-xl focus-ring hover:bg-interactive-hover active:bg-interactive-hover disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent disabled:active:bg-transparent"
        >
          <span className="h-5 w-5 rounded-full border border-default" style={{ background: color }} />
        </button>

        {/* The row break under 32rem: a full-width, zero-height flex item. */}
        <span aria-hidden="true" className="hidden basis-full max-[32rem]:block" />

        <IconButton
          title={m.undo}
          aria-label={m.undo}
          disabled={disabled || !canUndo}
          onClick={onUndo}
          className="h-9 w-9 rounded-xl text-default hover:bg-interactive-hover hover:text-emphasis"
        >
          <Undo2 className="h-4 w-4" />
        </IconButton>
        <IconButton
          title={m.redo}
          aria-label={m.redo}
          disabled={disabled || !canRedo || !onRedo}
          onClick={() => onRedo?.()}
          className="h-9 w-9 rounded-xl text-default hover:bg-interactive-hover hover:text-emphasis"
        >
          <Redo2 className="h-4 w-4" />
        </IconButton>
        <IconButton
          title={m.delete}
          aria-label={m.delete}
          disabled={disabled || !canDelete}
          onClick={onDelete}
          className="h-9 w-9 rounded-xl text-default hover:bg-interactive-hover hover:text-emphasis"
        >
          <Trash2 className="h-4 w-4" />
        </IconButton>

        {!hostOff && (
          <button
            ref={shortcutsToggleRef}
            type="button"
            title={shortcutsLabel}
            aria-label={shortcutsLabel}
            aria-expanded={shortcutsOpen}
            aria-haspopup="menu"
            onClick={() => {
              setPickerOpen(false);
              if (!shortcutsOpen) onPopoverOpen?.();
              setShortcutsOpen(!shortcutsOpen);
            }}
            className={`flex h-9 w-9 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-xl focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis ${
              shortcutsOpen
                ? "bg-interactive-hover text-emphasis active:opacity-80"
                : shortcutMode === "off"
                  ? "text-muted"
                  : "text-default"
            }`}
          >
            {shortcutMode === "off" ? <KeyboardOff className="h-4 w-4" /> : <Keyboard className="h-4 w-4" />}
          </button>
        )}

        <Gap />

        {/* One stable label. It always does the same thing - move on to the
            voice step with the screenshot attached - so it shouldn't rename
            itself, and least of all to "Skip": Cancel is already the way out,
            so a second escape hatch wearing the primary button's colour just
            competed with it. Marking up being optional is the hint's job. */}
        <button
          type="button"
          disabled={doneDisabled}
          onClick={onDone}
          className="flex h-9 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center gap-1.5 rounded-xl bg-brand px-4 text-sm font-bold text-on-brand shadow-button focus-ring hover:bg-brand-hover active:bg-brand-hover disabled:cursor-not-allowed disabled:bg-interactive disabled:text-muted disabled:shadow-none disabled:hover:bg-interactive disabled:active:bg-interactive"
        >
          {m.next}
        </button>
      </div>
    </div>
  );
}

/** Space between groups of controls, where a rule used to be. */
const Gap = () => <span aria-hidden="true" className="w-2 shrink-0 max-[32rem]:hidden" />;

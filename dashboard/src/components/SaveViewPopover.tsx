import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import type { SavedViewVisibility, Team } from "@tellfix/shared";

import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Select } from "./ui/select";

export interface SaveViewFormValues {
  name: string;
  visibility: SavedViewVisibility;
  pinned: boolean;
  teamId?: string;
}

export interface SaveViewPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (values: SaveViewFormValues) => Promise<void>;
  title?: string;
  submitLabel?: string;
  defaultName?: string;
  defaultVisibility?: SavedViewVisibility;
  defaultPinned?: boolean;
  isAllProjects?: boolean;
  teams?: Team[];
  trigger?: React.ReactNode;
}

function SaveViewForm({
  onClose,
  onSave,
  title,
  submitLabel,
  defaultName,
  defaultVisibility,
  defaultPinned,
  isAllProjects,
  teams,
}: {
  onClose: () => void;
  onSave: (values: SaveViewFormValues) => Promise<void>;
  title: string;
  submitLabel: string;
  defaultName: string;
  defaultVisibility: SavedViewVisibility;
  defaultPinned: boolean;
  isAllProjects: boolean;
  teams: Team[];
}) {
  const nameId = useId();
  const teamSelectId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(defaultName);
  const [visibility, setVisibility] = useState<SavedViewVisibility>(defaultVisibility);
  const [pinned, setPinned] = useState(defaultPinned);
  const [teamId, setTeamId] = useState<string>(() => teams[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);

  const trimmedName = name.trim();
  const showTeamPicker = isAllProjects && visibility === "team" && teams.length > 1;
  const teamOptions = teams.map((t) => ({ value: t.id, label: t.name }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedName || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        name: trimmedName,
        visibility,
        pinned,
        ...(isAllProjects && visibility === "team" && teamId ? { teamId } : {}),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save view");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-bold text-emphasis">{title}</h2>
        <button
          type="button"
          aria-label="Close save view popover"
          onClick={onClose}
          className="rounded p-0.5 text-muted hover:bg-interactive-hover hover:text-emphasis focus-ring"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-xs text-muted">
            Name
          </label>
          <Input
            ref={inputRef}
            id={nameId}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Critical crashes"
            maxLength={80}
            className="h-8 text-sm"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Visibility</span>
          <div
            role="group"
            aria-label="View visibility"
            className="grid grid-cols-2 gap-1 rounded-lg border border-default bg-background p-0.5"
          >
            {(["personal", "team"] as const).map((option) => {
              const active = visibility === option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setVisibility(option)}
                  className={cn(
                    "rounded-md py-1 text-xs focus-ring",
                    active ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis",
                  )}
                >
                  {option === "personal" ? "Personal" : "Team"}
                </button>
              );
            })}
          </div>
        </div>

        {showTeamPicker && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={teamSelectId} className="text-xs text-muted">
              Team
            </label>
            <Select
              id={teamSelectId}
              value={teamId}
              onValueChange={setTeamId}
              options={teamOptions}
              className="h-8 rounded-lg border border-default bg-background px-2 text-xs text-emphasis"
            />
          </div>
        )}

        <div className="flex items-center justify-between py-0.5">
          <span className="text-xs text-default">Pin to sidebar</span>
          <button
            type="button"
            role="switch"
            aria-checked={pinned}
            aria-label="Pin to sidebar"
            onClick={() => setPinned((prev) => !prev)}
            className={cn(
              "flex h-5 w-9 items-center rounded-full p-0.5 focus-ring",
              pinned ? "justify-end bg-brand" : "justify-start bg-interactive-hover",
            )}
          >
            <span className={cn("block size-4 rounded-full", pinned ? "bg-background" : "bg-muted")} />
          </button>
        </div>

        {error && (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!trimmedName || busy}>
            {busy ? "Saving…" : submitLabel}
          </Button>
        </div>
      </form>
    </>
  );
}

/**
 * Anchored popover for saving the current Reports filter state as a named
 * Personal or Team view with an optional Pin to sidebar toggle.
 */
export function SaveViewPopover({
  open,
  onOpenChange,
  onSave,
  title = "Save view",
  submitLabel = "Save",
  defaultName = "",
  defaultVisibility = "personal",
  defaultPinned = true,
  isAllProjects = false,
  teams = [],
  trigger,
}: SaveViewPopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <Button type="button" size="sm" className="h-7 px-2.5 text-xs">
            Save view
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-72 p-4">
        {open && (
          <SaveViewForm
            onClose={() => onOpenChange(false)}
            onSave={onSave}
            title={title}
            submitLabel={submitLabel}
            defaultName={defaultName}
            defaultVisibility={defaultVisibility}
            defaultPinned={defaultPinned}
            isAllProjects={isAllProjects}
            teams={teams}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

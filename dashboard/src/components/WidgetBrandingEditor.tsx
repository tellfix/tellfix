import type { Project } from "@tellfix/shared";
import { useState } from "react";
import { api, isAuthRedirect } from "../lib/api";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { Button } from "./ui/button";
import { FormField } from "./ui/form-field";
import { Input } from "./ui/input";
import { StatusBanner } from "./ui/status-banner";

export function WidgetBrandingEditor({
  project,
  admin,
  onChange,
}: {
  project: Project;
  admin: boolean;
  onChange: (changed: ProjectChange) => void;
}) {
  const [brand, setBrand] = useState(project.widgetBrand ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const custom = project.widgetBranding === "white-label";
  const showBrandInput = custom && brand !== null;
  const value = brand === null ? null : brand.trim();

  async function save() {
    setSaving(true);
    setError(undefined);
    try {
      const updated = await api.updateProject(project.id, { widgetBrand: value });
      setBrand(updated.widgetBrand ?? null);
      onChange(savedFields(updated, { widgetBrand: value }));
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl bg-elevated p-5 text-sm text-default">
      {project.widgetBranding === "powered-by" ? (
        <p>Your plan includes the “Powered by Tellfix” link. Team lets you remove it.</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={brand === null}
              disabled={!admin || saving}
              onChange={(event) => {
                setBrand(event.target.checked ? null : (project.widgetBrand ?? ""));
                setError(undefined);
              }}
            />
            Show “Powered by Tellfix”
          </label>
          {showBrandInput && (
            <FormField label="Brand name" hint="Leave blank to hide the footer." error={error ?? null}>
              {(control) => (
                <Input
                  {...control}
                  className="mt-1"
                  value={brand}
                  maxLength={60}
                  disabled={!admin || saving}
                  onChange={(event) => {
                    setBrand(event.target.value);
                    setError(undefined);
                  }}
                />
              )}
            </FormField>
          )}
          {admin ? (
            <Button type="submit" disabled={saving || value === (project.widgetBrand ?? null)}>
              {saving ? "Saving…" : "Save branding"}
            </Button>
          ) : (
            <p className="text-xs text-muted">Team admins can change the footer.</p>
          )}
          {!showBrandInput && error && <StatusBanner className="text-xs">{error}</StatusBanner>}
        </form>
      )}
    </div>
  );
}

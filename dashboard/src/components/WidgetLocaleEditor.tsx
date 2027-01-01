import { useId, useState } from "react";
import type { Project, WidgetCopyOverrides, WidgetLocaleSetting } from "@tellfix/shared";
import { Check, Lightbulb, MessageSquare, Monitor, Video, X } from "lucide-react";

import { api } from "../lib/api";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { saveLabel, useSaveFeedback } from "../lib/use-save-feedback";
import {
  normalizeWidgetCopy,
  resolvePreviewLocale,
  WIDGET_COPY_FIELDS,
  WIDGET_LOCALE_OPTIONS,
  WIDGET_PREVIEW_STRINGS,
  widgetCopyEqual,
} from "../lib/widget-locales";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

export function WidgetLocaleEditor({
  project,
  admin,
  onChange,
}: {
  project: Project;
  admin: boolean;
  onChange: (changed: ProjectChange) => void;
}) {
  const savedLocale: WidgetLocaleSetting = project.widgetLocale ?? "en";
  const savedCopy = normalizeWidgetCopy(project.widgetCopy);

  const [locale, setLocale] = useState<WidgetLocaleSetting>(savedLocale);
  const [copy, setCopy] = useState<WidgetCopyOverrides>(savedCopy);
  const feedback = useSaveFeedback();
  const baseId = useId();

  const normalizedDraft = normalizeWidgetCopy(copy);
  const dirty = locale !== savedLocale || !widgetCopyEqual(normalizedDraft, savedCopy);
  const hasCustomSettings = locale !== "en" || Object.keys(normalizedDraft).length > 0;

  const activeLocale = resolvePreviewLocale(locale);
  const defaults = WIDGET_PREVIEW_STRINGS[activeLocale];
  const resolvedPanelTitle = normalizedDraft.panelTitle || defaults.panelTitle;
  const resolvedScreenshotLabel = normalizedDraft.screenshotLabel || defaults.screenshotLabel;
  const resolvedSubmitLabel = normalizedDraft.submitLabel || defaults.submitLabel;
  const resolvedConfirmation = normalizedDraft.confirmationMessage || defaults.confirmationMessage;

  const footerText =
    project.widgetBrand === undefined || project.widgetBrand === null ? defaults.poweredBy : project.widgetBrand.trim();

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!admin || feedback.pending || !dirty) return;
    await feedback.run(async () => {
      const updated = await api.updateProject(project.id, {
        widgetLocale: locale,
        widgetCopy: normalizedDraft,
      });
      const nextLocale: WidgetLocaleSetting = updated.widgetLocale ?? locale;
      const nextCopy = normalizeWidgetCopy(updated.widgetCopy ?? normalizedDraft);
      setLocale(nextLocale);
      setCopy(nextCopy);
      onChange(savedFields(updated, { widgetLocale: nextLocale, widgetCopy: nextCopy }));
    }, "Saved");
  }

  function resetToDefaults() {
    setLocale("en");
    setCopy({});
    feedback.clear();
  }

  return (
    <div className="rounded-xl bg-elevated p-5 text-sm text-default">
      <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_17.5rem]">
        <form onSubmit={save} className="space-y-4">
          <div>
            <label htmlFor={`${baseId}-locale`} className="mb-1.5 block text-xs text-default">
              Language
            </label>
            <Select
              id={`${baseId}-locale`}
              value={locale}
              disabled={!admin || feedback.pending}
              onValueChange={(value) => {
                setLocale(value as WidgetLocaleSetting);
                feedback.clear();
              }}
              options={WIDGET_LOCALE_OPTIONS}
              className="w-full rounded-lg border border-interactive bg-background px-3 py-2 text-sm text-emphasis"
            />
            <p className="mt-1.5 text-xs text-muted">
              Auto-detect follows the page&apos;s language, then the visitor&apos;s browser. Or lock one language for
              everyone.
            </p>
          </div>

          <div className="space-y-3">
            {WIDGET_COPY_FIELDS.map((field) => {
              const inputId = `${baseId}-${field.key}`;
              return (
                <div key={field.key}>
                  <label htmlFor={inputId} className="mb-1 block text-xs text-default">
                    {field.label}
                  </label>
                  <Input
                    id={inputId}
                    value={copy[field.key] ?? ""}
                    maxLength={field.maxLength}
                    disabled={!admin || feedback.pending}
                    placeholder={defaults[field.key]}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setCopy((prev) => ({ ...prev, [field.key]: nextValue }));
                      feedback.clear();
                    }}
                  />
                </div>
              );
            })}
          </div>

          {admin ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={feedback.pending || !hasCustomSettings}
                onClick={resetToDefaults}
                className="px-2 text-muted hover:text-emphasis"
              >
                Reset to defaults
              </Button>
              <Button type="submit" disabled={feedback.pending || !dirty}>
                {saveLabel(feedback, "Save language & copy")}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">Team admins can change widget language and copy.</p>
          )}

          {feedback.error && <StatusBanner className="text-xs">{feedback.error}</StatusBanner>}
        </form>

        <div aria-label="Widget preview" className="flex flex-col rounded-xl bg-background p-3.5">
          <div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted">
            <span>Live preview</span>
            <span className="font-mono text-xs">{locale === "auto" ? `auto · ${activeLocale}` : activeLocale}</span>
          </div>

          <div className="rounded-xl bg-elevated p-3.5 shadow-lg">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <p className="truncate text-sm font-bold text-emphasis" title={resolvedPanelTitle}>
                {resolvedPanelTitle}
              </p>
              <X aria-hidden className="size-3.5 shrink-0 text-muted" />
            </div>

            <div className="space-y-1.5">
              <PreviewRow
                icon={<Monitor aria-hidden className="size-3.5 shrink-0 text-muted" />}
                title={resolvedScreenshotLabel}
                description={defaults.screenshotDescription}
              />
              <PreviewRow
                icon={<Video aria-hidden className="size-3.5 shrink-0 text-muted" />}
                title={defaults.recordLabel}
                description={defaults.recordDescription}
              />
              <PreviewRow
                icon={<MessageSquare aria-hidden className="size-3.5 shrink-0 text-muted" />}
                title={defaults.commentLabel}
                description={defaults.commentDescription}
              />
              <PreviewRow
                icon={<Lightbulb aria-hidden className="size-3.5 shrink-0 text-muted" />}
                title={defaults.featureLabel}
                description={defaults.featureDescription}
              />
            </div>

            {footerText && <div className="mt-3 text-center text-xs text-muted">{footerText}</div>}
          </div>

          <div className="mt-3 space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">Submit button</span>
              <span
                title={resolvedSubmitLabel}
                className="max-w-[10rem] truncate rounded-md bg-brand px-2.5 py-1 text-xs font-bold text-on-brand"
              >
                {resolvedSubmitLabel}
              </span>
            </div>
            <div className="flex items-start gap-1.5 rounded-lg bg-elevated px-2.5 py-2 text-xs text-default">
              <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-emphasis" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{resolvedConfirmation}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function PreviewRow({ icon, title, description }: { icon: React.ReactNode; title: string; description: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg bg-background px-2.5 py-2">
      <span className="mt-0.5">{icon}</span>
      <div className="min-w-0">
        <p className="truncate text-xs font-bold text-emphasis" title={title}>
          {title}
        </p>
        <p className="truncate text-xs text-muted" title={description}>
          {description}
        </p>
      </div>
    </div>
  );
}

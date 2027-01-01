import { useState } from "react";

import { FormField } from "./ui/form-field";
import { api } from "../lib/api";
import { sentryOrgFrom } from "../lib/sentry";
import { saveLabel, useSaveFeedback } from "../lib/use-save-feedback";

/** The project's Sentry organization, for links from a report to the Sentry
 *  error, replay and trace the page had. Empty clears it. */
export function SentryOrgEditor({
  projectId,
  sentryOrg,
  onChange,
}: {
  projectId: string;
  sentryOrg: string | undefined;
  onChange: (next: string | undefined) => void;
}) {
  const [input, setInput] = useState(sentryOrg ?? "");
  const feedback = useSaveFeedback();
  const unchanged = input.trim().toLowerCase() === (sentryOrg ?? "");

  async function save() {
    if (feedback.pending || unchanged) return;
    const slug = sentryOrgFrom(input);
    if (slug === null) {
      feedback.fail("Enter the part before .sentry.io in your Sentry address, like acme in acme.sentry.io");
      return;
    }
    await feedback.run(async () => {
      const updated = await api.updateProject(projectId, { sentryOrg: slug || null });
      setInput(updated.sentryOrg ?? "");
      onChange(updated.sentryOrg);
    }, "Saved");
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <FormField
        label="Sentry organization"
        hideLabel
        error={feedback.error}
        errorClassName="mt-2.5 text-xs text-error"
      >
        {(control) => (
          <div className="flex items-center gap-2">
            <input
              {...control}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                feedback.clear();
              }}
              placeholder="acme"
              readOnly={feedback.pending}
              className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 text-sm text-emphasis placeholder:text-muted focus-ring aria-invalid:border-error sm:w-56 sm:flex-none"
            />
            <span className="hidden text-sm text-muted sm:inline">.sentry.io</span>
            <button
              type="submit"
              aria-disabled={feedback.pending || unchanged}
              className="ml-auto flex h-8 items-center rounded-md border border-interactive px-3 text-sm text-default focus-ring hover:bg-interactive-hover hover:text-emphasis aria-disabled:pointer-events-none aria-disabled:border-default aria-disabled:bg-elevated aria-disabled:text-muted aria-disabled:opacity-60"
            >
              {saveLabel(feedback)}
            </button>
          </div>
        )}
      </FormField>
    </form>
  );
}

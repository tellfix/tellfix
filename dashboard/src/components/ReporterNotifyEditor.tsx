import { useState } from "react";
import type { ReporterNotify } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { Checkbox } from "./DestinationControls";
import { Button } from "./ui/button";

/** The backend's limit (REPORTER_MESSAGE_MAX). */
const MESSAGE_MAX = 1000;
const DEFAULT_MESSAGE = "Thanks for reporting it. The team has fixed it.";

/** Telling reporters their bug was fixed: by email, in the widget, and in
 *  whose words. Each checkbox saves as it changes; the message on Save. */
export function ReporterNotifyEditor({
  projectId,
  notify,
  onChange,
}: {
  projectId: string;
  notify: ReporterNotify;
  onChange: (next: ReporterNotify) => void;
}) {
  const [message, setMessage] = useState(notify.message ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = message.trim() !== (notify.message ?? "");

  async function save(next: ReporterNotify) {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProject(projectId, { reporterNotify: next });
      onChange(updated.reporterNotify);
      setMessage(updated.reporterNotify.message ?? "");
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <Checkbox
        checked={notify.email}
        disabled={saving}
        onChange={(email) => void save({ ...notify, email })}
      >
        Email the reporter, when the report has their address
      </Checkbox>
      <Checkbox
        checked={notify.widget}
        disabled={saving}
        onChange={(widget) => void save({ ...notify, widget })}
      >
        Show "Fixed since you reported it" in the widget on their next visit
      </Checkbox>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save({ ...notify, message: message.trim() || null });
        }}
      >
        <label className="block text-xs text-muted" htmlFor={`notify-message-${projectId}`}>
          Message
        </label>
        <textarea
          id={`notify-message-${projectId}`}
          value={message}
          maxLength={MESSAGE_MAX}
          rows={3}
          placeholder={DEFAULT_MESSAGE}
          disabled={saving}
          onChange={(e) => {
            setMessage(e.target.value);
            setError(null);
          }}
          className="mt-1.5 block w-full resize-y rounded-md border border-interactive px-3 py-2 text-sm text-emphasis placeholder:text-muted outline-none focus-visible:ring-[3px] focus-visible:ring-focus disabled:opacity-50"
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <span className="text-xs text-muted">Every email ends with an unsubscribe link.</span>
          <Button type="submit" variant="outline" size="sm" disabled={saving || !dirty}>
            Save message
          </Button>
        </div>
      </form>
      {error && <p className="text-xs text-error">{error}</p>}
    </div>
  );
}

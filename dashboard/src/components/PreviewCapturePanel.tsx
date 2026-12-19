import { Bug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Transport } from "@tellfix/core";
import type { Issue } from "@tellfix/shared";
import type { WidgetHandle } from "@tellfix/widget";

import { api, isAuthRedirect } from "../lib/api";
import { Button } from "./ui/button";

interface PreviewCapturePanelProps {
  projectId: string;
  projectName: string;
  onSampleCreated: (issue: Issue) => void;
}

/** A widget transport that sends nothing anywhere: the preview's reports
 *  never reach the project, its inbox or its trackers. */
function createLocalPreviewTransport(): Transport {
  return {
    async send() {
      return { id: "preview-local" };
    },
    async access() {
      return { show: true, review: "none" };
    },
  };
}

/** Interactive preview card in the empty inbox: lets teams launch a local
 *  @tellfix/widget session with a transport that sends nothing, or create a
 *  realistic sample report in the inbox. */
export function PreviewCapturePanel({
  projectId,
  projectName,
  onSampleCreated,
}: PreviewCapturePanelProps) {
  const handleRef = useRef<WidgetHandle | null>(null);
  // Cleared on unmount, so a widget that finishes loading after it doesn't mount.
  const mountedRef = useRef(true);
  const [sendingSample, setSendingSample] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      handleRef.current?.destroy();
      handleRef.current = null;
    };
  }, []);

  /** Opens a fresh widget each time: the widget can be closed from its own
   *  controls, which this panel doesn't hear about. Loaded on first use, so
   *  the inbox doesn't carry the widget for everyone. */
  async function openPreview() {
    setError(null);
    try {
      const { mount } = await import("@tellfix/widget");
      if (!mountedRef.current) return;
      handleRef.current?.destroy();
      const handle = mount({
        transport: createLocalPreviewTransport(),
        trigger: "manual",
        theme: "system",
        caption: `Local preview for ${projectName} (no network upload)`,
      });
      handleRef.current = handle;
      handle.open();
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
    }
  }

  async function handleSendSample() {
    if (sendingSample) return;
    setSendingSample(true);
    setError(null);
    try {
      const created = await api.createSampleReport(projectId);
      onSampleCreated(created);
    } catch (e) {
      if (!isAuthRedirect(e)) {
        setError((e as Error).message);
      }
    } finally {
      setSendingSample(false);
    }
  }

  return (
    <section aria-label="Preview capture" className="flex flex-col gap-4 rounded-xl bg-elevated p-5">
      <h2 className="text-sm font-bold text-emphasis">Preview capture</h2>

      <div className="flex h-56 flex-col justify-between overflow-hidden rounded-lg bg-background p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-interactive-hover" />
            <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-interactive-hover" />
            <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-interactive-hover" />
          </div>
          <span aria-hidden className="h-3 w-28 rounded bg-elevated" />
        </div>

        <div className="my-auto flex flex-col gap-2">
          <span aria-hidden className="h-4 w-3/4 rounded bg-elevated" />
          <span aria-hidden className="h-2.5 w-1/2 rounded bg-elevated" />
          <div className="grid grid-cols-2 gap-2 pt-2">
            <span aria-hidden className="h-14 rounded-lg bg-elevated" />
            <span aria-hidden className="h-14 rounded-lg bg-elevated" />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            aria-label="Open widget preview"
            onClick={() => void openPreview()}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-brand text-on-brand hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus"
          >
            <Bug aria-hidden className="h-4 w-4" />
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <Button type="button" className="w-full" onClick={() => void openPreview()}>
          Try widget preview
        </Button>
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          onClick={() => void handleSendSample()}
          disabled={sendingSample}
        >
          {sendingSample ? "Sending sample report..." : "Send sample report"}
        </Button>
      </div>
    </section>
  );
}

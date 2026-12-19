import { Bug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Transport } from "@tellfix/core";
import type { Issue } from "@tellfix/shared";
import { mount, type WidgetHandle } from "@tellfix/widget";

import { api, isAuthRedirect } from "../lib/api";
import { Button } from "./ui/button";

interface PreviewCapturePanelProps {
  projectId: string;
  projectName: string;
  onSampleCreated: (issue: Issue) => void;
}

/** Creates a local-only widget transport that performs no network requests. */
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
 *  @tellfix/widget session with a mock transport or create a realistic sample
 *  report in the inbox. */
export function PreviewCapturePanel({
  projectId,
  projectName,
  onSampleCreated,
}: PreviewCapturePanelProps) {
  const handleRef = useRef<WidgetHandle | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sendingSample, setSendingSample] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => () => {
      handleRef.current?.destroy();
      handleRef.current = null;
    },
    [],
  );

  function togglePreview() {
    setError(null);
    if (handleRef.current) {
      handleRef.current.destroy();
      handleRef.current = null;
      setPreviewOpen(false);
      return;
    }
    const handle = mount({
      transport: createLocalPreviewTransport(),
      trigger: "manual",
      theme: "system",
      caption: `Local preview for ${projectName} (no network upload)`,
    });
    handleRef.current = handle;
    handle.open();
    setPreviewOpen(true);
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
            onClick={togglePreview}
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
        <Button type="button" className="w-full" onClick={togglePreview}>
          {previewOpen ? "Close widget preview" : "Try widget preview"}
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

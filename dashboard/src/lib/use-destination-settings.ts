import { useState, type ComponentProps, type ReactNode } from "react";
import type { DestinationInputs, ProjectDestination } from "@tellfix/shared";

import type { DestinationSettingsFooter } from "../components/DestinationControls";
import { api } from "./api";
import { stopSendingConfirmationText } from "./integrations";
import { useDestinationAction, type DestinationAction } from "./use-destination-action";
import type { InstallProvider } from "./use-install-card";

type FooterProps = ComponentProps<typeof DestinationSettingsFooter>;

export interface UseDestinationSettingsOptions<P extends InstallProvider> {
  provider: P;
  projectId: string;
  projectName: string;
  teamName: string;
  connectionId: string;
  destination: Extract<ProjectDestination, { provider: P }> | null;
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
  /** When provided, delegates save/test/stop to the card shell's runner (e.g. GitHub). */
  run?: (kind: DestinationAction, action: () => Promise<unknown>) => Promise<void>;
  ready: boolean;
  draftKey: string;
  enabled?: boolean;
  loadError?: string | null;
  flush?: boolean;
  leading?: ReactNode;
  createLabel: string;
  testLinkPrefix?: string;
  testLinkText: string | ((externalId: string) => string);
  testLinkSuffix?: string;
}

/** Shared save, test, stop, and footer wiring for OAuth destination settings forms. */
export function useDestinationSettings<P extends InstallProvider>({
  provider,
  projectId,
  projectName,
  teamName,
  connectionId,
  destination,
  pending,
  setPending,
  confirmingStop,
  onRequestStop,
  onCancelStop,
  onChanged,
  run: externalRun,
  ready,
  draftKey,
  enabled = true,
  loadError = null,
  flush,
  leading,
  createLabel,
  testLinkPrefix,
  testLinkText,
  testLinkSuffix,
}: UseDestinationSettingsOptions<P>): {
  busy: boolean;
  save: (config: DestinationInputs[P]) => void;
  footerProps: FooterProps;
} {
  const action = useDestinationAction({ pending, setPending });
  const busy = action.busy;
  // The test report, with the form as it stood when sent: once the form is
  // edited, the confirmation link no longer describes what Save would do.
  const [sent, setSent] = useState<{ externalId: string; url: string; draft: string } | null>(null);

  function save(config: DestinationInputs[P]) {
    if (externalRun) {
      setSent(null);
      void externalRun("save", () => api.saveDestination(projectId, provider, { connectionId, config, enabled }));
      return;
    }
    void action.run("save", async () => {
      setSent(null);
      await api.saveDestination(projectId, provider, { connectionId, config, enabled });
      onChanged();
    });
  }

  function onTest() {
    const runner = externalRun ?? action.run;
    void runner("test", async () => {
      setSent(null);
      const result = await api.testDestination(projectId, provider);
      setSent({ externalId: result.externalId, url: result.url, draft: draftKey });
    });
  }

  function onConfirmStop() {
    if (externalRun) {
      setSent(null);
      void externalRun("stop", () => api.deleteDestination(projectId, provider));
      return;
    }
    void action.run("stop", async () => {
      setSent(null);
      await api.deleteDestination(projectId, provider);
      onCancelStop();
      onChanged();
    });
  }

  const resolvedTestLinkText =
    typeof testLinkText === "function" ? (sent ? testLinkText(sent.externalId) : "") : testLinkText;

  const footerProps: FooterProps = {
    ...(flush !== undefined && { flush }),
    ...(leading !== undefined && { leading }),
    saved: Boolean(destination),
    ready,
    busy,
    pending,
    createLabel,
    onTest,
    confirmingStop,
    stopMessage: stopSendingConfirmationText({ projectName, teamName, provider }),
    onRequestStop,
    onConfirmStop,
    onCancelStop,
    error: externalRun ? loadError : (action.error ?? loadError),
    sent,
    draftKey,
    ...(testLinkPrefix !== undefined && { testLinkPrefix }),
    testLinkText: resolvedTestLinkText,
    ...(testLinkSuffix !== undefined && { testLinkSuffix }),
  };

  return { busy, save, footerProps };
}

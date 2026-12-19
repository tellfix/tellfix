// A feedback flow of the app's own, from the package's other entries: the
// engine from /core, and our screens from /ui and /markup, one at a time.
import { useState } from "react";
import { tellfixTransport, type Draft } from "@tellfix/web/core";
import { DraftMarkup, TellfixShadow, createShadowHost } from "@tellfix/web/markup";
import { TellfixProvider, useDraft, useTellfixEngine } from "@tellfix/web/react";
import { Composer, Launcher, Result } from "@tellfix/web/ui";

const transport = tellfixTransport({ projectKey: "pk_your_project_key", endpoint: "https://app.tellfix.app/ingest" });
const user = { id: "u-1", email: "ana@custom-ui.example", name: "Ana Lima" };
const corner = "bottom-right";

export function Feedback() {
  return (
    <TellfixProvider transport={transport} identity={user}>
      <Flow />
    </TellfixProvider>
  );
}

function Flow() {
  const tellfix = useTellfixEngine();
  // before the draft, which leaves this element out of its screenshot
  const [host] = useState(createShadowHost);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [step, setStep] = useState<"markup" | "compose" | "loading" | "success" | "error">("markup");

  const begin = () => {
    if (!tellfix) return;
    setDraft(tellfix.draft({ exclude: host.element }));
    setStep("markup");
  };
  const end = () => {
    draft?.cancel();
    setDraft(null);
  };
  const send = (text: string, audio: Blob | null) => {
    setStep("loading");
    draft?.submit({ text, audio }).then(
      () => setStep("success"),
      () => setStep("error"),
    );
  };

  return (
    <main>
      <h1>Custom UI</h1>
      <button onClick={begin}>Report a bug</button>
      <TellfixShadow host={host}>
        {!draft && <Launcher position={corner} onClick={begin} />}
        {draft && step === "markup" && <DraftMarkup draft={draft} onDone={() => setStep("compose")} onCancel={end} />}
        {draft && step === "compose" && <Compose draft={draft} onSubmit={send} onCancel={end} />}
        {draft && step !== "markup" && step !== "compose" && (
          <Result kind={step} position={corner} onClose={end} onRetry={() => setStep("compose")} />
        )}
      </TellfixShadow>
    </main>
  );
}

function Compose({ draft, ...on }: { draft: Draft; onSubmit: (text: string, audio: Blob | null) => void; onCancel: () => void }) {
  const { screenshotUrl, screenshotPending, screenshotFailed } = useDraft(draft);
  return (
    <Composer
      screenshotUrl={screenshotUrl ?? undefined}
      capturePending={screenshotPending}
      captureFailed={screenshotFailed}
      position={corner}
      {...on}
    />
  );
}

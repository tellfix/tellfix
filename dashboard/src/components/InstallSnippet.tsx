import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import { track } from "../lib/analytics";
import { API_URL } from "../lib/authConfig";
import { EARLY_SNIPPET_HASH, EARLY_TAG, installTabs, type InstallPlatform } from "../lib/snippet";
import { CopyButton } from "./CopyButton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

/** The install code, presented as a small code editor pane with a copy
 *  action. With more than the web to choose from, it asks where Tellfix goes
 *  first: one tab per platform whose SDK has shipped. On the web, under it,
 *  folded away, is the optional <head> snippet that keeps errors from before
 *  the widget loads. */
export function InstallSnippet({ projectKey, projectId }: { projectKey: string; projectId?: string }) {
  const endpoint = `${API_URL}/ingest`;
  const tabs = installTabs(undefined, endpoint);
  const [picked, setPicked] = useState<InstallPlatform>("web");
  const tab = tabs.find((t) => t.platform === picked) ?? tabs[0];
  if (!tab) return null;

  if (tabs.length <= 1) {
    return (
      <div>
        <InstallPanel tab={tab} projectKey={projectKey} endpoint={endpoint} projectId={projectId} />
      </div>
    );
  }

  return (
    <Tabs value={tab.platform} onValueChange={(value) => setPicked(value as InstallPlatform)}>
      <TabsList aria-label="Choose an install channel" className="mb-2">
        {tabs.map((t) => (
          <TabsTrigger key={t.platform} value={t.platform}>
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((t) => (
        <TabsContent key={t.platform} value={t.platform}>
          <InstallPanel tab={t} projectKey={projectKey} endpoint={endpoint} projectId={projectId} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

function InstallPanel({
  tab,
  projectKey,
  endpoint,
  projectId,
}: {
  tab: ReturnType<typeof installTabs>[number];
  projectKey: string;
  endpoint: string;
  projectId?: string;
}) {
  const code = tab.code(projectKey, endpoint, projectId);
  return (
    <>
      <CodePane file={tab.file} code={code}>
        <CopyButton
          text={code}
          label={tab.copyLabel ?? "Copy snippet"}
          onCopied={() => track("install_snippet_copied", { platform: tab.platform })}
        />
      </CodePane>
      {tab.platform === "web" && (
        <details className="group mt-3 text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-muted hover:text-emphasis [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="h-3.5 w-3.5 group-open:rotate-90" />
            Optional: errors from before the widget loads
          </summary>
          <div className="mt-2 space-y-2">
            <p className="text-muted">
              Reports carry console errors from when the widget's script runs. To include earlier ones, such as an app
              that fails while it starts, paste this as the first thing in <code>&lt;head&gt;</code>. It keeps up to 50
              errors until the widget loads, and the page still logs them as before.
            </p>
            <CodePane file="<head>" code={EARLY_TAG}>
              <CopyButton text={EARLY_TAG} label="Copy" />
            </CodePane>
            <p className="text-muted">
              If your Content Security Policy blocks inline scripts, add{" "}
              <code className="break-all">{EARLY_SNIPPET_HASH}</code> to <code>script-src</code> (it matches only the
              snippet pasted unchanged), or give the script your nonce.
            </p>
          </div>
        </details>
      )}
    </>
  );
}

function CodePane({ file, code, children }: { file: string; code: string; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl bg-elevated">
      <div className="flex items-center justify-between px-3 pt-2">
        <span className="text-xs text-muted">{file}</span>
        {children}
      </div>
      <code className="block overflow-x-auto whitespace-pre-wrap break-all p-3 text-xs leading-relaxed text-default">
        {code}
      </code>
    </div>
  );
}

import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useSession } from "@hono/auth-js/react";
import type { McpConnectRequest } from "@tellfix/shared";

import { ConsentActions, ConsentMessage, ConsentRow, ConsentShell } from "../components/ConsentPage";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { ApiError, api, isAuthRedirect } from "../lib/api";

type State =
  | { kind: "loading" }
  | { kind: "ready"; request: McpConnectRequest }
  | { kind: "gone" }
  | { kind: "failed"; message: string }
  | { kind: "leaving"; decision: "approve" | "deny" };

/** `/connect` - where an MCP client (Claude, ChatGPT, Cursor, VS Code...)
 *  sends its person to give it access, by way of /api/oauth/authorize. See
 *  what is asking and answer; either way the browser goes back to the
 *  client. Nothing is granted until Approve is pressed, whatever the link. */
export function Connect() {
  const [params] = useSearchParams();
  const request = params.get("request");

  return (
    <ConsentShell>
      {request ? (
        <Answer key={request} request={request} />
      ) : (
        <ConsentMessage title="Nothing to connect">
          This page opens from an app connecting to Tellfix. Start again from that app.
        </ConsentMessage>
      )}
    </ConsentShell>
  );
}

function Answer({ request }: { request: string }) {
  const { data: session } = useSession();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getMcpConnect(request)
      .then((asked) => {
        if (!cancelled) setState({ kind: "ready", request: asked });
      })
      .catch((e: unknown) => {
        if (cancelled || isAuthRedirect(e)) return;
        if (e instanceof ApiError && e.status === 404) setState({ kind: "gone" });
        else setState({ kind: "failed", message: (e as Error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [request, attempt]);

  const retry = () => {
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  };

  async function answer(decision: "approve" | "deny") {
    setBusy(decision);
    setError(null);
    try {
      const { redirectTo } = await api.answerMcpConnect(request, decision);
      setState({ kind: "leaving", decision });
      window.location.assign(redirectTo);
    } catch (e) {
      if (isAuthRedirect(e)) return;
      if (e instanceof ApiError && e.status === 404) setState({ kind: "gone" });
      else setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (state.kind === "loading") return <Loading />;

  if (state.kind === "gone") {
    return (
      <ConsentMessage title="This request has expired">
        It was opened more than ten minutes ago, or the link was changed. Start connecting again from the app.
      </ConsentMessage>
    );
  }

  if (state.kind === "failed") {
    return (
      <ConsentMessage title="Couldn't check this request">
        <LoadError variant="section" message={`${state.message}.`} onRetry={retry} className="items-center" />
      </ConsentMessage>
    );
  }

  if (state.kind === "leaving") {
    return (
      <ConsentMessage title={state.decision === "approve" ? "Connected" : "Request denied"}>
        Taking you back to the app. If nothing happens, you can close this tab.
      </ConsentMessage>
    );
  }

  const asked = state.request;
  const me = session?.user?.email;

  return (
    <>
      <h1 className="text-lg font-bold tracking-tight text-emphasis">Connect {asked.clientName} to Tellfix?</h1>
      <p className="mt-2 text-sm text-muted">
        Approve only if you started this from the app yourself. The name is whatever the app chose to call itself.
      </p>

      <dl className="mt-8 rounded-xl bg-elevated py-1 text-left text-sm">
        <ConsentRow label="App">{asked.clientName}</ConsentRow>
        <ConsentRow label="Returns to">{asked.redirectTarget}</ConsentRow>
        {me && <ConsentRow label="Connects as">{me}</ConsentRow>}
      </dl>

      <p className="mt-4 text-left text-sm text-muted">
        It will be able to read and change your reports, and do everything else you can in Tellfix, in every team
        you belong to. It is disconnected after 90 days without use, or when you revoke it under API tokens.
      </p>

      <ConsentActions busy={busy} error={error} onAnswer={(decision) => void answer(decision)} />
    </>
  );
}

import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useSession } from "@hono/auth-js/react";
import type { DeviceGrant } from "@tellfix/shared";

import { ConsentActions, ConsentMessage, ConsentRow, ConsentShell } from "../components/ConsentPage";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Loading } from "../components/ui/loading";
import { StatusBanner } from "../components/ui/status-banner";
import { ApiError, api, isAuthRedirect } from "../lib/api";
import { fromBrowserExtension, shopifyStoreOf, typedUserCode, userCodeFrom } from "../lib/cli-login";
import { timeAgo } from "../lib/utils";

type State =
  | { kind: "loading" }
  | { kind: "ready"; grant: DeviceGrant }
  | { kind: "gone" }
  | { kind: "failed"; message: string };

/** `/cli` - where `tellfix login` sends its person: type the code the
 *  terminal shows (or arrive with it in `?code=`), see what is asking, and
 *  answer. Nothing is granted until Approve is pressed, whatever the link.
 *  The browser extension signs in the same way, and the page then speaks of
 *  it rather than of the CLI. */
export function CliLogin() {
  const [params, setParams] = useSearchParams();
  const code = userCodeFrom(params.get("code") ?? "");

  return (
    <ConsentShell>
      {code ? (
        <Answer key={code} code={code} onRetype={() => setParams({}, { replace: true })} />
      ) : (
        <CodeForm
          // a link whose code is not one says so, instead of an empty field
          mistyped={params.has("code")}
          onCode={(next) => setParams({ code: next }, { replace: true })}
        />
      )}
    </ConsentShell>
  );
}

function CodeForm({ mistyped, onCode }: { mistyped: boolean; onCode: (code: string) => void }) {
  const [value, setValue] = useState("");
  const code = userCodeFrom(value);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (code) onCode(code);
      }}
    >
      <h1 className="text-lg font-bold tracking-tight text-emphasis">Log in to the Tellfix CLI</h1>
      <p className="mt-2 text-sm text-muted">
        Type the code <code className="text-default">tellfix login</code> is showing in your terminal.
      </p>
      <Input
        value={value}
        onChange={(e) => setValue(typedUserCode(e.target.value))}
        placeholder="XXXX-XXXX"
        aria-label="Code from your terminal"
        autoFocus
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        className="mt-8 h-12 text-center text-lg tabular-nums tracking-[0.2em]"
      />
      {mistyped && !value && (
        <StatusBanner className="mt-3 text-sm">
          That link's code isn't one. Type the code from your terminal.
        </StatusBanner>
      )}
      <Button type="submit" className="mt-4 w-full" disabled={!code}>
        Continue
      </Button>
    </form>
  );
}

function Answer({ code, onRetype }: { code: string; onRetype: () => void }) {
  const { data: session } = useSession();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getCliLogin(code)
      .then((grant) => {
        if (!cancelled) setState({ kind: "ready", grant });
      })
      .catch((e: unknown) => {
        if (cancelled || isAuthRedirect(e)) return;
        if (e instanceof ApiError && e.status === 404) setState({ kind: "gone" });
        else setState({ kind: "failed", message: (e as Error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [code, attempt]);

  const retry = () => {
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  };

  async function answer(decision: "approve" | "deny") {
    setBusy(decision);
    setError(null);
    try {
      setState({ kind: "ready", grant: await api.answerCliLogin(code, decision) });
    } catch (e) {
      if (isAuthRedirect(e)) return;
      if (e instanceof ApiError && e.status === 404) setState({ kind: "gone" });
      else if (e instanceof ApiError && e.body.code === "already_answered") {
        // Answered in another tab, or by a second press: show how it ended.
        await api
          .getCliLogin(code)
          .then((grant) => setState({ kind: "ready", grant }))
          .catch(() => setState({ kind: "gone" }));
      } else setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (state.kind === "loading") return <Loading />;

  if (state.kind === "gone") {
    return (
      <ConsentMessage title="This code isn't waiting for an answer">
        <code className="text-default">{code}</code> was mistyped, already used, or older than ten minutes. Run{" "}
        <code className="text-default">tellfix login</code> again for a new one.
        <Button variant="secondary" className="mt-6 w-full" onClick={onRetype}>
          Type another code
        </Button>
      </ConsentMessage>
    );
  }

  if (state.kind === "failed") {
    return (
      <ConsentMessage title="Couldn't check this code">
        <p role="alert" className="text-sm text-error">
          {state.message}.
        </p>
        <div className="mt-6 flex flex-col gap-2">
          <Button type="button" variant="secondary" className="w-full" onClick={retry}>
            Try again
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={onRetype}>
            Type another code
          </Button>
        </div>
      </ConsentMessage>
    );
  }

  const { grant } = state;
  const extension = fromBrowserExtension(grant.clientName);
  const shop = shopifyStoreOf(grant.clientName);

  if (grant.status === "approved" && shop) {
    return (
      <ConsentMessage title="Your store is connected">
        Go back to the Tellfix app in your Shopify admin to choose a project; you can close this tab. To disconnect{" "}
        {shop} later, press Disconnect in the app, or{" "}
        <Link to="/account/tokens" className="text-emphasis underline underline-offset-4">
          revoke it under API tokens
        </Link>
        .
      </ConsentMessage>
    );
  }

  if (grant.status === "approved") {
    return (
      <ConsentMessage title={extension ? "You're signed in" : "You're logged in"}>
        {extension
          ? `${grant.clientName} is signed in. Go back to the page you're testing and click the Tellfix button; you can close this tab. To sign it out later, `
          : `${grant.clientName} now has access. Go back to your terminal; you can close this tab. To log it out later, `}
        <Link to="/account/tokens" className="text-emphasis underline underline-offset-4">
          revoke it under API tokens
        </Link>
        .
      </ConsentMessage>
    );
  }

  if (grant.status === "denied") {
    return (
      <ConsentMessage title={extension ? "Sign-in denied" : "Login denied"}>
        {grant.clientName} was not given access. You can close this tab.
      </ConsentMessage>
    );
  }

  const me = session?.user?.email;

  if (shop) {
    return (
      <>
        <h1 className="text-lg font-bold tracking-tight text-emphasis">Connect a Shopify store?</h1>
        <p className="mt-2 text-sm text-muted">
          Approve only if this is the code the Tellfix app is showing you in your own Shopify admin. Never approve a
          code someone sent you.
        </p>

        <p className="mt-8 text-2xl font-bold tabular-nums tracking-[0.2em] text-emphasis" aria-label="Code">
          {grant.userCode}
        </p>

        <dl className="mt-8 rounded-xl bg-elevated py-1 text-left text-sm">
          <ConsentRow label="Store">{shop}</ConsentRow>
          {grant.ip && <ConsentRow label="From">{grant.ip}</ConsentRow>}
          <ConsentRow label="Asked">{timeAgo(grant.createdAt)}</ConsentRow>
          {me && <ConsentRow label="Connects as">{me}</ConsentRow>}
        </dl>

        <p className="mt-4 text-left text-sm text-muted">
          Staff who can open the Tellfix app in that store will be able to see your projects&apos; names, make a
          project, and choose which one the store&apos;s reports go to. This link ends after 90 days in which no one
          opens the app; reports keep arriving either way.
        </p>

        <ConsentActions busy={busy} error={error} onAnswer={(decision) => void answer(decision)} />
      </>
    );
  }

  return (
    <>
      <h1 className="text-lg font-bold tracking-tight text-emphasis">
        {extension ? "Sign in to the Tellfix browser extension?" : "Log in to the Tellfix CLI?"}
      </h1>
      <p className="mt-2 text-sm text-muted">
        {extension
          ? "Approve only if you just clicked Sign in, in the Tellfix extension in this browser, and it shows this code. Never approve a code someone sent you. The extension name is whatever the program that asked chose to call itself."
          : "Approve only if this is the code in your own terminal. Never approve a code someone sent you. The device name is whatever the CLI that asked chose to call itself."}
      </p>

      <p className="mt-8 text-2xl font-bold tabular-nums tracking-[0.2em] text-emphasis" aria-label="Code">
        {grant.userCode}
      </p>

      <dl className="mt-8 rounded-xl bg-elevated py-1 text-left text-sm">
        <ConsentRow label={extension ? "Extension" : "Device"}>{grant.clientName}</ConsentRow>
        {grant.ip && <ConsentRow label="From">{grant.ip}</ConsentRow>}
        <ConsentRow label="Asked">{timeAgo(grant.createdAt)}</ConsentRow>
        {me && <ConsentRow label="Logs in as">{me}</ConsentRow>}
      </dl>

      <p className="mt-4 text-left text-sm text-muted">
        {extension
          ? "The extension will be able to do everything you can in Tellfix, in every team you belong to. It uses that to list your projects and send the reports you make, in your name. It signs out after 90 days without use."
          : "The CLI, and any coding agent you run it from, will be able to do everything you can in Tellfix, in every team you belong to. It logs out after 90 days without use."}
      </p>

      <ConsentActions busy={busy} error={error} onAnswer={(decision) => void answer(decision)} />
    </>
  );
}

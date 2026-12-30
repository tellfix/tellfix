import { useEffect, useId, useState } from "react";
import type { ApiToken, CreatedApiToken } from "@tellfix/shared";

import { useConfirm } from "../components/confirm-context";
import { CopyButton } from "../components/CopyButton";
import { SettingsListCard, SettingsPage, SettingsSection, StandaloneSettingsShell } from "../components/SettingsLayout";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { FormField } from "../components/ui/form-field";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { StatusBanner } from "../components/ui/status-banner";
import { api, isAuthRedirect } from "../lib/api";
import {
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  expiresInDays,
  expiryLabel,
  lastUsedLabel,
  tokenKindLabel,
  tokenExpired,
} from "../lib/tokens";
import { timeAgo } from "../lib/utils";

function NewToken({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState<string>(DEFAULT_EXPIRY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const errorId = useId();

  async function create(e: React.SubmitEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setCreated(await api.createToken(name.trim(), expiresInDays(expiry)));
      setName("");
      onCreated();
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      <form onSubmit={create} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <FormField
          label="Token name"
          labelClassName="mb-1 text-xs text-muted"
          invalid={Boolean(error)}
          describedBy={error ? errorId : undefined}
          className="min-w-0 flex-1"
        >
          {(control) => (
            <Input
              {...control}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              placeholder="What it's for - e.g. GitHub Actions"
              maxLength={100}
              disabled={busy}
              aria-label="Token name"
            />
          )}
        </FormField>
        <FormField label="Expires" labelClassName="mb-1 text-xs text-muted" describedBy={error ? errorId : undefined}>
          {(control, ids) => (
            <Select
              {...control}
              aria-labelledby={ids.labelId}
              value={expiry}
              onValueChange={(next) => {
                setExpiry(next);
                setError(null);
              }}
              disabled={busy}
              align="end"
              className="h-10 w-full rounded-lg border border-interactive px-3 text-sm text-emphasis sm:w-36"
              options={EXPIRY_OPTIONS}
            />
          )}
        </FormField>
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? "Creating…" : "Create token"}
        </Button>
      </form>
      {error && (
        <StatusBanner id={errorId} className="mt-2 text-xs">
          {error}
        </StatusBanner>
      )}
      {created && (
        <div className="mt-3 space-y-2">
          <StatusBanner variant="status" className="text-sm">
            Copy the token for {created.name} now. It is not shown again. Give it to the CLI as{" "}
            <code>TELLFIX_TOKEN</code>, or send it to the API as <code>Authorization: Bearer</code>.
          </StatusBanner>
          <div className="flex items-center justify-between gap-3 rounded-lg bg-interactive-hover px-3 py-2">
            <code className="truncate text-xs text-default" title={created.token} aria-label="New token">
              {created.token}
            </code>
            <CopyButton text={created.token} label="Copy token" />
          </div>
        </div>
      )}
    </div>
  );
}

/** `/account/tokens` - the signed-in person's API tokens: the machines
 *  `tellfix login` has logged in, and tokens made here by hand for CI. They
 *  belong to the person, not to a project or Team, so the page stands alone. */
export function Tokens() {
  const confirm = useConfirm();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .listTokens()
      .then((next) => {
        if (cancelled) return;
        setTokens(next);
        setError(null);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  function revoke(token: ApiToken) {
    const isCli = token.kind === "cli";
    void confirm({
      title: isCli ? `Log out ${token.name}?` : `Revoke ${token.name}?`,
      description: isCli
        ? "The CLI there stops working until it logs in again."
        : "Anything using it stops working immediately.",
      confirmLabel: isCli ? "Log out" : "Revoke token",
      busyLabel: isCli ? "Logging out…" : "Revoking…",
      tone: "destructive",
      onConfirm: async () => {
        await api.revokeToken(token.id);
        setReload((n) => n + 1);
      },
    });
  }

  return (
    <StandaloneSettingsShell>
      <SettingsPage
        title="API tokens"
        subtitle="How the Tellfix CLI, CI and coding agents act as you. A token can do everything you can, in every team you belong to, so treat one like a password."
      >
        <SettingsSection
          label="New token"
          hint={
            <>
              For CI and anywhere without a browser. On your own machine, run{" "}
              <code className="text-default">tellfix login</code> instead. Install the CLI with{" "}
              <code className="text-default">curl -fsSL https://tellfix.app/install.sh | sh</code>, or on Windows{" "}
              <code className="text-default">irm https://tellfix.app/install.ps1 | iex</code>.
            </>
          }
        >
          <NewToken onCreated={() => setReload((n) => n + 1)} />
        </SettingsSection>

        <SettingsSection label="Your tokens" hint="Every machine the CLI is logged in on, and every token made here.">
          <SettingsListCard
            loading={!tokens}
            error={error}
            onRetry={() => {
              setError(null);
              setReload((n) => n + 1);
            }}
            empty={tokens?.length === 0}
            emptyText="No tokens yet."
          >
            {tokens?.map((token) => (
              <li key={token.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-emphasis" title={token.name}>
                    {token.name}
                  </span>
                  <span className="block text-xs text-muted">
                    {tokenKindLabel(token)} · made {timeAgo(token.createdAt)} · {lastUsedLabel(token)}
                  </span>
                </span>
                <Badge variant={tokenExpired(token) ? "error" : "default"}>{expiryLabel(token)}</Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-error hover:text-error"
                  aria-label={`${token.kind === "cli" ? "Log out" : "Revoke"} ${token.name}`}
                  onClick={() => revoke(token)}
                >
                  {token.kind === "cli" ? "Log out" : "Revoke"}
                </Button>
              </li>
            ))}
          </SettingsListCard>
        </SettingsSection>
      </SettingsPage>
    </StandaloneSettingsShell>
  );
}

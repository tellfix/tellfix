import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useSession } from "@hono/auth-js/react";
import type { ReceivedInvite, ReceivedInviteLink } from "@tellfix/shared";

import { ConsentMessage, ConsentShell } from "../components/ConsentPage";
import { Button } from "../components/ui/button";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { StatusBanner } from "../components/ui/status-banner";
import { ApiError, api, isAuthRedirect } from "../lib/api";
import { landingFor } from "../lib/invites";
import { logout } from "../lib/logout";
import { inviteExpired, ROLE_LABELS } from "../lib/team";
import { errorMessage, useConsentLoader } from "../lib/use-consent-loader";

type InviteExtra = { kind: "wrong_account"; email: string | null };

/** Whether the invite itself is over (used, revoked, replaced, expired), so
 *  that trying again can't help. */
function isOver(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 410);
}

function mapInviteError(e: unknown): InviteExtra | null {
  if (e instanceof ApiError && e.body.code === "wrong_account") {
    return { kind: "wrong_account", email: e.body.email ?? null };
  }
  return null;
}

/** False once the view has gone: a late answer must not take the user from
 *  the page they went on to. */
function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

function useAcceptInvite(runAccept: () => Promise<{ teamId: string }>, onGone: (message: string) => void) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const { teamId } = await runAccept();
      const target = await landingFor(teamId);
      if (mounted.current) navigate(target, { replace: true });
    } catch (e) {
      const message = errorMessage(e, "Something went wrong");
      if (isOver(e)) onGone(message);
      else if (!isAuthRedirect(e)) setError(message);
      setBusy(false);
    }
  }

  return { busy, error, accept };
}

function LoadFailed({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <ConsentMessage title={title}>
      <LoadError
        variant="section"
        message={message.endsWith(".") ? message : `${message}.`}
        onRetry={onRetry}
        backLink={{ to: "/", label: "Go to your projects" }}
        className="items-center"
      />
    </ConsentMessage>
  );
}

/** `/invite/:inviteId` - the link in an invite email. Signed-in only, and only
 *  the invited address can accept. */
export function Invite() {
  const { inviteId = "" } = useParams<{ inviteId: string }>();

  return (
    <ConsentShell>
      <InviteView key={inviteId} inviteId={inviteId} />
    </ConsentShell>
  );
}

function InviteView({ inviteId }: { inviteId: string }) {
  const { data: session } = useSession();
  const load = useCallback(() => api.getInvite(inviteId), [inviteId]);
  const { state, retry, setGone } = useConsentLoader<ReceivedInvite, InviteExtra>({
    load,
    isGone: isOver,
    goneFallback: "This invite was used, revoked or replaced",
    mapError: mapInviteError,
  });
  const { busy, error, accept } = useAcceptInvite(() => api.acceptInvite(inviteId), setGone);

  const me = session?.user?.email;

  return (
    <>
      {state.kind === "loading" && <Loading />}

      {state.kind === "ready" &&
        (inviteExpired(state.data.expiresAt) ? (
          <ConsentMessage title="This invite has expired">
            Ask {state.data.invitedBy ?? "the person who invited you"} to send a new one.
          </ConsentMessage>
        ) : (
          <>
            <h1 className="text-lg font-bold tracking-tight text-emphasis">Join {state.data.teamName}</h1>
            <p className="mt-2 text-sm text-muted">
              {state.data.invitedBy ? `${state.data.invitedBy} invited you` : "You're invited"} as{" "}
              {ROLE_LABELS[state.data.role].toLowerCase()}. You'll see the team's projects and the reports they receive.
            </p>
            <Button className="mt-8 w-full" onClick={() => void accept()} disabled={busy}>
              {busy ? "Joining…" : `Join ${state.data.teamName}`}
            </Button>
            {error && <StatusBanner className="mt-3 text-sm">{error}</StatusBanner>}
          </>
        ))}

      {state.kind === "wrong_account" && (
        <ConsentMessage title="This invite is for another address">
          {state.email ? `It was sent to ${state.email}` : "It was sent to someone else"}
          {me ? `, and you're signed in as ${me}.` : "."} Sign in with the invited address to accept it.
          <Button variant="secondary" className="mt-6 w-full" onClick={() => void logout()}>
            Sign out
          </Button>
        </ConsentMessage>
      )}

      {state.kind === "gone" && (
        <ConsentMessage title="This invite can't be used">
          {state.message}. Ask for a new invite, or{" "}
          <Link to="/" className="text-emphasis underline underline-offset-4">
            go to your projects
          </Link>
          .
        </ConsentMessage>
      )}

      {state.kind === "failed" && (
        <LoadFailed title="Couldn't load this invite" message={state.message} onRetry={retry} />
      )}
    </>
  );
}

/** `/join/:token` - a shareable team invite link. Any signed-in account can
 *  accept; existing members are redirected straight to the team's landing route. */
export function JoinTeam() {
  const { token = "" } = useParams<{ token: string }>();

  return (
    <ConsentShell>
      <JoinTeamView key={token} token={token} />
    </ConsentShell>
  );
}

function JoinTeamView({ token }: { token: string }) {
  const navigate = useNavigate();
  const load = useCallback(
    async (isCancelled: () => boolean) => {
      const link = await api.getInviteLink(token);
      if (isCancelled()) return undefined;
      if (link.alreadyMember) {
        const target = await landingFor(link.teamId);
        if (!isCancelled()) navigate(target, { replace: true });
        return undefined;
      }
      return link;
    },
    [token, navigate],
  );
  const { state, retry, setGone } = useConsentLoader<ReceivedInviteLink>({
    load,
    isGone: isOver,
  });
  const { busy, error, accept } = useAcceptInvite(() => api.acceptInviteLink(token), setGone);

  return (
    <>
      {state.kind === "loading" && <Loading />}

      {state.kind === "ready" && (
        <>
          <h1 className="text-lg font-bold tracking-tight text-emphasis">Join {state.data.teamName}</h1>
          <p className="mt-2 text-sm text-muted">
            You're invited to join {state.data.teamName} as {ROLE_LABELS[state.data.role].toLowerCase()}. You'll see the
            team's projects and the reports they receive.
          </p>
          <Button className="mt-8 w-full" onClick={() => void accept()} disabled={busy}>
            {busy ? "Joining…" : `Join ${state.data.teamName}`}
          </Button>
          {error && <StatusBanner className="mt-3 text-sm">{error}</StatusBanner>}
        </>
      )}

      {state.kind === "gone" && (
        <ConsentMessage title="This invite link can't be used">
          {state.message}. Ask an admin for a new link, or{" "}
          <Link to="/" className="text-emphasis underline underline-offset-4">
            go to your projects
          </Link>
          .
        </ConsentMessage>
      )}

      {state.kind === "failed" && (
        <LoadFailed title="Couldn't load this invite link" message={state.message} onRetry={retry} />
      )}
    </>
  );
}

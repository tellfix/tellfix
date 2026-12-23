import { useEffect, useRef, useState } from "react";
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

type State =
  | { kind: "loading" }
  | { kind: "ready"; invite: ReceivedInvite }
  | { kind: "wrong_account"; email: string | null }
  | { kind: "gone"; message: string }
  | { kind: "failed"; message: string };

function errorMessage(e: unknown, fallback: string): string {
  const msg = e instanceof Error ? e.message.trim() : typeof e === "string" ? e.trim() : "";
  return msg || fallback;
}

/** Whether the invite itself is over (used, revoked, replaced, expired), so
 *  that trying again can't help. */
function isOver(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 410);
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
  const navigate = useNavigate();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();

  useEffect(() => {
    let cancelled = false;
    api
      .getInvite(inviteId)
      .then((invite) => {
        if (!cancelled) setState({ kind: "ready", invite });
      })
      .catch((e: unknown) => {
        if (cancelled || isAuthRedirect(e)) return;
        if (e instanceof ApiError && e.body.code === "wrong_account") {
          setState({ kind: "wrong_account", email: e.body.email ?? null });
        } else if (isOver(e)) {
          setState({ kind: "gone", message: errorMessage(e, "This invite was used, revoked or replaced") });
        } else {
          setState({ kind: "failed", message: errorMessage(e, "Something went wrong") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [inviteId, attempt]);

  const retry = () => {
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  };

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const { teamId } = await api.acceptInvite(inviteId);
      const target = await landingFor(teamId);
      if (mounted.current) navigate(target, { replace: true });
    } catch (e) {
      const message = errorMessage(e, "Something went wrong");
      if (isOver(e)) setState({ kind: "gone", message });
      else if (!isAuthRedirect(e)) setError(message);
      setBusy(false);
    }
  }

  const me = session?.user?.email;

  return (
    <>
      {state.kind === "loading" && <Loading />}

      {state.kind === "ready" &&
        (inviteExpired(state.invite.expiresAt) ? (
          <ConsentMessage title="This invite has expired">
            Ask {state.invite.invitedBy ?? "the person who invited you"} to send a new one.
          </ConsentMessage>
        ) : (
          <>
            <h1 className="text-lg font-bold tracking-tight text-emphasis">Join {state.invite.teamName}</h1>
            <p className="mt-2 text-sm text-muted">
              {state.invite.invitedBy ? `${state.invite.invitedBy} invited you` : "You're invited"} as{" "}
              {ROLE_LABELS[state.invite.role].toLowerCase()}. You'll see the team's projects and the reports they
              receive.
            </p>
            <Button className="mt-8 w-full" onClick={() => void accept()} disabled={busy}>
              {busy ? "Joining…" : `Join ${state.invite.teamName}`}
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

type JoinLinkState =
  | { kind: "loading" }
  | { kind: "ready"; link: ReceivedInviteLink }
  | { kind: "gone"; message: string }
  | { kind: "failed"; message: string };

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
  const [state, setState] = useState<JoinLinkState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();

  useEffect(() => {
    let cancelled = false;
    api
      .getInviteLink(token)
      .then(async (link) => {
        if (cancelled) return;
        if (link.alreadyMember) {
          const target = await landingFor(link.teamId);
          if (!cancelled) navigate(target, { replace: true });
          return;
        }
        setState({ kind: "ready", link });
      })
      .catch((e: unknown) => {
        if (cancelled || isAuthRedirect(e)) return;
        setState({ kind: isOver(e) ? "gone" : "failed", message: errorMessage(e, "Something went wrong") });
      });
    return () => {
      cancelled = true;
    };
  }, [token, navigate, attempt]);

  const retry = () => {
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  };

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const { teamId } = await api.acceptInviteLink(token);
      const target = await landingFor(teamId);
      if (mounted.current) navigate(target, { replace: true });
    } catch (e) {
      const message = errorMessage(e, "Something went wrong");
      if (isOver(e)) setState({ kind: "gone", message });
      else if (!isAuthRedirect(e)) setError(message);
      setBusy(false);
    }
  }

  return (
    <>
      {state.kind === "loading" && <Loading />}

      {state.kind === "ready" && (
        <>
          <h1 className="text-lg font-bold tracking-tight text-emphasis">Join {state.link.teamName}</h1>
          <p className="mt-2 text-sm text-muted">
            You're invited to join {state.link.teamName} as {ROLE_LABELS[state.link.role].toLowerCase()}. You'll see the
            team's projects and the reports they receive.
          </p>
          <Button className="mt-8 w-full" onClick={() => void accept()} disabled={busy}>
            {busy ? "Joining…" : `Join ${state.link.teamName}`}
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

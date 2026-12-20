import { useSession } from "@hono/auth-js/react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { BillingShell } from "../components/BillingShell";
import { Button } from "../components/ui/button";
import { track } from "../lib/analytics";
import { api } from "../lib/api";
import { SUPPORT_URL } from "../lib/support";

// Dodo redirects the browser back as soon as payment succeeds, but the webhook
// that actually records the subscription arrives separately and can land a
// moment later. Without this poll a customer who just paid would be shown the
// plan picker again - so we wait for our own record to catch up.
const POLL_INTERVAL_MS = 1_500;
const GIVE_UP_AFTER_MS = 30_000;

type Phase = "waiting" | "active" | "slow" | "failed";

export function BillingReturn() {
  const { data: session } = useSession();
  const email = session?.user?.email ?? null;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Dodo appends ?status= to the return url. A cancelled or failed payment
  // never produces a webhook, so polling for one would just burn 30 seconds.
  const status = params.get("status");
  const paymentFailed = status !== null && status !== "succeeded" && status !== "active";

  // Derived at first render rather than set from inside the effect - the answer
  // is already known from the url, and setState in an effect body cascades.
  const [phase, setPhase] = useState<Phase>(() => (paymentFailed ? "failed" : "waiting"));
  const [pollAttempt, setPollAttempt] = useState(0);

  useEffect(() => {
    if (paymentFailed) return;

    // Per run, not a ref: StrictMode runs this twice, and a shared flag reset
    // by the second run revived the first run's loop, so two polled at once.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();

    async function poll() {
      if (cancelled) return;
      try {
        const state = await api.getBillingState();
        if (cancelled) return;
        if (state.subscription?.hasAccess || state.exempt) {
          setPhase("active");
          track("subscription_activated");
          // Brief pause so the confirmation is readable rather than a flash.
          timer = setTimeout(() => {
            if (!cancelled) navigate("/", { replace: true });
          }, 900);
          return;
        }
      } catch {
        // Keep polling: a transient failure here is far more likely than a
        // genuinely missing subscription right after a successful payment.
      }
      if (cancelled) return;
      if (Date.now() - startedAt > GIVE_UP_AFTER_MS) {
        setPhase("slow");
        return;
      }
      timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
    }

    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [navigate, paymentFailed, pollAttempt]);

  function retryPoll() {
    setPhase("waiting");
    setPollAttempt((n) => n + 1);
  }

  return (
    <BillingShell email={email} showProjects={phase === "active"}>
      <main id="main-content" tabIndex={-1} className="grid flex-1 place-items-center px-6 focus-ring-none">
        <div className="w-full max-w-md text-center">
          {phase === "waiting" && (
            <div role="status">
              <h1 className="text-lg font-bold tracking-tight text-emphasis">Confirming your payment</h1>
              <p className="mt-2 text-sm text-muted">
                This usually takes a couple of seconds. Don&rsquo;t close this tab.
              </p>
            </div>
          )}

          {phase === "active" && (
            <>
              <h1 className="text-lg font-bold tracking-tight text-emphasis">
                You&rsquo;re in. Taking you to your projects&hellip;
              </h1>
            </>
          )}

          {phase === "slow" && (
            <>
              <h1 className="text-lg font-bold tracking-tight text-emphasis">Payment received, still activating</h1>
              <p className="mt-2 text-sm text-muted">
                Your payment went through, but we haven&rsquo;t finished setting up the account yet. It usually resolves
                on its own within a minute.
              </p>
              <Button className="mt-6" onClick={retryPoll}>
                Check again
              </Button>
              {SUPPORT_URL && (
                <p className="mt-4 text-sm text-muted">
                  Still waiting?{" "}
                  <a
                    href={SUPPORT_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="text-emphasis underline underline-offset-4"
                  >
                    Contact support
                  </a>
                </p>
              )}
            </>
          )}

          {phase === "failed" && (
            <>
              <h1 className="text-lg font-bold tracking-tight text-emphasis">Payment didn&rsquo;t go through</h1>
              <p className="mt-2 text-sm text-muted">Nothing was charged. You can pick a plan and try again.</p>
              <Button className="mt-6" onClick={() => navigate("/billing", { replace: true })}>
                Back to plans
              </Button>
            </>
          )}
        </div>
      </main>
    </BillingShell>
  );
}

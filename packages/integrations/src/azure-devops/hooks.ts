import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import {
  AZURE_DEVOPS_URL,
  AzureDevopsApiError,
  adoRequest,
  adoUrl,
  authorizationHeader,
  str,
  type AzureDevopsAuth,
} from "./client.ts";

/** Header Azure DevOps Service Hooks sends our per-destination secret in. */
export const AZURE_DEVOPS_SECRET_HEADER = "X-Tellfix-Secret";

export interface AzureDevopsHookOptions {
  organization: string;
  /** Project id (GUID) to filter workitem.updated events to. */
  projectId: string;
  /** Where Azure DevOps posts Service Hook events. */
  url: string;
  /** Per-destination secret sent back in `X-Tellfix-Secret`. */
  secret: string;
  auth: AzureDevopsAuth;
  baseUrl?: string;
  fetch?: FetchLike;
}

/**
 * Creates an Azure DevOps Service Hook subscription for `workitem.updated`
 * filtered on `System.State` changes in `projectId`, and returns its
 * subscription id. Throws `AzureDevopsApiError` when Azure DevOps rejects the
 * request (e.g. a PAT without Service Hooks write access).
 */
export async function createAzureDevopsHook(options: AzureDevopsHookOptions): Promise<string> {
  const base = options.baseUrl ?? AZURE_DEVOPS_URL;
  const authorization = await authorizationHeader(options.auth);
  const url = adoUrl(base, [options.organization, { raw: "_apis/hooks/subscriptions" }]);
  const res = await adoRequest({
    method: "POST",
    url,
    authorization,
    body: {
      publisherId: "tfs",
      eventType: "workitem.updated",
      resourceVersion: "1.0",
      consumerId: "webHooks",
      consumerActionId: "httpRequest",
      publisherInputs: {
        projectId: options.projectId,
        changedFields: "System.State",
      },
      consumerInputs: {
        url: options.url,
        httpHeaders: `${AZURE_DEVOPS_SECRET_HEADER}:${options.secret}`,
      },
    },
    fetch: options.fetch,
  });
  if (res.status !== 200 && res.status !== 201) throw new AzureDevopsApiError(res.status, res.body);
  const id = isRecord(res.body) ? str(res.body.id) : undefined;
  if (!id) throw new AzureDevopsApiError(502, { message: "Azure DevOps returned a Service Hook without an id" });
  return id;
}

/**
 * Deletes an Azure DevOps Service Hook subscription. One already gone (404)
 * counts as removed. Throws `AzureDevopsApiError` on other errors.
 */
export async function deleteAzureDevopsHook(options: {
  organization: string;
  subscriptionId: string;
  auth: AzureDevopsAuth;
  baseUrl?: string;
  fetch?: FetchLike;
}): Promise<void> {
  const base = options.baseUrl ?? AZURE_DEVOPS_URL;
  const authorization = await authorizationHeader(options.auth);
  const url = adoUrl(base, [options.organization, { raw: "_apis/hooks/subscriptions" }, options.subscriptionId]);
  const res = await adoRequest({ method: "DELETE", url, authorization, fetch: options.fetch });
  if (res.status === 200 || res.status === 204 || res.status === 404) return;
  throw new AzureDevopsApiError(res.status, res.body);
}

/**
 * Whether a Service Hook subscription is still there and switched on: false
 * when it was deleted (404) or Azure DevOps or an admin disabled it, so a
 * re-save makes a new one instead of keeping a dead id. Throws
 * `AzureDevopsApiError` on other errors (a PAT that can't read hooks).
 */
export async function azureDevopsHookLive(options: {
  organization: string;
  subscriptionId: string;
  auth: AzureDevopsAuth;
  baseUrl?: string;
  fetch?: FetchLike;
}): Promise<boolean> {
  const base = options.baseUrl ?? AZURE_DEVOPS_URL;
  const authorization = await authorizationHeader(options.auth);
  const url = adoUrl(base, [options.organization, { raw: "_apis/hooks/subscriptions" }, options.subscriptionId]);
  const res = await adoRequest({ method: "GET", url, authorization, fetch: options.fetch });
  if (res.status === 404) return false;
  if (res.status !== 200) throw new AzureDevopsApiError(res.status, res.body);
  const status = isRecord(res.body) ? str(res.body.status) : undefined;
  return !status?.startsWith("disabled");
}

/**
 * Constant-time comparison of the incoming webhook secret against the
 * expected per-destination secret.
 */
export async function verifyAzureDevopsSecret(received: string | undefined, expected: string): Promise<boolean> {
  if (!received || !expected) return false;
  const [a, b] = await Promise.all([digest(received), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

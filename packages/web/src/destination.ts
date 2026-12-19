import { tellfixTransport, type ProjectKey, type Transport } from "@tellfix/core";

/** Tellfix Cloud's ingest endpoint: where reports go unless `endpoint` or a
 *  `transport` says otherwise. */
export const TELLFIX_CLOUD_ENDPOINT = "https://app.tellfix.app/ingest";

/** Reports go to a Tellfix project. Both are plain strings, so a Next.js
 *  server component can hand them to `<Tellfix />`. */
export interface ProjectDestination {
  /** Your project's key, from the dashboard. Public by design: it ships in
   *  your page either way. */
  projectKey: ProjectKey;
  /** Where reports are POSTed. Default Tellfix Cloud. */
  endpoint?: string;
  transport?: never;
}

/** Reports go wherever your own `Transport` sends them (see
 *  `@tellfix/web/core`). */
export interface CustomDestination {
  transport: Transport;
  projectKey?: never;
  endpoint?: never;
}

export type Destination = ProjectDestination | CustomDestination;

/** The transport a destination asks for, or null when it names neither a
 *  project nor a transport: a host in plain JavaScript can leave both out,
 *  and that must not take its page down. */
export function transportFor({
  projectKey,
  endpoint,
  transport,
}: {
  projectKey?: ProjectKey;
  endpoint?: string;
  transport?: Transport;
}): Transport | null {
  if (transport) return transport;
  if (!projectKey) return null;
  return tellfixTransport({ endpoint: endpoint ?? TELLFIX_CLOUD_ENDPOINT, projectKey });
}

/** What both entries log when `transportFor()` comes back empty. */
export const NO_DESTINATION = "[tellfix] missing projectKey: pass your project's key (or a transport)";

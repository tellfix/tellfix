import type { LookupAddress } from "node:dns";

import { type FetchLike, isPrivateAddress, WEBHOOK_NOT_PUBLIC } from "@tellfix/integrations";

// Checking a webhook's host name and then fetching it resolves the name twice,
// so a name its owner controls could answer the check with a public address
// and the request with a private one. On Node this fetch checks the addresses
// the connection itself is made to, in the socket's own DNS lookup, and TLS
// still verifies the certificate for the host name.
//
// Not for Cloudflare Workers, whose node:http goes through its fetch and
// ignores `lookup`; there requests leave over the public internet and can't
// reach a private network.

/** Enough of a refusal's body to quote in the delivery log. */
const BODY_MAX = 64 * 1024;

type Lookup = (
  hostname: string,
  options: { all?: boolean; family?: number | string; hints?: number },
  callback: (err: Error | null, address: string | LookupAddress[], family?: number) => void,
) => void;

/** A `fetch` for webhook sends that refuses to connect to an address
 *  `allowed` says no to (by default a private one). A string or bytes body,
 *  no redirects followed: what the webhook destination and a GitLab server
 *  of a customer's own are sent. `bodyMax` caps what is read of an answer. */
export function pinnedFetch(
  allowed: (address: string) => boolean = (a) => !isPrivateAddress(a),
  opts: { bodyMax?: number } = {},
): FetchLike {
  const bodyMax = opts.bodyMax ?? BODY_MAX;
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const [{ request }, dns] = await Promise.all([
      url.protocol === "http:" ? import("node:http") : import("node:https"),
      import("node:dns"),
    ]);
    const lookup: Lookup = (hostname, options, callback) => {
      dns.lookup(hostname, { ...options, all: true } as { all: true }, (err, addresses) => {
        if (err) return callback(err, []);
        if (addresses.length === 0 || addresses.some((a) => !allowed(a.address))) {
          return callback(new Error(WEBHOOK_NOT_PUBLIC), []);
        }
        if (options.all) return callback(null, addresses);
        const [first] = addresses as [LookupAddress];
        callback(null, first.address, first.family);
      });
    };
    const signal = init.signal ?? undefined;

    return new Promise<Response>((resolve, reject) => {
      // As fetch does: an aborted request fails with the signal's reason (a
      // TimeoutError for AbortSignal.timeout), which the destination reports.
      const fail = (err: Error) => reject(signal?.aborted ? (signal.reason as Error) : err);
      const req = request(
        url,
        {
          method: init.method ?? "GET",
          headers: Object.fromEntries(new Headers(init.headers).entries()),
          lookup: lookup as never,
          // A connection of its own: a kept-alive socket would skip the lookup.
          agent: false,
          signal,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            if (size < bodyMax) chunks.push(chunk);
            size += chunk.length;
          });
          res.on("error", fail);
          res.on("end", () => {
            const status = res.statusCode ?? 502;
            const headers = new Headers();
            for (const [name, value] of Object.entries(res.headers)) {
              for (const v of [value ?? []].flat()) headers.append(name, v);
            }
            const noBody = status === 204 || status === 205 || status === 304;
            resolve(new Response(noBody ? null : Buffer.concat(chunks).subarray(0, bodyMax), { status, headers }));
          });
        },
      );
      req.on("error", fail);
      const body = init.body;
      req.end(typeof body === "string" || body instanceof Uint8Array ? body : undefined);
    });
  }) as FetchLike;
}

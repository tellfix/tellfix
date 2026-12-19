import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { IntercomApiError, arrayOf, idOf, intercomGet, str } from "./client.ts";

export interface IntercomCatalogOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Who a token acts as: the teammate who installed the app, in one workspace. */
export interface IntercomMe {
  admin: { id: string; name: string };
  /** The workspace: its app id (`id_code`), which events name, and its name. */
  workspace: { id: string; name: string };
}

export interface IntercomTeam {
  id: string;
  name: string;
}

/** Lookups for setting a destination up. These throw `IntercomApiError`. */
export interface IntercomCatalog {
  /** Who the token is, and in which workspace: proves it works. */
  me(): Promise<IntercomMe>;
  /** The workspace's teams (team inboxes), by name. */
  teams(): Promise<IntercomTeam[]>;
}

export function intercom(options: IntercomCatalogOptions): IntercomCatalog {
  const unexpected = (what: string) => new IntercomApiError(502, { errors: [{ message: `Intercom returned an unexpected ${what} body` }] });
  return {
    async me() {
      const body = await intercomGet("/me", options);
      const id = isRecord(body) ? idOf(body.id) : undefined;
      const app = isRecord(body) && isRecord(body.app) ? body.app : null;
      const appId = str(app?.id_code);
      if (!isRecord(body) || !id || !app || !appId) throw unexpected("admin");
      return {
        admin: { id, name: str(body.name) ?? str(body.email) ?? id },
        workspace: { id: appId, name: str(app.name) ?? appId },
      };
    },
    async teams() {
      const body = await intercomGet("/teams", options);
      if (!isRecord(body)) throw unexpected("teams");
      return arrayOf(body.teams)
        .flatMap((t) => {
          const id = idOf(t.id);
          return id ? [{ id, name: str(t.name) ?? id }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  };
}

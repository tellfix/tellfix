// A stand-in for `@segment/browser-destination-runtime/types`: the shapes the
// destination is written against. See ../actions-core.ts.
import type { BaseActionDefinition, BaseDefinition, ExecuteInput, GlobalSetting } from "@segment/actions-core";

/** The part of Analytics.js the destination calls. */
export interface Analytics {
  on(event: string, callback: (...args: unknown[]) => void): unknown;
}

export type ActionInput<Settings, Payload> = ExecuteInput<Settings, Payload> & { analytics: Analytics };

export interface BrowserActionDefinition<Settings, Client, Payload = unknown> extends BaseActionDefinition {
  platform: "web";
  perform: (client: Client, data: ActionInput<Settings, Payload>) => unknown;
}

export interface BrowserDestinationDependencies {
  loadScript: (src: string, attributes?: Record<string, string>) => Promise<HTMLScriptElement>;
  resolveWhen: (condition: () => boolean, timeout?: number) => Promise<void>;
}

export interface InitializeOptions<Settings> {
  settings: Settings;
  analytics: Analytics;
}

export interface BrowserDestinationDefinition<Settings = unknown, Client = unknown> extends BaseDefinition {
  mode: "device";
  initialize: (options: InitializeOptions<Settings>, dependencies: BrowserDestinationDependencies) => Promise<Client>;
  settings?: Record<string, GlobalSetting>;
  /** Each action has a payload type of its own; `never` takes any of them. */
  actions: Record<string, BrowserActionDefinition<Settings, Client, never>>;
}

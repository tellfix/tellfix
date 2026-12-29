// The slice of the WebExtension API this extension uses, typed here rather
// than taken from @types/chrome: it is small, all three browsers return
// promises in Manifest V3, and the background's tests
// stand in for exactly this much.

export interface Tab {
  id?: number;
  /** Only known for a tab the extension may see: the one its button was
   *  clicked on (activeTab), or one under its host permissions. */
  url?: string;
  windowId: number;
  active: boolean;
}

/** Who sent a runtime message: a tab's content script, or one of the
 *  extension's own pages, such as the popup (whose `url` is the extension's,
 *  and which has a `tab` too when it is open in one). */
export interface MessageSender {
  tab?: Tab;
  id?: string;
  url?: string;
}

export interface StorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export type InjectionTarget = {
  target: { tabId: number };
  world?: "ISOLATED" | "MAIN";
  injectImmediately?: boolean;
} & ({ files: string[] } | { func: (...args: never[]) => unknown; args?: unknown[] });

export interface RegisteredContentScript {
  id: string;
  matches?: string[];
  js?: string[];
  runAt?: "document_start" | "document_end" | "document_idle";
  world?: "ISOLATED" | "MAIN";
  persistAcrossSessions?: boolean;
}

export interface ExtensionApi {
  runtime: {
    id: string;
    /** The address of a file in the extension: "" gives its base. */
    getURL(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
    onInstalled: { addListener(listener: () => void): void };
    onMessage: {
      addListener(
        listener: (message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => boolean | undefined,
      ): void;
    };
  };
  storage: {
    local: StorageArea;
    /** Kept in memory until the browser closes. */
    session: StorageArea;
  };
  tabs: {
    get(tabId: number): Promise<Tab>;
    query(query: { active?: boolean; currentWindow?: boolean }): Promise<Tab[]>;
    create(properties: { url: string }): Promise<Tab>;
    captureVisibleTab?(windowId: number, options: { format: "png" }): Promise<string>;
  };
  scripting: {
    executeScript(injection: InjectionTarget): Promise<Array<{ result?: unknown }>>;
    registerContentScripts(scripts: RegisteredContentScript[]): Promise<void>;
    /** Rejects, and unregisters nothing, when one of `ids` isn't registered. */
    unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
    getRegisteredContentScripts(): Promise<RegisteredContentScript[]>;
  };
  action: {
    /** The few letters on the toolbar button, for one tab; "" takes them off. */
    setBadgeText(details: { tabId: number; text: string }): Promise<void>;
    getBadgeText(details: { tabId: number }): Promise<string>;
  };
  permissions: {
    contains(permissions: { origins: string[] }): Promise<boolean>;
    /** Asks for access, or answers true straight away when it is already
     *  given. Only works directly in a click. */
    request(permissions: { origins: string[] }): Promise<boolean>;
    remove(permissions: { origins: string[] }): Promise<boolean>;
  };
  commands: {
    onCommand: {
      addListener(listener: (command: string, tab?: Tab) => void): void;
    };
  };
}

/** Firefox and Safari's `browser`, or Chrome's `chrome`. */
export function browserApi(): ExtensionApi {
  const scope = globalThis as unknown as { browser?: ExtensionApi; chrome?: ExtensionApi };
  const api = scope.browser ?? scope.chrome;
  if (!api) throw new Error("Not running in a browser extension");
  return api;
}

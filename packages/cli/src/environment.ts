import type { AppInfo, CapturedMetadata, DeviceInfo, NetworkState } from "@tellfix/shared";

// Where a report was sent from, as rows: the page, browser and viewport of a
// web report, or the screen, app, device and network of one from a native
// app. The ticket, the dashboard, the CLI and the MCP server all read it, so
// they say the same thing. Like timeline.ts this needs no Node.

/** One row: a label and its value, with a link when the value has one. */
export interface EnvironmentRow {
  label: string;
  text: string;
  /** Only ever the report's own `url`, and only when it isn't empty. */
  href?: string;
}

const NETWORK: Record<NetworkState, string> = {
  wifi: "Wi-Fi",
  cellular: "Cellular",
  ethernet: "Ethernet",
  offline: "Offline",
  unknown: "Unknown",
};

/** Whether a report came from a native app rather than a web page. */
export function isAppReport(metadata: Pick<CapturedMetadata, "platform">): boolean {
  return metadata.platform === "ios" || metadata.platform === "android";
}

/** `Acme 2.3.0 (45), com.acme.app`. */
export function appSummary(app: AppInfo): string {
  return `${app.name ? `${app.name} ` : ""}${app.version} (${app.build}), ${app.id}`;
}

/** `Google Pixel 8, Android 15, portrait`. The manufacturer is left out when
 *  the model already starts with it. */
export function deviceSummary(device: DeviceInfo): string {
  const maker = device.manufacturer?.trim();
  const model =
    maker && !device.model.toLowerCase().startsWith(maker.toLowerCase()) ? `${maker} ${device.model}` : device.model;
  return [model, `${device.osName} ${device.osVersion}`, device.orientation].filter(Boolean).join(", ");
}

/** `Wi-Fi`, `Cellular`; undefined when the SDK didn't say. */
export function networkLabel(device: DeviceInfo | undefined): string | undefined {
  return device?.network && NETWORK[device.network];
}

/** What to call where the report was sent from, in a title: the page's or
 *  screen's name, else its address, else the app's name. Empty when there is
 *  none of them. */
export function placeName(metadata: Pick<CapturedMetadata, "title" | "url" | "app">): string {
  return metadata.title.trim() || metadata.url || metadata.app?.name?.trim() || "";
}

/** What the console errors are called: an app has log lines, not a console. */
export function logsLabel(metadata: Pick<CapturedMetadata, "platform">): string {
  return isAppReport(metadata) ? "Recent logs" : "Console errors";
}

/** Page, Viewport, Browser and Locale for a web report; Screen, App, Device,
 *  Network and Locale for one from an app. A page or screen with no address
 *  has no link, and one with neither name nor address has no row. */
export function environmentRows(metadata: CapturedMetadata): EnvironmentRow[] {
  const rows: EnvironmentRow[] = [];
  const app = isAppReport(metadata);
  const place = metadata.title.trim() || metadata.url;
  if (place) rows.push({ label: app ? "Screen" : "Page", text: place, ...(metadata.url && { href: metadata.url }) });
  if (app) {
    if (metadata.app) rows.push({ label: "App", text: appSummary(metadata.app) });
    if (metadata.device) rows.push({ label: "Device", text: deviceSummary(metadata.device) });
    const network = networkLabel(metadata.device);
    if (network) rows.push({ label: "Network", text: network });
  } else {
    const { width, height } = metadata.viewport;
    rows.push(
      { label: "Viewport", text: `${width} × ${height} @${metadata.devicePixelRatio}x` },
      { label: "Browser", text: metadata.userAgent },
    );
  }
  rows.push({ label: "Locale", text: `${metadata.language}, ${metadata.timezone}` });
  return rows;
}

/** The same as `Label: value` text, as `tellfix issue view` and the MCP
 *  server's `get_issue` write it: the page (with its title), element,
 *  browser, viewport and language; or for a report from an app, its screen
 *  (with any deep link), element, app, device, network and language. A row
 *  without a value is for the caller to leave out. */
export function whereFields(metadata: CapturedMetadata): Array<readonly [string, string | undefined]> {
  if (!isAppReport(metadata)) {
    const { width, height } = metadata.viewport;
    return [
      ["Page", metadata.title ? `${metadata.url} (${metadata.title})` : metadata.url],
      ["Element", metadata.selector],
      ["Browser", metadata.userAgent],
      ["Viewport", `${width}x${height} at ${metadata.devicePixelRatio}x`],
      ["Language", [metadata.language, metadata.timezone].filter(Boolean).join(", ")],
    ];
  }
  const rows = environmentRows(metadata).map(({ label, text, href }) => {
    const value = href && href !== text ? `${text} (${href})` : text;
    return [label === "Locale" ? "Language" : label, value] as const;
  });
  // the element under the marks, after the screen it is on
  const element = ["Element", metadata.selector] as const;
  return rows[0]?.[0] === "Screen" ? [rows[0], element, ...rows.slice(1)] : [element, ...rows];
}

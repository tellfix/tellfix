import type { Settings } from "./generated-types";

// How the destination's settings become the widget's script tag. The widget
// reads its settings from its own tag's data-* attributes; Segment's
// loadScript() sets the attributes it is given on the tag it creates.

export const DEFAULT_ENDPOINT = "https://app.tellfix.app/ingest";

/** The widget's script, served beside the endpoint: `https://app.tellfix.app/widget.js`
 *  for Tellfix's cloud, and the same place on a Tellfix you host yourself. */
export function widgetSrc(settings: Settings): string {
  return new URL("widget.js", settings.endpoint || DEFAULT_ENDPOINT).href;
}

/** The data-* attributes for the widget's tag. A setting left at the widget's
 *  default adds nothing, so the tag stays as short as a pasted one. */
export function widgetAttributes(settings: Settings): Record<string, string> {
  const attributes: Record<string, string> = {
    "data-project": settings.projectKey.trim(),
    "data-endpoint": settings.endpoint || DEFAULT_ENDPOINT,
  };
  if (settings.mode === "mount") {
    attributes["data-mode"] = "mount";
    if (settings.mount) attributes["data-mount"] = settings.mount;
  }
  if (settings.position) attributes["data-position"] = settings.position;
  if (settings.theme) attributes["data-theme"] = settings.theme;
  if (settings.featureRequests === false) attributes["data-feature-requests"] = "off";
  if (settings.network === false) attributes["data-network"] = "off";
  if (settings.console === "all") attributes["data-console"] = "all";
  return attributes;
}

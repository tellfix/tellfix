// A stand-in for `@segment/browser-destination-runtime/shim`, which turns a
// definition into the plugin Analytics.js loads. Here it hands the definition
// back, for the tests to call. See ../actions-core.ts.
import type { BrowserDestinationDefinition } from "./types.ts";

export function browserDestination<Settings, Client>(
  definition: BrowserDestinationDefinition<Settings, Client>,
): BrowserDestinationDefinition<Settings, Client> {
  return definition;
}

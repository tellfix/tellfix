import type { BrowserActionDefinition } from "@segment/browser-destination-runtime/types";
import type { Settings } from "../generated-types";
import type { Tellfix, TellfixIdentity } from "../types";
import type { Payload } from "./generated-types";

// Segment's identify() tells the widget who is reporting, so each report
// says who sent it.

const action: BrowserActionDefinition<Settings, Tellfix, Payload> = {
  title: "Identify User",
  description: "Say who is reporting: reports sent after this call carry the user ID, email, name and phone.",
  platform: "web",
  defaultSubscription: 'type = "identify"',
  fields: {
    userId: {
      label: "User ID",
      description: "The user's ID in your app.",
      type: "string",
      required: false,
      default: { "@path": "$.userId" },
    },
    email: {
      label: "Email",
      description: "The user's email address.",
      type: "string",
      required: false,
      default: { "@path": "$.traits.email" },
    },
    name: {
      label: "Name",
      description: "The user's full name.",
      type: "string",
      required: false,
      default: { "@path": "$.traits.name" },
    },
    phone: {
      label: "Phone",
      description: "The user's phone number.",
      type: "string",
      required: false,
      default: { "@path": "$.traits.phone" },
    },
  },
  perform: (tellfix, { payload }) => {
    const identity = toIdentity(payload);
    // An identify() with none of these, say for an anonymous visitor's
    // traits, leaves whoever the widget already has.
    if (identity) tellfix.identify(identity);
  },
};

/** The payload's non-empty values, or null when there are none. */
export function toIdentity(payload: Payload): TellfixIdentity | null {
  const identity: TellfixIdentity = {};
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const id = text(payload.userId);
  const email = text(payload.email);
  const name = text(payload.name);
  const phone = text(payload.phone);
  if (id) identity.id = id;
  if (email) identity.email = email;
  if (name) identity.name = name;
  if (phone) identity.phone = phone;
  return Object.keys(identity).length > 0 ? identity : null;
}

export default action;

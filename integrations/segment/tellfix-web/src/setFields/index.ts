import type { BrowserActionDefinition } from "@segment/browser-destination-runtime/types";
import type { Settings } from "../generated-types";
import type { Tellfix, TellfixField } from "../types";
import type { Payload } from "./generated-types";

// Segment's group() puts the user's company on their reports: its name, plan
// or whatever traits are mapped. Not a preset: report fields show in every
// tracker and channel a report goes to, so a workspace turns this on itself.

const action: BrowserActionDefinition<Settings, Tellfix, Payload> = {
  title: "Set Report Fields",
  description:
    "Show details of the user's company, such as its name and plan, on every report they send. Each label is shown beside its value. Replaces the fields set before.",
  platform: "web",
  defaultSubscription: 'type = "group"',
  fields: {
    fields: {
      label: "Report fields",
      description: "Details shown on every report the user sends, each under its label.",
      type: "object",
      required: false,
      defaultObjectUI: "keyvalue",
      additionalProperties: true,
      default: {
        "Company ID": { "@path": "$.groupId" },
        Company: { "@path": "$.traits.name" },
        Plan: { "@path": "$.traits.plan" },
      },
    },
  },
  perform: (tellfix, { payload }) => {
    const fields = toFields(payload);
    if (fields.length > 0) tellfix.setFields(fields);
  },
};

/** The mapped values that say something, as text: an empty one is left out. */
export function toFields(payload: Payload): TellfixField[] {
  return Object.entries(payload.fields ?? {}).flatMap(([label, value]) => {
    const text =
      typeof value === "string"
        ? value.trim()
        : typeof value === "number" || typeof value === "boolean"
          ? String(value)
          : "";
    return label.trim() && text ? [{ label: label.trim(), value: text }] : [];
  });
}

export default action;

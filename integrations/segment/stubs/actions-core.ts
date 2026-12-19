// A stand-in for the few parts of `@segment/actions-core` the destination
// uses, so it typechecks and runs here. Only the shapes it touches: in
// Segment's repository the real package takes this one's place
// (tsconfig.json maps the import here).

export type JSONPrimitive = string | number | boolean | null;
export type JSONValue = JSONPrimitive | JSONObject | JSONValue[];
export interface JSONObject {
  [key: string]: JSONValue;
}
export type JSONLikeObject = Record<string, unknown>;

/** A mapping directive, such as `{ "@path": "$.traits.email" }`. */
export type Directive = Record<string, unknown>;

export interface InputField {
  label: string;
  description: string;
  type: "string" | "number" | "integer" | "boolean" | "datetime" | "object" | "password";
  required?: boolean;
  default?: Directive | JSONValue;
  defaultObjectUI?: "keyvalue" | "keyvalue:only" | "object" | "arrayeditor";
  additionalProperties?: boolean;
}

export interface GlobalSetting {
  label: string;
  description: string;
  type: "string" | "number" | "boolean" | "password";
  required?: boolean;
  default?: string | number | boolean;
  format?: "uri" | "hostname";
  choices?: { label: string; value: string }[];
}

export interface Preset {
  name: string;
  subscribe: string;
  partnerAction: string;
  mapping: Record<string, unknown>;
  type: "automatic" | "specificEvent";
}

export interface BaseDefinition {
  name: string;
  slug?: string;
  description?: string;
  mode: "cloud" | "device";
  presets?: Preset[];
}

export interface BaseActionDefinition {
  title: string;
  description: string;
  defaultSubscription?: string;
  fields: Record<string, InputField>;
}

export interface ExecuteInput<Settings, Payload> {
  settings: Settings;
  payload: Payload;
}

/** Each field's default mapping, by field name. */
export function defaultValues(fields: Record<string, InputField>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).flatMap(([name, field]) => (field.default === undefined ? [] : [[name, field.default]])),
  );
}

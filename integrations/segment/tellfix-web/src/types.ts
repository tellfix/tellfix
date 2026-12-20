// What the widget publishes on `window.Tellfix` once it has loaded: the
// calls this destination makes.

export interface TellfixIdentity {
  id?: string;
  email?: string;
  name?: string;
  phone?: string;
}

export interface TellfixField {
  label: string;
  value: string;
}

export interface Tellfix {
  /** Who is reporting. `null` forgets them, for a sign-out. */
  identify(identity: TellfixIdentity | null): void;
  /** Details shown on every report. Replaces the previous ones. */
  setFields(fields: TellfixField[]): void;
}

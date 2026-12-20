// In Segment's repository, `./bin/run generate:types` writes this file from
// the action's fields. It is written out here to match them.

export interface Payload {
  /**
   * Details shown on every report the user sends, each under its label.
   */
  fields?: Record<string, unknown>;
}

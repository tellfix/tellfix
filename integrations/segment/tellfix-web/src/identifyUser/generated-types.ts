// In Segment's repository, `./bin/run generate:types` writes this file from
// the action's fields. It is written out here to match them.

export interface Payload {
  /**
   * The user's ID in your app.
   */
  userId?: string | null;
  /**
   * The user's email address.
   */
  email?: string | null;
  /**
   * The user's full name.
   */
  name?: string | null;
  /**
   * The user's phone number.
   */
  phone?: string | null;
}

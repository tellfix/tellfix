// In Segment's repository, `./bin/run generate:types` writes this file from
// the settings in index.ts. It is written out here to match them.

export interface Settings {
  /**
   * Your Tellfix project key, from the dashboard. It starts with `pk_`.
   */
  projectKey: string;
  /**
   * Where the widget sends reports. Change it only for a Tellfix you host yourself.
   */
  endpoint?: string;
  /**
   * Our floating button, or only your own element.
   */
  mode?: string;
  /**
   * The CSS selector of your own element, such as `#report-bug`.
   */
  mount?: string;
  /**
   * Which corner the floating button sits in.
   */
  position?: string;
  /**
   * Dark, light, or following the visitor's system setting.
   */
  theme?: string;
  /**
   * Offer "Suggest a feature" beside bug reports.
   */
  featureRequests?: boolean;
  /**
   * Keep the page's recent requests in bug reports.
   */
  network?: boolean;
  /**
   * Which console messages bug reports keep.
   */
  console?: string;
}

# Tellfix Web (Actions): the Segment destination

A Segment browser (device-mode) destination that puts the Tellfix widget on
a site from the Segment dashboard: turn it on, paste the project key, and
Analytics.js loads `widget.js` on every page. Segment's `identify()` calls
say who is reporting.

It is not in Segment's catalog yet. Segment's destinations live in their
repository, [segmentio/action-destinations](https://github.com/segmentio/action-destinations),
so this one goes there as a pull request. Until it is merged and live, the
install guide (tellfix.app/install/segment) gives a way to add the widget
that works today.

## What it does

| | |
|---|---|
| Loads | `widget.js`, from beside the endpoint (`https://app.tellfix.app/widget.js` by default), with Segment's `loadScript()`. The settings become the tag's `data-*` attributes, which is where the widget reads them (`readConfig()` in `widget/src/lib/config.ts`). It then waits for `window.Tellfix` with `resolveWhen()`. |
| Identify User (preset, on) | `identify()` → `Tellfix.identify({ id, email, name, phone })` from `userId` and `traits.email`, `traits.name`, `traits.phone`. A call with none of them leaves the user the widget has. |
| Set Report Fields (no preset, off) | `group()` → `Tellfix.setFields()`, by default Company ID (`groupId`), Company (`traits.name`) and Plan (`traits.plan`). Report fields show in every tracker and channel a report is sent to, so a workspace adds this mapping itself. |
| `analytics.reset()` | `Tellfix.identify(null)`: reports after a sign-out carry no one. |
| No `track` or `page` | Tellfix has no use for an event stream. |

Settings: Project key (required), Endpoint, Button (floating, or your own
element), Your own element (a CSS selector), Corner, Theme, Feature
requests, Network requests, Console messages. They are the script tag's
attributes under friendlier names; the widget README has the full table.

## Files

```
tellfix-web/         the destination, as it goes into Segment's repository
  src/index.ts       settings, initialize(), presets
  src/widget.ts      settings → widget.js URL and data-* attributes
  src/types.ts       what window.Tellfix offers
  src/identifyUser/  the Identify User action
  src/setFields/     the Set Report Fields action
  src/**/generated-types.ts   written by hand here; Segment's CLI regenerates them
stubs/               stand-ins for @segment/actions-core and
                     @segment/browser-destination-runtime, so it typechecks here
test/                holds the settings to readConfig() and runs the actions
```

`pnpm -F @tellfix/segment-destination test` fails when the widget gains a
loader setting (`SETTINGS` in `widget/src/lib/config.ts`, which the Google
Tag Manager template follows too) the destination doesn't offer, or a
destination setting stops reaching the widget under the name it reads. When `readConfig()` changes,
change `tellfix-web/` here first, then send the same change to Segment.

## Submitting it to Segment

Needs a GitHub account that can sign Segment's contributor agreement if they
ask for one, and the partner steps below. Their repository is MIT licensed,
so the code under `tellfix-web/` is contributed under that license once it is
merged there. Segment's own guides are the
reference: `CONTRIBUTING.md` and `packages/browser-destinations/README.md`
in their repository. Their partner docs (segment.com/docs/partners) could not
be read from here, so check them first.

1. Join Segment's partner program and create the destination's entry in the
   partner portal: name "Tellfix Web (Actions)", logo, short description,
   and a docs link to `https://tellfix.app/install/segment`.
2. Fork `segmentio/action-destinations`, and follow its setup (Node and
   yarn versions are in its README).
3. Make the destination folder with their generator, so it gets their
   current `package.json`, `tsconfig.json` and registration:

   ```sh
   ./bin/run init   # pick the browser destination template; name "Tellfix Web", slug "actions-tellfix-web"
   ```

   Then copy `tellfix-web/src/` from here over the generated `src/` in
   `packages/browser-destinations/destinations/tellfix-web/`.
4. Regenerate the types and format the code their way:

   ```sh
   ./bin/run generate:types
   yarn prettier --write packages/browser-destinations/destinations/tellfix-web
   ```
5. Add their Jest tests under `src/__tests__/`, as their other browser
   destinations do: load the plugin with their test helpers, mock
   `loadScript`, and check what `identify()`, `group()` and `reset()` call.
   `test/destination.test.ts` here covers the same cases and can be ported.
6. Try it: `./bin/run serve --directory ./packages/browser-destinations/destinations --browser`
   opens Segment's action tester on it. Then, in a Segment workspace, a test source with the destination turned on should show the
   feedback button, and a report sent after `analytics.identify()` should
   name the user.
7. Open the pull request. Segment reviews within a few business days; the
   destination then appears in the catalog (or in private beta first).

Once it is live: on tellfix.app, move the roadmap line to the releases, and
update the install guide to lead with the destination.

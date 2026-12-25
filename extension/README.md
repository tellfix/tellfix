# Tellfix browser extension

The Tellfix widget on any web page for Chrome, Firefox and Safari (Manifest V3).
Safari is a test build for Mac, iPhone and iPad. See the [setup and release guide](safari/README.md).
Click the toolbar button, sign in, pick a project, and report: the widget
opens on the page, and reports go to your Tellfix project as you, with a
screenshot of the visible tab.

## How it fits together

- `src/background.ts` (service worker in Chrome and Safari, event page in Firefox) holds
  the sign-in token and is the only part that talks to Tellfix. Its logic is in
  `src/background-core.ts`.
- `src/popup.ts` is the toolbar popup: sign in, pick the project, open the
  widget on the tab.
- Sign-in is the CLI's device login (`POST /api/oauth/device`, then
  `POST /api/oauth/token`): the extension opens the dashboard's approval page
  and polls until it is approved. The token is named "Tellfix for Chrome" (or
  Firefox or Safari) under API tokens in the dashboard.
- On a click, the background injects `widget-ext.js` (built from
  `widget/src/extension-entry.ts`) into the page's own JavaScript world, and
  `content.js` (`src/content.ts`) into the extension's isolated world beside
  it. The widget asks the content script for screenshots and to send reports
  (window.postMessage), and the content script asks the background. So the
  page's Content Security Policy and the project's allowed origins never get in
  the way, and the token never enters the page.
- Reports go to `POST /api/extension/reports` (backend/src/routes/extension.ts)
  with the token. They are stored like the widget's, marked as the
  extension's, and say who sent them. The answer carries the report's dashboard
  address, which the widget offers to copy or open.
- On a page with its own Tellfix widget (`window.Tellfix`), the popup asks which
  of the two to use. The extension's sits in `#tellfix-extension-widget`, the
  page's in `#tellfix-widget`. Opening one closes the other, unless that would
  lose a recording, a send or an unfinished comment (`data-tellfix-busy` on its
  host): then the popup says to finish it first.

- "Auto-capture logs on this site" in the popup, off until someone switches it
  on, keeps a site's errors, warnings and requests from before the click.
  The background registers `early-collector.js` (`src/early-collector.ts`) for
  that site alone, and starts it in the site's open tabs. The log stays in the
  page's memory, the last 50 lines and 50 requests with secrets taken out of
  their addresses, and goes nowhere until a report is sent. Switching it off,
  or signing out, stops it in the open tabs, drops what it kept and gives back
  the access to the site. Only Chrome can offer it on an address with a port
  (`http://localhost:3000`): Firefox and Safari can't match one.
- Shortcuts (`commands` in `src/manifest.ts`): Alt+Shift+B opens the widget,
  Alt+Shift+S takes a screenshot and Alt+Shift+R starts a recording. A `!` on
  the toolbar button means one couldn't; the popup says why.

Permissions, on install: `activeTab`, `scripting`, `storage`, and the Tellfix
API's origin (`https://app.tellfix.app/*`), so the extension reaches a page only
once its button is clicked or a shortcut pressed there. No `<all_urls>`.

Optional: `https://*/*` and `http://*/*` (`optional_host_permissions`). They are
never asked for whole. Switching "Auto-capture logs" on asks for that one site,
where the extension then runs a script as each page loads, before any click.

No code comes from the network: everything the extension runs is in its package.

## Build

Tools: Node.js 22.18 or later (CI uses Node 24), and pnpm 10.28.2 (the version
in the root `package.json`'s `packageManager`; `corepack enable` provides it).
The build runs offline once dependencies are installed.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm -F @tellfix/extension build
```

This writes, in `extension/dist/`:

- `chrome/` and `chrome.zip`: for the Chrome Web Store (and Edge Add-ons)
- `firefox/` and `firefox.zip`: for Firefox Add-ons
- `safari/` and `safari.zip` for Apple’s Safari Web Extension Packager. On a Mac,
  `pnpm -F @tellfix/extension build:safari` also generates the Xcode project,
  checks compatibility and builds both unsigned apps.

The Chrome and Firefox folders load as unpacked extensions (Chrome: `chrome://extensions`,
Developer mode, Load unpacked; Firefox: `about:debugging`, This Firefox, Load
Temporary Add-on, pick `manifest.json`). The zips are written the same way on
every build, so the same source makes the same bytes.

Settings, all optional, read at build time:

| Variable | What it does |
| --- | --- |
| `TELLFIX_API_URL` | The Tellfix server to use. Default `https://app.tellfix.app`. Set it for a self-hosted server or local development (e.g. `http://localhost:8787`); the host permission follows it. |
| `TELLFIX_EXTENSION_OUT` | Where to write the build. Default `extension/dist`. |
| `TELLFIX_EXTENSION_EXTRA_HOSTS` | More host permissions, comma-separated. Only the browser test uses it; never set it for a store build. |

The widget's own bundle is minified; the extension's scripts are not.

## Source for Firefox Add-ons

Firefox Add-ons asks for the source of a bundled extension, and its reviewers
rebuild it and compare. To make that archive:

```sh
pnpm -F @tellfix/extension source
```

It writes `extension/dist/source.zip`: this README, the workspace's root files
and lockfile, and the packages the build reads (`extension`, `widget`,
`packages/core`, `packages/react`, `packages/shared`). Reviewers unzip it and
run, in the unzipped folder:

```sh
pnpm install --frozen-lockfile --filter "@tellfix/extension..."
pnpm -F @tellfix/extension build
```

and compare `extension/dist/firefox.zip` with the submitted file.

## Tests

- `pnpm -F @tellfix/extension test`: the background (sign-in states, project
  memory, opening the widget, screenshots, uploads), the relay, the popup, the
  manifests and the zip writer.
- `e2e/tests/browser-extension.spec.ts`: loads the Chrome and Safari builds in
  Chromium, signs in through the real dashboard and sends a report from a
  page with a strict Content Security Policy. The Safari case exercises touch
  markup and DOM capture with tab screenshots disabled.

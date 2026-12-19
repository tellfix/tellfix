# Tellfix for Shopify

The Shopify app: a theme app extension with one app embed block that adds the
Tellfix widget to a store, and the app's configuration. The app's server side
(OAuth install, the page inside the Shopify admin, and the webhooks) is part
of the backend, under `/shopify` (`backend/src/routes/shopify.ts`).

Not yet on the Shopify App Store.

## What is here

- `shopify.app.toml`: the app's configuration for Shopify CLI. Its URLs point
  at `https://app.tellfix.app/shopify/*`, it asks for no access scopes, and it
  subscribes to `app/uninstalled` and the three privacy compliance topics.
- `extensions/tellfix-embed/blocks/tellfix.liquid`: the app embed block. It
  targets `body`, so Shopify prints it before `</body>`, and prints the
  widget's script tag with the project key from the app's own metafield
  (`app.metafields.tellfix.project_key`), which the admin page writes. Its
  settings are the button's corner and colours, feature requests, who sees the
  button (everyone, signed-in customers, or only the theme editor) and whether
  reports carry a signed-in customer's name and email (off by default).

`widget/src/shopify-embed.test.ts` renders the block with LiquidJS and checks
what it prints against the widget's `readConfig()`.

## How a merchant sets it up

1. Install the app. The backend runs OAuth straight away and keeps the shop's
   offline access token, sealed with `INTEGRATIONS_ENCRYPTION_KEY`.
2. In the app's page, **Connect Tellfix**: a code to approve on the Tellfix
   dashboard, the same device login as `tellfix login`. New merchants sign up
   there; no account is made from their Shopify identity.
3. Choose a project or make one, and optionally add the store's domains to its
   allowed origins. The page writes the project key to the metafield.
4. **Turn on the app embed**: the link opens the theme editor with the embed
   switched on; the merchant saves the theme.

## Running it

The backend serves the app when `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and
`INTEGRATIONS_ENCRYPTION_KEY` are set; without them `/shopify` does not exist.

To create and deploy the app (needs a Shopify Partner account):

```sh
cd integrations/shopify
shopify app config link     # fills in client_id
shopify app deploy          # releases the extension and this configuration
```

For a development store, point `application_url`, `redirect_urls` and the
webhook `uri`s at a tunnel to a local backend first.

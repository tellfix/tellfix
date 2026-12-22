# Using Tellfix commercially

## Can I add Tellfix to a closed-source product?

Yes. The widget and web SDK are MIT licensed. You can embed them in a paid
app, modify them and send reports to Tellfix Cloud or to your own server.
The MIT licence doesn't require you to publish your app's source. When
shipping copies or substantial portions of the SDK, include the
[copyright and permission notice](packages/web/LICENSE) and the applicable
[third-party notices](packages/web/THIRD_PARTY_NOTICES). These can go in
your app's software notices, independently of the visible widget branding.

**Check your lockfile.** For `@tellfix/web` and `@tellfix/cli`, the MIT
release starts at npm version 0.5.1. The 0.5.0 archives on npm carry
hosted-only terms. If you're pinned to 0.5.0 and want to self-host, upgrade
to an MIT release or build from the MIT-licensed source in this repository.

## Can I host Tellfix for my team or my clients?

Yes. You can [run Tellfix yourself](docs/self-hosting.md) without a Tellfix
subscription and charge for hosting or support. The backend and dashboard
are covered by [AGPL-3.0-only](LICENSE).

- If you modify the app and users interact with that version over a network,
  prominently offer those users its complete corresponding source at no
  charge. For example, link to a downloadable archive of the exact deployed
  revision, including your changes and the scripts needed to build and run it.
  A link to the upstream repository alone won't cover your own changes.
- If you distribute copies, including compiled dashboard JavaScript or
  container images, follow sections 4–6 of the AGPL. Preserve required
  notices, identify modifications, include the licence and provide
  corresponding source for object code as required.

## What does a Tellfix Cloud subscription cover?

Our [hosted terms](https://tellfix.app/legal/terms) cover use of the
service at app.tellfix.app. You can use the branding options included
in your plan. A custom widget footer doesn't give you permission to resell
our hosted service as your own. If you run an independent service, see
the [trademark policy](TRADEMARKS.md).

For questions about different licensing terms, contact
[hello@tellfix.app](mailto:hello@tellfix.app).

## Which licence applies to a file?

The nearest `LICENSE` in the file's directory or its parent directories
applies to Tellfix code. Third-party materials keep their own terms.

| Location | Licence |
|---|---|
| Repository default, including `backend/`, `dashboard/` and `e2e/` | [AGPL-3.0-only](LICENSE) |
| `widget/`, individual packages under `packages/`, `extension/` and `docs/examples/` | [MIT](widget/LICENSE) |
| `integrations/jetbrains/`, `integrations/segment/` and `integrations/shopify/` | [MIT](integrations/jetbrains/LICENSE) |
| `integrations/wordpress/` | [GPL-2.0-or-later](integrations/wordpress/readme.txt) |
| `integrations/gtm/` | [Apache-2.0](integrations/gtm/LICENSE) |

For mobile SDKs, check the `LICENSE` shipped with each SDK.

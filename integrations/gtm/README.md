# Tellfix tag for Google Tag Manager

A Google Tag Manager tag template that adds the [Tellfix](https://tellfix.app)
feedback widget to your site. Visitors report a bug with a marked-up
screenshot or a short recording, or suggest a feature, and each report
arrives in your Tellfix project with the page, the browser and the console
errors.

This repository holds the template only: a form and about fifty lines that
load the hosted widget from `https://app.tellfix.app/widget.js`. The widget
and the Tellfix service are not part of it, and are covered by the
[Terms of service](https://tellfix.app/legal/terms).

## Set it up

1. In your container, go to **Templates**, then **Search Gallery** under
   Tag Templates, find **Tellfix** and add it to your workspace.
2. Add a new tag of type **Tellfix**, and paste your project key (it starts
   with `pk_`; it is in the Tellfix dashboard).
3. Trigger it on **Initialization - All Pages**, or on the pages you want it.
4. Open **Preview**, check the widget's button shows on your site, then
   **Submit** to publish.

The full guide is at <https://tellfix.app/install/google-tag-manager>.

## Fields

| Field | What it does |
|---|---|
| Project key | Required. The project reports go to. |
| Button | Tellfix's floating button, or your own element (a CSS selector) that opens it. Elements marked `data-tellfix` open it either way. |
| Corner | Where the floating button sits. |
| Theme | Dark, light, or following the visitor's system. |
| Offer "Suggest a feature" | Off leaves bug reports only. |
| Who is reporting | User ID, email and name, usually from Data Layer Variables. When any is set, the tag calls `Tellfix.identify` once the widget loads. |
| What bug reports keep | The page's recent network requests, and which console messages. |

## Permissions

- **Injects scripts**: `https://app.tellfix.app/widget.js*` only.
- **Accesses global variables**: executes `Tellfix.identify`, nothing else.
- **Logs to console**: in Preview and debug mode only.

## Issues

Open an issue here for a problem with the template. For the widget or your
Tellfix account, see <https://tellfix.app/support>.

## License

This template is licensed under the Apache License 2.0; see `LICENSE`.

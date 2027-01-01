import type { ComponentProps } from "react";
import type { WidgetCopyOverrides } from "@tellfix/shared";
import { App } from "./App.tsx";
import { WidgetI18nProvider } from "./lib/i18n/provider.tsx";
import { widgetCss } from "./lib/stylesheet.ts";

// Everything the user sees, as one chunk that `<TellfixWidget />` loads when
// the visitor hovers over, focuses or opens the launcher. It contains the
// panels, the overlays, the built-in locale packs, and the inlined stylesheet.

/** The widget's screens with their stylesheet, rendered inside the shadow root. */
export default function WidgetUi({
  locale,
  copy,
  ...props
}: ComponentProps<typeof App> & { locale?: string; copy?: WidgetCopyOverrides }) {
  return (
    <>
      <style>{widgetCss}</style>
      <WidgetI18nProvider locale={locale} copy={copy}>
        <App {...props} />
      </WidgetI18nProvider>
    </>
  );
}

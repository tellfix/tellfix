import type { ComponentProps } from "react";
import { App } from "./App.tsx";
import { widgetCss } from "./lib/stylesheet.ts";

// Everything the user sees, as one chunk that `<TellfixWidget />` loads when
// the visitor hovers over, focuses or opens the launcher. It contains the
// panels, the overlays and the inlined stylesheet.

/** The widget's screens with their stylesheet, rendered inside the shadow root. */
export default function WidgetUi(props: ComponentProps<typeof App>) {
  return (
    <>
      <style>{widgetCss}</style>
      <App {...props} />
    </>
  );
}

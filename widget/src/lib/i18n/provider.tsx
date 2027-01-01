import { useMemo, type ReactNode } from "react";
import type { WidgetCopyOverrides } from "@tellfix/shared";
import { WidgetI18nContext } from "./context.ts";
import { resolveLocale } from "./locale.ts";
import { resolveMessages } from "./resolve.ts";

export function WidgetI18nProvider({
  locale,
  copy,
  children,
}: {
  locale?: string;
  copy?: WidgetCopyOverrides;
  children: ReactNode;
}) {
  const messages = useMemo(() => {
    const resolvedLocale = resolveLocale(locale);
    return resolveMessages(resolvedLocale, copy);
  }, [locale, copy]);

  return <WidgetI18nContext value={messages}>{children}</WidgetI18nContext>;
}

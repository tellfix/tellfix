import { createContext, createElement, useContext, type ReactNode } from "react";

const DestinationDismissContext = createContext<(() => void) | null>(null);

/** Provides a card-level dismiss handler to an unconfigured destination card. */
export function DestinationDismissProvider({ onDismiss, children }: { onDismiss?: () => void; children?: ReactNode }) {
  return createElement(DestinationDismissContext, { value: onDismiss ?? null }, children);
}

/** Returns the card-level dismiss handler when rendered as an unconfigured, dismissible card. */
export function useDestinationDismiss(): (() => void) | undefined {
  return useContext(DestinationDismissContext) ?? undefined;
}

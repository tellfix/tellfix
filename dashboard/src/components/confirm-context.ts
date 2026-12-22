import { createContext, useContext, type ReactNode } from "react";

export type ConfirmTone = "destructive" | "neutral";

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel: string;
  busyLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmTone;
  icon?: ReactNode;
  /**
   * Async action run when the user confirms. While running, the dialog locks
   * (busy state, Escape/backdrop blocked). If it rejects with a non-auth error,
   * the error message is rendered inline inside the dialog so the user can
   * retry or cancel.
   */
  onConfirm?: () => Promise<void> | void;
}

export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const MISSING_PROVIDER: ConfirmFn = () => {
  throw new Error("useConfirm must be used within ConfirmProvider");
};

export const ConfirmContext = createContext<ConfirmFn>(MISSING_PROVIDER);

export function useConfirm(): ConfirmFn {
  return useContext(ConfirmContext);
}

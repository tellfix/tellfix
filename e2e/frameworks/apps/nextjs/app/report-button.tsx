"use client";

import { useTellfix } from "@tellfix/web/react";

export function ReportButton() {
  const { open } = useTellfix();
  return <button onClick={open}>Report a bug</button>;
}

import { lazy, Suspense } from "react";

import type { CsvImportWizardProps } from "./CsvImportWizard";
import { ErrorBoundary } from "./ErrorBoundary";
import { Loading } from "./ui/loading";

const Wizard = lazy(() => import("./CsvImportWizard").then((m) => ({ default: m.CsvImportWizard })));

/** The import wizard, whose code (with the CSV parser) loads only where it is shown. */
export function LazyCsvImportWizard(props: CsvImportWizardProps) {
  return (
    <ErrorBoundary variant="inline" resetKey={`import:${props.projectId}`}>
      <Suspense
        fallback={
          <div className="rounded-xl bg-elevated px-4 py-3.5">
            <Loading />
          </div>
        }
      >
        <Wizard {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}

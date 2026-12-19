import { Outlet, useNavigation, useRouteError } from "react-router-dom";

import { RouteLoadingContext } from "../lib/route-loading";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";

function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = `${error.name} ${error.message}`;
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError/i.test(
    text,
  );
}

export function RouteFallback() {
  return (
    <div className="grid min-h-dvh place-items-center bg-background">
      <Loading />
    </div>
  );
}

export function RouteError() {
  const error = useRouteError();
  const isChunkError = isChunkLoadError(error);
  return (
    <div role="alert" className="grid min-h-dvh place-items-center bg-background px-6">
      <div className="max-w-sm text-center">
        <p className="text-sm text-emphasis">
          {isChunkError
            ? "This page couldn't be loaded. A new version of Tellfix may be available."
            : "Something went wrong loading this page."}
        </p>
        <div className="mt-4 flex items-center justify-center gap-3">
          <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
          <a href="/" className="text-sm text-emphasis underline underline-offset-4">
            Back to home
          </a>
        </div>
      </div>
    </div>
  );
}

export function RootLayout() {
  const navigation = useNavigation();
  return (
    <RouteLoadingContext.Provider value={navigation.state === "loading"}>
      <Outlet />
    </RouteLoadingContext.Provider>
  );
}

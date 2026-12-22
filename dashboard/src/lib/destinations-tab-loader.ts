import { lazy } from "react";

/** Dynamic import loader for the Destinations tab so Settings does not bundle destination editors upfront. */
export const destinationsTabLoader = {
  load: () => import("../components/DestinationsList").then((m) => ({ default: m.DestinationsList })),
};

function makeLazyDestinationsList() {
  return lazy(() => destinationsTabLoader.load());
}

export const destinationsTab = {
  Component: makeLazyDestinationsList(),
  /** For test isolation. */
  reset() {
    this.Component = makeLazyDestinationsList();
  },
};

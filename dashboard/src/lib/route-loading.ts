import { createContext, useContext } from "react";

/** True while React Router is fetching a lazy route chunk during navigation.
 *  Defaults to false outside a data router (e.g. MemoryRouter in unit tests). */
export const RouteLoadingContext = createContext(false);

export function useRouteLoading(): boolean {
  return useContext(RouteLoadingContext);
}

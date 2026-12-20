import { mount } from "./mount.tsx";
import { APP_GLOBAL, type AppBundle } from "./lib/load-app.ts";

// `widget-app.js`: the React 19 UI, all seven screens, and the full stylesheet
// for the script-tag bundle, loaded lazily by `widget.js` on first user
// interaction. `lib/load-app.ts` injects this file and reads the global.

const app: AppBundle = { mount };
(window as unknown as Record<string, AppBundle>)[APP_GLOBAL] = app;

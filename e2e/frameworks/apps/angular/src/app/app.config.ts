import { inject, provideBrowserGlobalErrorListeners, type ApplicationConfig } from "@angular/core";
import { provideTellfix } from "@tellfix/web/angular";
import { AuthService } from "./auth.service";

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideTellfix(() => {
      const auth = inject(AuthService);
      return {
        projectKey: "pk_your_project_key",
        endpoint: "https://app.tellfix.app/ingest",
        identity: () => {
          const user = auth.user();
          return user ? { id: user.id, email: user.email, name: user.name } : null;
        },
      };
    }),
  ],
};

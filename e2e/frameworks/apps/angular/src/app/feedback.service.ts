import { Injectable, effect, inject } from "@angular/core";
import { init } from "@tellfix/web";
import { AuthService } from "./auth.service";

@Injectable({ providedIn: "root" })
export class FeedbackService {
  private auth = inject(AuthService);
  private tellfix = init({ projectKey: "pk_your_project_key", endpoint: "https://app.tellfix.app/ingest" });

  constructor() {
    effect(() => {
      const user = this.auth.user();
      this.tellfix.identify(user ? { id: user.id, email: user.email, name: user.name } : null);
    });
  }

  reportBug() {
    this.tellfix.start("screenshot");
  }
}

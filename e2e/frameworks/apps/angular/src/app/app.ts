import { Component, inject } from "@angular/core";
import { FeedbackService } from "./feedback.service";

@Component({
  selector: "app-root",
  template: `
    <main>
      <h1>Angular</h1>
      <button (click)="feedback.reportBug()">Report a bug</button>
    </main>
  `,
})
export class App {
  protected readonly feedback = inject(FeedbackService);
}

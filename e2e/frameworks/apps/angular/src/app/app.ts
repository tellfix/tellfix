import { Component } from "@angular/core";
import { injectTellfix } from "@tellfix/web/angular";

@Component({
  selector: "app-root",
  template: `
    <main>
      <h1>Angular</h1>
      <button (click)="tellfix.start('screenshot')">Report a bug</button>
    </main>
  `,
})
export class App {
  protected readonly tellfix = injectTellfix();
}

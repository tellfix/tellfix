import { Injectable, signal } from "@angular/core";

/** Stands in for the app's own auth service. */
@Injectable({ providedIn: "root" })
export class AuthService {
  readonly user = signal<{ id: string; email: string; name: string } | null>({ id: "u-1", email: "ana@angular.example", name: "Ana Lima" });
}

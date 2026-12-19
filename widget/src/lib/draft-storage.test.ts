import { afterEach, describe, expect, it } from "vitest";
import { clearStoredDraft, loadStoredDraft, saveStoredDraft } from "./draft-storage.ts";

// What the user typed, kept in the host page's sessionStorage: per project,
// per page, words only, and never a throw when storage refuses.

afterEach(() => {
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

describe("draft storage", () => {
  it("keeps one draft per scope, and gives it back only as the kind it was typed as", () => {
    saveStoredDraft("pk_a", { kind: "feature", text: "CSV export", importance: "critical" });
    saveStoredDraft("pk_b", { kind: "bug", text: "Total is wrong" });

    expect(loadStoredDraft("pk_a", "feature")).toEqual({ kind: "feature", text: "CSV export", importance: "critical" });
    expect(loadStoredDraft("pk_a", "bug")).toBeNull();
    expect(loadStoredDraft("pk_b", "bug")).toEqual({ kind: "bug", text: "Total is wrong" });
    expect(Object.keys(sessionStorage).sort()).toEqual(["tellfix:draft:pk_a", "tellfix:draft:pk_b"]);

    clearStoredDraft("pk_a");
    expect(loadStoredDraft("pk_a", "feature")).toBeNull();
    expect(loadStoredDraft("pk_b", "bug")).not.toBeNull();
  });

  it("comes back only on the page it was typed on", () => {
    history.replaceState(null, "", "/checkout");
    saveStoredDraft("pk_a", { kind: "bug", text: "Pay button greyed out" });
    history.replaceState(null, "", "/settings");
    expect(loadStoredDraft("pk_a", "bug")).toBeNull();
    history.replaceState(null, "", "/checkout?step=2");
    expect(loadStoredDraft("pk_a", "bug")?.text).toBe("Pay button greyed out");
  });

  it("forgets a draft emptied out, and ignores what it didn't write", () => {
    saveStoredDraft("pk_a", { kind: "bug", text: "x" });
    saveStoredDraft("pk_a", { kind: "bug", text: "   " });
    expect(sessionStorage.getItem("tellfix:draft:pk_a")).toBeNull();

    sessionStorage.setItem("tellfix:draft:pk_a", "{not json");
    expect(loadStoredDraft("pk_a", "bug")).toBeNull();
    sessionStorage.setItem("tellfix:draft:pk_a", JSON.stringify({ kind: "bug", text: 1, page: "/" }));
    expect(loadStoredDraft("pk_a", "bug")).toBeNull();
    sessionStorage.setItem(
      "tellfix:draft:pk_a",
      JSON.stringify({ kind: "feature", text: "a", importance: "meh", page: "/" }),
    );
    expect(loadStoredDraft("pk_a", "feature")).toBeNull();
  });

  it("never throws when storage refuses", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
    try {
      expect(() => saveStoredDraft("pk_a", { kind: "bug", text: "x" })).not.toThrow();
      expect(loadStoredDraft("pk_a", "bug")).toBeNull();
      expect(() => clearStoredDraft("pk_a")).not.toThrow();
    } finally {
      if (original) Object.defineProperty(window, "sessionStorage", original);
    }
  });
});

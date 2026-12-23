import { describe, expect, it } from "vitest";
import { getSubmitBlocker } from "./submit-validation.ts";

describe("getSubmitBlocker", () => {
  it("prioritises active voice recording over missing content and invalid email", () => {
    expect(
      getSubmitBlocker({
        voiceBusy: true,
        hasContent: false,
        emailMode: "required",
        email: "",
      }),
    ).toBe("voice");
  });

  it("prioritises missing content over invalid or missing email", () => {
    expect(
      getSubmitBlocker({
        voiceBusy: false,
        hasContent: false,
        emailMode: "required",
        email: "not-an-email",
      }),
    ).toBe("content");
  });

  it("blocks on missing required email or invalid optional email when content is present", () => {
    expect(
      getSubmitBlocker({
        voiceBusy: false,
        hasContent: true,
        emailMode: "required",
        email: "",
      }),
    ).toBe("email");

    expect(
      getSubmitBlocker({
        voiceBusy: false,
        hasContent: true,
        emailMode: "optional",
        email: "bad@",
      }),
    ).toBe("email");
  });

  it("returns null when all submission requirements are met", () => {
    expect(
      getSubmitBlocker({
        voiceBusy: false,
        hasContent: true,
        emailMode: "off",
        email: "",
      }),
    ).toBeNull();

    expect(
      getSubmitBlocker({
        voiceBusy: false,
        hasContent: true,
        emailMode: "optional",
        email: "",
      }),
    ).toBeNull();

    expect(
      getSubmitBlocker({
        voiceBusy: false,
        hasContent: true,
        emailMode: "required",
        email: "visitor@example.com",
      }),
    ).toBeNull();
  });
});

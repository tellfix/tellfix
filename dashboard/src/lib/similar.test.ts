import { describe, expect, it } from "vitest";

import { reasonsLabel } from "./similar";

describe("reasonsLabel", () => {
  it("names each reason, in the order given", () => {
    expect(reasonsLabel(["same_page", "same_error", "similar_meaning"])).toBe(
      "same page · same console error · similar meaning",
    );
    expect(reasonsLabel([])).toBe("");
  });
});

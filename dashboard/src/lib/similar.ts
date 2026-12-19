import type { SimilarityReason } from "@tellfix/shared";

const REASONS: Record<SimilarityReason, string> = {
  same_page: "same page",
  same_element: "same element",
  same_error: "same console error",
  similar_text: "similar words",
  similar_meaning: "similar meaning",
};

/** Why two reports look alike, as a short phrase: "same page · same console error". */
export function reasonsLabel(reasons: readonly SimilarityReason[]): string {
  return reasons.map((reason) => REASONS[reason]).join(" · ");
}

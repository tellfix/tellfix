import { createOpenAI } from "@ai-sdk/openai";
import { embed } from "ai";

import type { ProjectRecord, Store } from "../store/types.ts";
import { openCredentials, sealCredentials } from "../store/credentials.ts";
import { embeddingInput } from "./similarity.ts";

/** Turns a report's text into a vector, with the project's own key. Throws
 *  when it can't; the report is then compared by heuristics alone. */
export type Embedder = (text: string, opts: { apiKey: string; signal?: AbortSignal }) => Promise<number[]>;

/** Dimensions asked of the model: enough to tell reports apart, small enough
 *  that a project's open reports are cheap to read back and compare. */
export const EMBEDDING_DIMENSIONS = 256;

/** OpenAI's small embedding model, billed to the project's own key. */
export const openAiEmbedder: Embedder = async (text, { apiKey, signal }) => {
  const { embedding } = await embed({
    model: createOpenAI({ apiKey }).embedding("text-embedding-3-small"),
    value: text,
    providerOptions: { openai: { dimensions: EMBEDDING_DIMENSIONS } },
    maxRetries: 1,
    ...(signal && { abortSignal: signal }),
  });
  return embedding;
};

/** What ties a sealed AI key to its project: copied onto another, it won't open. */
export function projectKeyContext(projectId: string): string {
  return `ai:${projectId}`;
}

export function sealAiKey(encryptionKey: string, projectId: string, plain: string) {
  return sealCredentials(plain, { key: encryptionKey, context: projectKeyContext(projectId) });
}

/** How long one embedding may take before the report goes without one. */
const EMBED_TIMEOUT_MS = 20_000;

/**
 * Embeds a stored report with its project's key and keeps the vector, for
 * duplicate detection. Does nothing for a project without a key, or a report
 * that says nothing. Never throws: a failure leaves the heuristics to it.
 */
export async function embedIssue(
  ai: { encryptionKey: string; embedder: Embedder },
  store: Store,
  project: Pick<ProjectRecord, "id" | "aiKey">,
  issueId: string,
): Promise<void> {
  if (!project.aiKey || !store.triage) return;
  try {
    const issue = await store.issues.get(issueId);
    const input = issue && embeddingInput(issue);
    if (!input) return;
    const apiKey = await openCredentials(project.aiKey, {
      key: ai.encryptionKey,
      context: projectKeyContext(project.id),
    });
    const vector = await ai.embedder(input, { apiKey, signal: AbortSignal.timeout(EMBED_TIMEOUT_MS) });
    await store.triage.setEmbedding(issueId, vector);
  } catch (err) {
    console.error(`[duplicates] embedding failed for ${issueId}:`, err instanceof Error ? err.message : err);
  }
}

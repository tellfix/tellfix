import { afterEach, expect, it, vi } from "vitest";
import { startSessionRecording } from "./session.ts";

// session.test.ts stubs rrweb to check the options it is given. This file runs
// the real recorder, to prove those options do what the privacy policy says.

// jsdom has no Blob.stream(): take gzipJson's no-CompressionStream path.
vi.stubGlobal("CompressionStream", undefined);

const readText = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });

const start = location.href;
afterEach(() => {
  history.replaceState(null, "", start);
  document.body.innerHTML = "";
});

it("records the page but masks rich-text editors and the address's secrets", async () => {
  history.replaceState(null, "", "/reset?token=abc123&step=2");
  document.body.innerHTML = `<p>visible words</p><div contenteditable="true"><p id="ed">first draft</p></div>`;

  const rec = startSessionRecording({ audio: false });
  await rec.ready;
  // typing into the editor, and pasting a new node into it
  const editor = document.querySelector("[contenteditable]");
  const line = document.getElementById("ed")?.firstChild;
  if (!editor || !line) throw new Error("fixture");
  line.textContent = "typed later";
  const pasted = document.createElement("span");
  pasted.textContent = "pasted words";
  editor.appendChild(pasted);
  await new Promise((r) => setTimeout(r, 20));
  const log = await readText((await rec.stop()).session);

  expect(log).toContain("visible words");
  for (const typed of ["first draft", "typed later", "pasted words", "abc123"]) expect(log).not.toContain(typed);
  expect(log).toContain("/reset?token=redacted&step=2");
});

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectTag } from "@tellfix/shared";

import { api } from "../lib/api";
import { ConfirmProvider } from "./ConfirmProvider";
import { ProjectTagsSettings } from "./ProjectTagsSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const TAG: ProjectTag = {
  id: "tag1",
  projectId: "p1",
  name: "Checkout",
  slug: "checkout",
  createdAt: "2026-07-01T00:00:00.000Z",
};

async function render(canManage: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <ConfirmProvider>
        <ProjectTagsSettings projectId="p1" canManage={canManage} />
      </ConfirmProvider>,
    );
  });
  return host;
}

describe("ProjectTagsSettings", () => {
  it("lets an owner or admin add, rename and delete tags", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    const host = await render(true);
    expect(host.textContent).toContain("Checkout");
    expect(host.querySelector('[aria-label="New tag name"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Rename tag Checkout"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Delete tag Checkout"]')).not.toBeNull();
  });

  it("shows a member the tags without the controls the backend would refuse", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    const host = await render(false);
    expect(host.textContent).toContain("Checkout");
    expect(host.querySelector('[aria-label="New tag name"]')).toBeNull();
    expect(host.querySelector('[aria-label="Rename tag Checkout"]')).toBeNull();
    expect(host.querySelector('[aria-label="Delete tag Checkout"]')).toBeNull();
  });

  it("confirms before deleting a tag and only deletes after confirmation", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    const deleteSpy = vi.spyOn(api, "deleteProjectTag").mockResolvedValue({ ok: true });
    const host = await render(true);

    const deleteBtn = host.querySelector<HTMLButtonElement>('[aria-label="Delete tag Checkout"]')!;
    act(() => deleteBtn.click());

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Delete tag Checkout?");
    expect(dialog?.textContent).toContain("every report in this project immediately");
    expect(deleteSpy).not.toHaveBeenCalled();

    const cancelBtn = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Cancel",
    )!;
    act(() => cancelBtn.click());
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Checkout");

    act(() => deleteBtn.click());
    const confirmBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (b) => b.textContent === "Delete tag",
    )!;
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteSpy).toHaveBeenCalledWith("p1", "tag1");
    expect(host.textContent).not.toContain("checkout");
  });

  it("renders LoadError with Try again instead of stuck Loading tags on load failure", async () => {
    const listSpy = vi
      .spyOn(api, "listProjectTags")
      .mockRejectedValueOnce(new Error("Could not load tags"))
      .mockResolvedValueOnce([TAG]);

    const host = await render(true);
    expect(host.textContent).not.toContain("Loading tags…");
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Could not load tags");

    const retryBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Try again",
    )!;
    expect(retryBtn).toBeDefined();

    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Checkout");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("loads the whole list after adding a tag to one that failed to load", async () => {
    const added: ProjectTag = { ...TAG, id: "tag2", name: "New", slug: "new" };
    const list = vi
      .spyOn(api, "listProjectTags")
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValueOnce([TAG, added]);
    vi.spyOn(api, "createProjectTag").mockResolvedValue(added);
    const host = await render(true);
    expect(host.textContent).toContain("Network offline");

    const input = host.querySelector<HTMLInputElement>('[aria-label="New tag name"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "New");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("Network offline");
    expect(host.querySelector('[aria-label="Rename tag Checkout"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Rename tag New"]')).not.toBeNull();
  });

  it("exposes an accessible name on the cancel editing tag button and hides its icon", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    const host = await render(true);
    const renameBtn = host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]')!;
    act(() => renameBtn.click());

    const cancelBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Cancel editing tag"]');
    expect(cancelBtn).not.toBeNull();
    expect(cancelBtn?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

    act(() => cancelBtn?.click());
    expect(host.querySelector('button[aria-label="Cancel editing tag"]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]'));
  });

  it("autofocuses the edit name input, submits via form, re-sorts, and restores focus to the rename button", async () => {
    const otherTag: ProjectTag = {
      id: "tag2",
      projectId: "p1",
      name: "Mobile",
      slug: "mobile",
      createdAt: "2026-07-02T00:00:00.000Z",
    };
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG, otherTag]);
    let finishSave!: () => void;
    const pending = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    const updateSpy = vi.spyOn(api, "updateProjectTag").mockImplementation(async (_projectId, id, body) => {
      await pending;
      return {
        ...TAG,
        id,
        name: body.name ?? TAG.name,
        slug: (body.name ?? TAG.name).toLowerCase(),
        description: body.description ?? undefined,
      };
    });

    const host = await render(true);
    const renameBtn = host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]')!;
    act(() => renameBtn.click());

    const nameInput = host.querySelector<HTMLInputElement>('[aria-label="Edit tag name"]')!;
    expect(nameInput).not.toBeNull();
    expect(document.activeElement).toBe(nameInput);
    expect(nameInput.selectionStart).toBe("Checkout".length);
    expect(nameInput.selectionEnd).toBe("Checkout".length);

    const editForm = nameInput.form;
    expect(editForm).not.toBeNull();
    const saveBtn = editForm!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const cancelBtn = editForm!.querySelector<HTMLButtonElement>('button[aria-label="Cancel editing tag"]')!;
    expect(saveBtn.textContent?.trim()).toBe("Save");
    expect(cancelBtn.disabled).toBe(false);

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Payments");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Submit the edit form (same path triggered by pressing Enter in a browser).
    act(() => {
      editForm!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenCalledWith("p1", "tag1", { name: "Payments", description: null });
    expect(saveBtn.textContent?.trim()).toBe("Saving…");
    expect(saveBtn.disabled).toBe(true);
    expect(cancelBtn.disabled).toBe(true);

    // Pressing Escape or clicking Cancel while busy does not close edit mode.
    act(() => {
      nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      cancelBtn.click();
    });
    expect(host.querySelector('[aria-label="Edit tag name"]')).not.toBeNull();

    await act(async () => {
      finishSave();
      await Promise.resolve();
      await Promise.resolve();
    });

    // List re-sorted alphabetically (Mobile before Payments), focus still returns to tag1's rename button.
    const items = [...host.querySelectorAll("li")].map((li) => li.textContent);
    expect(items[0]).toContain("Mobile");
    expect(items[1]).toContain("Payments");
    const renamedBtn = host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Payments"]')!;
    expect(renamedBtn).not.toBeNull();
    expect(document.activeElement).toBe(renamedBtn);
  });

  it("cancels editing on Escape when idle and ignores Escape during IME composition", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    const host = await render(true);
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]')!.click());

    const nameInput = host.querySelector<HTMLInputElement>('[aria-label="Edit tag name"]')!;
    expect(document.activeElement).toBe(nameInput);

    // Ignore Escape with isComposing: true or Safari keyCode 229.
    act(() => {
      nameInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }),
      );
    });
    expect(host.querySelector('[aria-label="Edit tag name"]')).not.toBeNull();

    act(() => {
      nameInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true, cancelable: true }),
      );
    });
    expect(host.querySelector('[aria-label="Edit tag name"]')).not.toBeNull();

    // Normal Escape closes edit mode and restores focus to Rename tag button.
    act(() => {
      nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('[aria-label="Edit tag name"]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]'));
  });

  it("keeps edit mode open with error banner and returns focus to the name when save fails", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    let failSave!: (err: Error) => void;
    vi.spyOn(api, "updateProjectTag").mockReturnValue(
      new Promise((_resolve, reject) => {
        failSave = reject;
      }),
    );
    const host = await render(true);
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]')!.click());

    const nameInput = host.querySelector<HTMLInputElement>('[aria-label="Edit tag name"]')!;
    // Browsers drop focus from an input that becomes disabled; jsdom doesn't.
    act(() => {
      nameInput.blur();
      nameInput.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      failSave(new Error("Tag name already exists"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[aria-label="Edit tag name"]')).not.toBeNull();
    expect(document.activeElement).toBe(nameInput);
    expect(host.querySelector('[aria-label="Rename tag Checkout"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Tag name already exists");
  });

  it("leaves focus where the person moved it while the save was in flight", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    let finishSave!: (tag: ProjectTag) => void;
    vi.spyOn(api, "updateProjectTag").mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    const host = await render(true);
    const elsewhere = host.appendChild(document.createElement("button"));
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]')!.click());
    act(() => {
      host
        .querySelector<HTMLInputElement>('[aria-label="Edit tag name"]')!
        .form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    elsewhere.focus();
    await act(async () => {
      finishSave(TAG);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[aria-label="Edit tag name"]')).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it("doesn't say an open edit is saving while another tag is being added", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
    vi.spyOn(api, "createProjectTag").mockReturnValue(new Promise(() => {}));
    const host = await render(true);
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]')!.click());
    const newName = host.querySelector<HTMLInputElement>('[aria-label="New tag name"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(newName, "Mobile");
      newName.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      newName.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    const saveBtn = host.querySelector<HTMLButtonElement>('li button[type="submit"]')!;
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.textContent?.trim()).toBe("Save");
  });
});

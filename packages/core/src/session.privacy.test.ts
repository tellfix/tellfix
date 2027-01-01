import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrivacyOptions } from "./privacy.ts";
import { startSessionRecording } from "./session.ts";

// The real recorder on pages with made-up secrets planted in them: what a
// recording must not hold, and what it has to keep for the replay to work.

// jsdom has no Blob.stream(): take gzipJson's no-CompressionStream path.
vi.stubGlobal("CompressionStream", undefined);

const readText = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });

const start = location.href;
const reset = () => {
  history.replaceState(null, "", start);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
};
beforeEach(reset);
afterEach(reset);

const settle = () => new Promise((r) => setTimeout(r, 20));

/** The log of a recording of `html`, with `change` made while it runs. */
async function record(html: string, change?: () => void, privacy?: PrivacyOptions): Promise<string> {
  document.body.innerHTML = html;
  const rec = startSessionRecording({ audio: false, privacy });
  await rec.ready;
  if (change) {
    change();
    await settle();
  }
  return readText((await rec.stop()).session);
}

const HEX = "9f3a7c1e5b2d48f60a1c3e5d7b9f2a4c6e8d0b1f3a5c7e9d1b3f5a7c9e0d2b4f";
const TOKEN = "Vb7kQ2xLr9TzWm4NcY8pHs3JdF6gKa1e";

describe("the gaps our own test found", () => {
  it("1. takes a token out of an invite link on the page", async () => {
    const log = await record(`<a href="/invite?token=Lk5f2a9c1e7b3d">Invite</a>`, () => {
      const later = document.createElement("a");
      later.href = "/invite?token=Lk77aa11bb22cc";
      document.body.append(later);
      document.querySelector("a")?.setAttribute("href", "/invite?token=Lk99dd88ee77ff");
    });
    for (const token of ["Lk5f2a9c1e7b3d", "Lk77aa11bb22cc", "Lk99dd88ee77ff"]) expect(log).not.toContain(token);
    expect(log).toContain("/invite?token=redacted");
  });

  it("2. takes a reset token out of the page address whatever its parameter is called", async () => {
    history.replaceState(null, "", `/reset?t=${TOKEN}&step=2`);
    const log = await record("<p>Choose a new password</p>");
    expect(log).not.toContain(TOKEN);
    expect(log).toContain("/reset?t=redacted&step=2");
  });

  it("3. takes a token out of an address's path", async () => {
    history.replaceState(null, "", `/invite/${HEX}`);
    const log = await record(`<a href="/invite/${TOKEN}">Accept</a>`);
    for (const token of [HEX, TOKEN]) expect(log).not.toContain(token);
    expect(log).toContain("/invite/redacted");
  });

  it("4. hides a recovery code in the page's text", async () => {
    const log = await record(`<p>Your recovery code is <code>Cd5f2a9c1e7b3d</code></p>`);
    expect(log).not.toContain("Cd5f2a9c1e7b3d");
    expect(log).toContain("Your recovery code is ");
  });

  it("5. masks a button's title with maskAllText on", async () => {
    const log = await record(
      `<button title="Remove Priya Raman">Remove</button>`,
      () => document.querySelector("button")?.setAttribute("title", "Restore Priya Raman"),
      { maskAllText: true },
    );
    expect(log).not.toContain("Priya");
  });
});

describe("addresses", () => {
  it("cleans every attribute that holds one, in the snapshot and in later changes", async () => {
    const page = (t: string) => `
      <form action="/reset/${t}"><button formaction="/reset?t=${t}">Go</button></form>
      <img src="/pic.png?access_token=${t}" srcset="/pic.png?token=${t} 1x, /pic@2x.png?token=${t} 2x">
      <video poster="/poster.jpg?session=${t}"></video>
      <iframe src="https://other.test/embed?auth=${t}"></iframe>
      <svg><a xlink:href="/invite/${t}"><use href="#icon"></use></a></svg>
      <div style="color: red; background-image: url('/bg.png?token=${t}')">styled</div>
      <button data-clipboard-text="https://app.test/invite/${t}" data-url="/invite/${t}">Copy</button>
      <p>Or open app.test/invite/${t}.</p>`;
    const later = "Zq8wE3rT6yU1iO5pA9sD2fG7hJ4kL0xC";
    const log = await record(page(TOKEN), () => {
      const more = document.createElement("div");
      more.innerHTML = page(later);
      document.body.append(more);
      const styled = document.querySelector<HTMLElement>("[style]");
      styled?.setAttribute("style", `color: red; background-image: url("/bg2.png?token=${later}")`);
      document.querySelector("img")?.setAttribute("srcset", `/new.png?token=${later} 1x`);
      document.querySelector("form")?.setAttribute("action", `/reset/${later}`);
    });
    for (const token of [TOKEN, later]) expect(log).not.toContain(token);
    expect(log).toContain("/pic@2x.png?token=redacted 2x");
    expect(log).toContain("Or open app.test/invite/redacted.");
    expect(log).toContain('"#icon"');
  });

  it("leaves what a replay loads as it was", async () => {
    const kept = [
      "/assets/index-BX3k9ZpQvT7mWc2LrN8sYd4F.css",
      `https://cdn.test/${HEX}/photo.jpg?v=${TOKEN}`,
      "https://b.s3.amazonaws.com/a.jpg?X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261231&X-Amz-Signature=" + HEX,
      `https://firebasestorage.googleapis.com/v0/b/app/o/a.png?alt=media&token=6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b`,
      `https://lh3.googleusercontent.com/a/ACg8ocK${TOKEN}=s96-c`,
      "https://maps.test/static?center=1,2&key=Mk4nB7vC2xZ9lK3jH8gF",
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    ];
    const log = await record(kept.map((src) => `<img src="${src}">`).join(""));
    for (const src of kept) expect(log).toContain(src);
  });

  it("keeps an embedded page's source out of the frame's attribute", async () => {
    const log = await record(`<iframe srcdoc="<p title='Priya Raman'>hi</p>"></iframe>`);
    expect(log).not.toContain("Priya");
  });
});

describe("what a field or a tag holds", () => {
  it("masks hidden fields and picked file names, which rrweb leaves out of all inputs", async () => {
    const log = await record(`<input type="hidden" name="csrf" value="Cs7f2a9c1e7b3d">`, () => {
      const field = document.querySelector("input");
      if (field) field.value = "Cs88aa99bb11cc";
      const added = document.createElement("div");
      added.innerHTML = `<input type="hidden" value="Cs11zz22yy33xx">`;
      document.body.append(added);
    });
    for (const value of ["Cs7f2a9c1e7b3d", "Cs88aa99bb11cc", "Cs11zz22yy33xx"]) expect(log).not.toContain(value);
  });

  it("takes out a token named by its attribute or its meta tag", async () => {
    document.head.innerHTML = `<meta name="csrf-token" content="Mt5f2a9c1e7b3d"><meta property="og:url" content="https://app.test/invite/${TOKEN}"><meta name="viewport" content="width=device-width">`;
    const log = await record(`<div data-api-key="Dk5f2a9c1e7b3d" data-key="row-7">x</div>`);
    for (const value of ["Mt5f2a9c1e7b3d", TOKEN, "Dk5f2a9c1e7b3d"]) expect(log).not.toContain(value);
    for (const value of ["row-7", "width=device-width"]) expect(log).toContain(value);
  });
});

describe("the page's text", () => {
  it("hides only what can't be anything but a secret", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtYWRlLXVwIn0.c2lnbmF0dXJlLW1hZGUtdXA";
    const key = ["sk", "live", "51MadeUpKeyForThisTest"].join("_");
    const log = await record(
      `<p>${jwt}</p><p>Key: ${key}</p><p>Card 4242 4242 4242 4242</p>
       <p>Priya Raman, priya@example.com, order 4532-1187-0042, ref AB12-CD34, total 1,299.00</p>
       <p>Order 7242424242424242, tracking 1Z999AA10123456784</p>`,
      () => {
        const line = document.querySelector("p")?.firstChild;
        if (line) line.nodeValue = `now ${jwt}`;
      },
    );
    for (const secret of [jwt, key, "4242 4242 4242 4242"]) expect(log).not.toContain(secret);
    for (const kept of [
      "Priya Raman, priya@example.com, order 4532-1187-0042, ref AB12-CD34",
      "7242424242424242",
      "1Z999AA10123456784",
    ])
      expect(log).toContain(kept);
  });

  it("doesn't take the rest of a small page for recovery codes", async () => {
    const log = await record(`<nav><a href="#">Backup codes</a></nav><p>Order <b>4f7a1-b2c9d</b></p>`);
    expect(log).toContain("4f7a1-b2c9d");
  });

  it("hides a list of recovery codes that says it is one, and never the same shapes elsewhere", async () => {
    const codes = ["4f7a1-b2c9d", "9k2m4-x7p3q", "1234 5678", "83920174"];
    const list = (title: string, items: string[]) =>
      `<section><h2>${title}</h2><ul>${items.map((c) => `<li><code>${c}</code></li>`).join("")}</ul></section>`;
    const orders = ["5g8b2-c3d0e", "0l3n5-y8q4r", "2345 6789", "94031285"];
    const filler = `<p>${"A long page about other things. ".repeat(80)}</p>`;
    const log = await record(
      `<main>${list("Orders", orders)}${filler}${list("Backup codes", codes.slice(0, 2))}</main>`,
      () =>
        document
          .querySelector("section:last-child ul")
          ?.insertAdjacentHTML("beforeend", `<li>${codes[2]}</li><li>${codes[3]}</li>`),
    );
    for (const code of codes) expect(log).not.toContain(code);
    for (const order of orders) expect(log).toContain(order);
  });
});

describe("masked and blocked elements", () => {
  const WORDS = `title="Priya t" aria-label="Priya a" data-tooltip="Priya d"`;
  const inside = `<img alt="Priya alt" src="/a.png"><input placeholder="Priya p"><input type="submit" value="Priya v"><a href="mailto:priya@example.com" ${WORDS}>mail</a>`;

  it("keeps these words by default", async () => {
    const log = await record(inside);
    for (const word of ["Priya t", "Priya a", "Priya d", "Priya alt", "Priya p", "Priya v"])
      expect(log).toContain(word);
  });

  it.each<[string, string, PrivacyOptions | undefined]>([
    ["maskAllText", inside, { maskAllText: true }],
    [".rr-mask on a parent", `<div class="rr-mask"><div>${inside}</div></div>`, undefined],
    [".rr-mask on the element", `<button class="rr-mask" ${WORDS}>x</button>`, undefined],
    ["maskTextSelector", `<div data-private><div>${inside}</div></div>`, { maskTextSelector: "[data-private]" }],
    ["a rich-text editor", `<div contenteditable="true">${inside}</div>`, undefined],
    [".rr-block", `<div class="rr-block" ${WORDS}>${inside}</div>`, undefined],
  ])("masks them with %s, in the snapshot and after it", async (_, html, privacy) => {
    const log = await record(
      html,
      () => {
        for (const el of document.querySelectorAll("[title]")) el.setAttribute("title", "Priya later");
        const copy = document.createElement("i");
        copy.setAttribute("aria-label", "Priya added");
        document.querySelector("a")?.append(copy);
      },
      privacy,
    );
    expect(log).not.toMatch(/priya/i);
  });

  it("masks what is added in the shadow root of a masked element", async () => {
    document.body.innerHTML = "";
    const log = await record(`<div class="rr-mask" id="host"></div>`, () => {
      const root = document.getElementById("host")?.attachShadow({ mode: "open" });
      if (root) root.innerHTML = `<b title="Priya t">Priya b</b>Priya bare`;
    });
    expect(log).not.toContain("Priya");
  });
});

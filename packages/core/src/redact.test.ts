import { describe, expect, it } from "vitest";
import {
  isSecretHeader,
  isSecretParam,
  redactAssetUrl,
  redactBody,
  redactHeaders,
  redactSecrets,
  redactUrl,
} from "./redact.ts";

describe("redactUrl", () => {
  it("takes secret values out of the query string and keeps the rest as written", () => {
    expect(redactUrl("https://app.test/reset?token=abc123&step=2&next=%2Fhome")).toBe(
      "https://app.test/reset?token=redacted&step=2&next=%2Fhome",
    );
  });

  it("catches the usual sign-in, reset and signed-URL names", () => {
    const url =
      "https://x.test/p?access_token=a&refresh-token=b&api_key=c&X-Amz-Signature=d&X-Amz-Credential=e" +
      "&oobCode=f&code=g&client_secret=h&password=i&sessionId=j&email=k%40l.test&key=m";
    expect(redactUrl(url)).toBe(
      "https://x.test/p?access_token=redacted&refresh-token=redacted&api_key=redacted" +
        "&X-Amz-Signature=redacted&X-Amz-Credential=redacted&oobCode=redacted&code=redacted" +
        "&client_secret=redacted&password=redacted&sessionId=redacted&email=redacted&key=redacted",
    );
  });

  it("leaves ordinary parameters alone", () => {
    const url = "https://shop.test/search?q=shoes&page=3&sort=price&author=jane&monkey=1&utm_source=x";
    expect(redactUrl(url)).toBe(url);
  });

  it("scrubs an OAuth fragment, and a hash route's query", () => {
    expect(redactUrl("https://a.test/cb#access_token=t&expires_in=3600&type=bearer")).toBe(
      "https://a.test/cb#access_token=redacted&expires_in=3600&type=bearer",
    );
    expect(redactUrl("https://a.test/#/verify?token=t&tab=1")).toBe("https://a.test/#/verify?token=redacted&tab=1");
  });

  it("leaves a plain anchor, a bare flag and a URL without a query unchanged", () => {
    for (const url of ["https://a.test/docs#install", "https://a.test/p?token", "https://a.test/p", "not a url"]) {
      expect(redactUrl(url)).toBe(url);
    }
  });

  it("takes out a review link's token, under its own parameter or any other", () => {
    const token = "tfr_3q7XyZaBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789a";
    expect(redactUrl(`https://a.test/p?plan=pro&tellfix_review=${token}#faq`)).toBe(
      "https://a.test/p?plan=pro&tellfix_review=redacted#faq",
    );
    expect(redactUrl(`https://a.test/#/settings?tellfix_review=${token}`)).toBe(
      "https://a.test/#/settings?tellfix_review=redacted",
    );
    expect(redactUrl(`https://a.test/p?next=${token}&q=tfr_short`)).toBe("https://a.test/p?next=redacted&q=tfr_short");
  });

  it("matches an encoded name, and survives a malformed one", () => {
    expect(redactUrl("https://a.test/?%74oken=x")).toBe("https://a.test/?%74oken=redacted");
    expect(redactUrl("https://a.test/?%E0%A4%A=x")).toBe("https://a.test/?%E0%A4%A=x");
  });
});

describe("redactUrl, by value", () => {
  const RANDOM = "Vb7kQ2xLr9TzWm4NcY8pHs3JdF6gKa1e";
  const HEX = "9f3a7c1e5b2d48f60a1c3e5d7b9f2a4c";
  const UUID = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";

  it.each([
    // a long random string, whatever its name and wherever it is
    [`https://a.test/p?t=${RANDOM}&step=2`, "https://a.test/p?t=redacted&step=2"],
    [`https://a.test/p?ref=${HEX}`, "https://a.test/p?ref=redacted"],
    [`https://a.test/p?${RANDOM}`, "https://a.test/p?redacted"],
    [`https://a.test/files/${RANDOM}/edit`, "https://a.test/files/redacted/edit"],
    [`https://a.test/docs/${RANDOM}.pdf`, "https://a.test/docs/redacted.pdf"],
    [`https://a.test/p#${RANDOM}`, "https://a.test/p#redacted"],
    // a short code, where one is expected
    ["https://a.test/invite/X7K2P9", "https://a.test/invite/redacted"],
    [`https://a.test/invite/${UUID}`, "https://a.test/invite/redacted"],
    ["https://a.test/#/verify-email/ab12cd34ef", "https://a.test/#/verify-email/redacted"],
    ["https://a.test/resetPassword/MQ/c3k5a7-9f3a7c1e5b2d", "https://a.test/resetPassword/MQ/redacted"],
    ["https://a.test/reset?t=a1b2c3d4e5f6", "https://a.test/reset?t=redacted"],
    ["https://a.test/signup?invite=AB12CD34", "https://a.test/signup?invite=redacted"],
    // the other places an address keeps one
    ["https://a.test/cart;jsessionid=1A2B3C?x=1", "https://a.test/cart;jsessionid=redacted?x=1"],
    ["https://jane:hunter2@a.test/x", "https://redacted@a.test/x"],
    [
      `https://a.test/login?next=${encodeURIComponent(`/reset?token=abc&x=1`)}`,
      `https://a.test/login?next=${encodeURIComponent("/reset?token=redacted&x=1")}`,
    ],
  ])("%s", (url, clean) => {
    expect(redactUrl(url)).toBe(clean);
    expect(redactUrl(clean)).toBe(clean);
  });

  it.each([
    `https://a.test/projects/${UUID}/issues/4821`,
    `https://a.test/projects?id=${UUID}&page=2`,
    "https://a.test/users/65f1c2b3a4d5e6f708192a3b", // Mongo
    "https://a.test/orders/01JGF8Z6Q4X7N2M9T5R3V1W0YK", // ULID
    "https://a.test/p/cm3x9k2v70001l508h4gq9z7b", // cuid
    "https://a.test/d/V1StGXR8_Z5jdHi6B-myT", // nanoid
    "https://a.test/blog/how-we-built-our-very-long-article-title-9f8e7d6c5b4a",
    "https://a.test/docs/getUserAccountSettingsForTeam2",
    "https://a.test/orders/ORD-2026-00123",
    "https://a.test/invites/42/edit",
    "https://a.test/reset-password/step2",
    "https://a.test/verify/email?plan=pro&team=acme-2026",
    `https://a.test/assets/index-${RANDOM}.js`,
    `https://a.test/_next/static/${HEX}/app.css?v=3`,
    "https://a.test/s?from=2026-12-31T14:00:00.000Z&to=20261231T150000Z",
    "https://myapp-git-main-9f3a7c1e5b2d48f60a1c3e5d7b9f2a4c.preview.test/home",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s",
  ])("keeps %s", (url) => {
    expect(redactUrl(url)).toBe(url);
  });

  it("reads an address inside another that ends in half an emoji", () => {
    for (const redact of [redactUrl, redactAssetUrl, redactSecrets]) {
      expect(redact("/x?next=/invite/X7K2P9/\uD83D")).toBe("/x?next=%2Finvite%2Fredacted%2F%EF%BF%BD");
      expect(redact("/x?next=/invite/X7K2P9/\u{1F600}")).toBe("/x?next=%2Finvite%2Fredacted%2F%F0%9F%98%80");
    }
  });

  it("stays quick on a hostile address", () => {
    const started = performance.now();
    for (const part of ["/a", "a-", "?a=/", "%2F", "a.", "-", "eyJaaaaaa.", "-eyJaaaaaa", "sk-", "//", "Aa1"]) {
      redactUrl(`https://a.test/${part.repeat(20_000)}`);
      redactSecrets(part.repeat(20_000));
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("redactAssetUrl", () => {
  it("takes a visitor's own token out of an image's address, and keeps what loads it", () => {
    expect(redactAssetUrl("https://a.test/me.png?access_token=abc&w=64")).toBe(
      "https://a.test/me.png?access_token=redacted&w=64",
    );
    expect(redactAssetUrl("https://a.test/invite/X7K2P9/qr.png")).toBe("https://a.test/invite/redacted/qr.png");
    for (const url of [
      "https://a.test/share/X7K2P9/photo.png",
      "https://a.test/i.png?sig=abc%2F&se=2026-12-31",
      "https://x.supabase.co/storage/v1/object/sign/a/b.png?token=eyJhbGciOiJIUzI1NiJ9.eyJ1cmwiOiJhIn0.bWFkZXVw",
      "/_next/image?url=%2Fhero.png&w=640&q=75",
    ])
      expect(redactAssetUrl(url)).toBe(url);
  });
});

describe("addresses in headers and bodies", () => {
  it("cleans them like the request's own", () => {
    expect(redactHeaders({ location: "/reset?t=a1b2c3d4e5f6", link: "<https://a.test/p?page=2>" })).toEqual({
      location: "/reset?t=redacted",
      link: "<https://a.test/p?page=2>",
    });
    expect(redactBody(`{"url":"https://a.test/invite/X7K2P9","id":"cm3x9k2v70001l508h4gq9z7b"}`)).toBe(
      `{"url":"https://a.test/invite/redacted","id":"cm3x9k2v70001l508h4gq9z7b"}`,
    );
  });
});

describe("redactSecrets", () => {
  it("cleans the addresses in a stack trace and leaves its files readable", () => {
    expect(
      redactSecrets("Failed https://a.test/api?token=abc123: at f (https://a.test/assets/index-BX3k9ZpQ.js:10:5)"),
    ).toBe("Failed https://a.test/api?token=redacted: at f (https://a.test/assets/index-BX3k9ZpQ.js:10:5)");
  });

  it("leaves long decimals and ids that are not cards alone", () => {
    for (const text of ["translate(0.4242424242424242)", "id 7242424242424242", "at 1798706261619 ms"])
      expect(redactSecrets(text)).toBe(text);
  });
});

describe("isSecretParam", () => {
  it("ignores case and separators", () => {
    for (const name of ["TOKEN", "id_token", "Api-Key", "x.amz.signature"]) expect(isSecretParam(name)).toBe(true);
    for (const name of ["id", "ref", "lang", "postcode"]) expect(isSecretParam(name)).toBe(false);
  });
});

describe("isSecretHeader & redactHeaders", () => {
  it("redacts standard auth, cookie and API key headers and leaves ordinary headers intact", () => {
    expect(isSecretHeader("Authorization")).toBe(true);
    expect(isSecretHeader("Cookie")).toBe(true);
    expect(isSecretHeader("Set-Cookie")).toBe(true);
    expect(isSecretHeader("X-Api-Key")).toBe(true);
    expect(isSecretHeader("Content-Type")).toBe(false);
    expect(isSecretHeader("X-Request-Id")).toBe(false);

    expect(
      redactHeaders({
        Authorization: "Bearer eyJ...",
        Cookie: "sid=abc",
        "Set-Cookie": "sid=xyz; HttpOnly",
        "X-API-Key": "sk_live_123",
        "Content-Type": "application/json",
        "X-Request-Id": "req_9f82a1c4",
      }),
    ).toEqual({
      authorization: "redacted",
      cookie: "redacted",
      "set-cookie": "redacted",
      "x-api-key": "redacted",
      "content-type": "application/json",
      "x-request-id": "req_9f82a1c4",
    });
  });

  it("supports custom header redaction rules (strings and regexes)", () => {
    const out = redactHeaders(
      { "X-Tenant-Secret-Id": "1", "X-Internal-User": "maya", "X-Trace": "abc", "Content-Type": "text/plain" },
      ["x-trace", /^x-internal-/i],
    );
    expect(out).toEqual({
      "x-tenant-secret-id": "redacted",
      "x-internal-user": "redacted",
      "x-trace": "redacted",
      "content-type": "text/plain",
    });
  });
});

describe("redactBody", () => {
  it("redacts secret JSON keys recursively while keeping non-secret fields like error code", () => {
    const raw = JSON.stringify({
      error: "Promo validation failed",
      code: "PROMO_EXPIRED",
      token: "tok_123",
      user: { password: "hunter2", name: "Maya", apiKey: "k_1" },
      items: [{ id: 1, sessionToken: "s_1" }],
    });
    expect(JSON.parse(redactBody(raw))).toEqual({
      error: "Promo validation failed",
      code: "PROMO_EXPIRED",
      token: "redacted",
      user: { password: "redacted", name: "Maya", apiKey: "redacted" },
      items: [{ id: 1, sessionToken: "redacted" }],
    });
  });

  it("redacts form-urlencoded bodies and review tokens in plain text, and truncates safely", () => {
    expect(redactBody("user=maya&password=secret&token=abc", undefined, "application/x-www-form-urlencoded")).toBe(
      "user=maya&password=redacted&token=redacted",
    );
    const review = "tfr_3q7XyZaBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789a";
    expect(redactBody(`hello ${review} world`)).toBe("hello redacted world");
    expect(redactBody("ab😀cd", 3)).toBe("ab");
  });
});

describe("redactBody beyond JSON and forms", () => {
  it("redacts secret pairs in GraphQL, XML, cut-short JSON and plain text", () => {
    expect(
      redactBody('mutation { login(user: "maya", password: "hunter2") { id } }', 8192, "application/graphql"),
    ).toBe('mutation { login(user: "maya", password: "redacted") { id } }');
    expect(
      redactBody(
        '<login><user>maya</user><password>x1</password><ns:token a="1">t</ns:token></login>',
        8192,
        "application/xml",
      ),
    ).toBe('<login><user>maya</user><password>redacted</password><ns:token a="1">redacted</ns:token></login>');
    // past the scan limit, or truncated by the server: no longer JSON that parses
    expect(redactBody('{"user":"maya","password":"hunter2","note":"cut sho', 8192, "application/json")).toBe(
      '{"user":"maya","password":"redacted","note":"cut sho',
    );
    expect(redactBody("Authorization: Bearer abc.def id=42 secret=s3", 8192, "text/plain")).toBe(
      "Authorization: redacted id=42 secret=redacted",
    );
  });

  it("redacts a form posted with no type of its own, and card fields in forms", () => {
    expect(redactBody("user=maya&password=hunter2", 8192)).toBe("user=maya&password=redacted");
    expect(redactBody("user=maya&password=hunter2", 8192, "text/plain;charset=UTF-8")).toBe(
      "user=maya&password=redacted",
    );
    expect(redactBody("card_number=4111111111111111&cvv=123&qty=2", 8192, "application/x-www-form-urlencoded")).toBe(
      "card_number=redacted&cvv=redacted&qty=2",
    );
  });

  it("redacts card numbers by value and one-time codes by name, and keeps timestamps and ids", () => {
    const raw = JSON.stringify({
      card: "4111 1111 1111 1111",
      note: "paid with 5555-5555-5555-4444 today",
      otpCode: "123456",
      code: "PROMO_EXPIRED",
      at: "1700000000000",
      orderId: "4111111111111112",
    });
    expect(JSON.parse(redactBody(raw))).toEqual({
      card: "redacted",
      note: "paid with redacted today",
      otpCode: "redacted",
      code: "PROMO_EXPIRED",
      at: "1700000000000",
      orderId: "4111111111111112",
    });
  });

  it("keeps a __proto__ field as a field and redacts what nests past the depth limit", () => {
    expect(JSON.parse(redactBody('{"__proto__":{"password":"x"},"ok":1}'))).toEqual(
      JSON.parse('{"__proto__":{"password":"redacted"},"ok":1}'),
    );
    const deep = `${'{"a":'.repeat(25)}"secret value"${"}".repeat(25)}`;
    expect(redactBody(deep)).not.toContain("secret value");
  });

  it("redacts text that would make a careless pattern backtrack, in linear time", () => {
    const started = performance.now();
    for (const body of ["x".repeat(65_536), "<a ".repeat(20_000), `"${"a".repeat(65_000)}`, "1".repeat(65_536)]) {
      redactBody(body, 8192, "text/plain");
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("scans at most the first 64 KB of a huge body", () => {
    const huge = `{"items":"${"x".repeat(200_000)}"}`;
    expect(redactBody(huge).length).toBeLessThanOrEqual(65_536);
  });
});

describe("redactHeaders names", () => {
  it("matches a custom pattern against the name as the page wrote it", () => {
    expect(redactHeaders({ "X-Tenant-Secret": "abc", Accept: "a" }, [/^X-Tenant-Secret/])).toEqual({
      "x-tenant-secret": "redacted",
      accept: "a",
    });
  });

  it("drops names that aren't header names or that a document store reserves", () => {
    expect(redactHeaders({ "": "v", _csrf: "x", $where: "y", "bad name": "z", "x-ok": "1" })).toEqual({ "x-ok": "1" });
  });
});

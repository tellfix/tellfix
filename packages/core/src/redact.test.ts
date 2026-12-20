import { describe, expect, it } from "vitest";
import { isSecretHeader, isSecretParam, redactBody, redactHeaders, redactUrl } from "./redact.ts";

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

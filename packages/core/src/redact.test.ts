import { describe, expect, it } from "vitest";
import { isSecretParam, redactUrl } from "./redact.ts";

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

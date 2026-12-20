import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFixedReports, fixedEndpoint, rememberReport, REMEMBERED_REPORTS_MAX } from "./fixed.ts";
import { tellfixTransport, type Report } from "./transport.ts";

const KEY = "pk_shop" as const;
const kept = () => JSON.parse(localStorage.getItem(`tellfix:reports:${KEY}`) ?? "[]") as string[];

function answer(body: unknown, status = 200) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("fixedEndpoint", () => {
  it("sits beside the ingest endpoint", () => {
    expect(fixedEndpoint("https://app.tellfix.app/ingest")).toBe("https://app.tellfix.app/ingest/fixed");
    expect(fixedEndpoint("https://api.example.com/ingest/")).toBe("https://api.example.com/ingest/fixed");
  });
});

describe("fetchFixedReports", () => {
  it("asks nothing while this browser has sent nothing", async () => {
    const fetchMock = answer({ fixed: [], forget: [], message: null });
    expect(await fetchFixedReports("https://x/ingest", KEY)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("counts the fixed ones, forgets what it is told to, and drops the fixed ones once dismissed", async () => {
    for (const id of ["a", "b", "c"]) rememberReport(KEY, id);
    const fetchMock = answer({ fixed: ["a", "b"], forget: ["c"], message: "Shipped!" });
    const fixed = await fetchFixedReports("https://x/ingest", KEY);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://x/ingest/fixed");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ projectKey: KEY, ids: ["a", "b", "c"] });
    expect(fixed).toMatchObject({ count: 2, message: "Shipped!" });
    expect(kept()).toEqual(["a", "b"]);
    fixed?.dismiss();
    expect(kept()).toEqual([]);
  });

  it("is null, keeping every id, when the backend can't answer", async () => {
    rememberReport(KEY, "a");
    answer({ error: "nope" }, 404);
    expect(await fetchFixedReports("https://x/ingest", KEY)).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("offline"))),
    );
    expect(await fetchFixedReports("https://x/ingest", KEY)).toBeNull();
    expect(kept()).toEqual(["a"]);
  });

  it("asks only about ids the backend takes, whatever storage holds", async () => {
    const stored = [...Array.from({ length: 25 }, (_, i) => `r${i}`), "x".repeat(101), 7];
    localStorage.setItem(`tellfix:reports:${KEY}`, JSON.stringify(stored));
    const fetchMock = answer({ fixed: [], forget: [], message: null });
    await fetchFixedReports("https://x/ingest", KEY);
    const { ids } = JSON.parse(String(fetchMock.mock.calls[0]?.[1].body)) as { ids: string[] };
    expect(ids).toHaveLength(REMEMBERED_REPORTS_MAX);
    expect(ids.at(-1)).toBe("r24");
  });

  it("keeps only the most recent reports", () => {
    for (let i = 0; i < REMEMBERED_REPORTS_MAX + 5; i++) rememberReport(KEY, `r${i}`);
    expect(kept()).toHaveLength(REMEMBERED_REPORTS_MAX);
    expect(kept().at(-1)).toBe(`r${REMEMBERED_REPORTS_MAX + 4}`);
    expect(kept()[0]).toBe("r5");
  });
});

describe("tellfixTransport", () => {
  const report: Report = {
    text: "broken",
    metadata: {
      url: "u",
      title: "t",
      viewport: { width: 1, height: 1 },
      devicePixelRatio: 1,
      userAgent: "x",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
  };

  it("remembers a bug report it sent, but not a feature request", async () => {
    const transport = tellfixTransport({ endpoint: "https://x/ingest", projectKey: KEY });
    answer({ id: "bug-1" }, 201);
    await transport.send(report);
    answer({ id: "idea-1" }, 201);
    await transport.send({ ...report, kind: "feature" });
    expect(kept()).toEqual(["bug-1"]);
  });
});

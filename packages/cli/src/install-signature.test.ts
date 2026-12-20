import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

// install.sh and install.ps1 check SHA256SUMS's Sigstore signature when
// cosign is installed. Here against a release on disk (file://) and a stub
// cosign, so every branch runs without the network: signed and verified,
// signed and refused, unsigned (releases before signing), and
// TELLFIX_REQUIRE_SIGNATURE=1 with no way to check.

const INSTALL = join(import.meta.dirname, "..", "install");
const VERSION = "9.9.9";
const IDENTITY = "https://github.com/tellfix/tellfix/.github/workflows/ci.yml@refs/heads/main";
const UNIX_FILES = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "linux-x64-musl", "linux-arm64-musl"].map(
  (name) => `tellfix-${name}.gz`,
);

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Setup {
  site: string;
  bin: string;
  stubs: string;
  masked: string;
  calls: string;
  ghCalls: string;
}

/** A release laid out as tellfix.app/cli serves it, and an empty bin. */
function release({ signed }: { signed: boolean }): Setup {
  const root = mkdtempSync(join(tmpdir(), "tellfix-install-sig-"));
  made.push(root);
  const site = join(root, "cli");
  const dir = join(site, `v${VERSION}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(site, "latest"), `${VERSION}\n`);
  const build = gzipSync(Buffer.from(`#!/bin/sh\necho ${VERSION}\n`));
  const sums: string[] = [];
  for (const file of [...UNIX_FILES, "tellfix-windows-x64.exe.gz"]) {
    writeFileSync(join(dir, file), build);
    sums.push(`${createHash("sha256").update(build).digest("hex")}  ${file}`);
  }
  writeFileSync(join(dir, "SHA256SUMS"), `${sums.join("\n")}\n`);
  if (signed) writeFileSync(join(dir, "SHA256SUMS.sigstore.json"), "{}\n");
  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  return {
    site,
    bin: join(root, "bin"),
    stubs,
    masked: join(root, "masked"),
    calls: join(root, "cosign-calls"),
    ghCalls: join(root, "gh-calls"),
  };
}

/** A cosign that records its arguments and passes or fails verify-blob. */
function stubCosign(setup: Setup, verifies: boolean): void {
  const script = join(setup.stubs, "cosign");
  writeFileSync(
    script,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> '${setup.calls}'\n${verifies ? "exit 0" : "echo 'Error: none of the expected identities matched' >&2\nexit 1"}\n`,
  );
  chmodSync(script, 0o755);
}

/** A gh CLI that records its arguments and passes or fails attestation verify. */
function stubGh(setup: Setup, verifies: boolean): void {
  const script = join(setup.stubs, "gh");
  writeFileSync(
    script,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> '${setup.ghCalls}'\n${verifies ? "exit 0" : "echo 'Error: no attestations found for subject' >&2\nexit 1"}\n`,
  );
  chmodSync(script, 0o755);
}

/** This machine's PATH without any real cosign or gh, with the stubs first. */
function path(setup: Setup): string {
  const dirs = [setup.stubs];
  let masked = 0;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    if (!existsSync(join(dir, "cosign")) && !existsSync(join(dir, "gh"))) {
      dirs.push(dir);
      continue;
    }
    const clean = join(setup.masked, `dir-${masked}`);
    masked += 1;
    if (!existsSync(clean)) {
      mkdirSync(clean, { recursive: true });
      for (const entry of readdirSync(dir)) {
        if (entry === "cosign" || entry === "gh") continue;
        symlinkSync(join(dir, entry), join(clean, entry));
      }
    }
    dirs.push(clean);
  }
  return dirs.join(delimiter);
}

function installSh(setup: Setup, env: Record<string, string> = {}) {
  const ran = spawnSync("sh", [join(INSTALL, "install.sh")], {
    encoding: "utf8",
    env: {
      HOME: process.env.HOME ?? tmpdir(),
      PATH: path(setup),
      TELLFIX_DOWNLOAD_URL: pathToFileURL(setup.site).href,
      TELLFIX_INSTALL_DIR: setup.bin,
      ...env,
    },
  });
  return { ...ran, installed: existsSync(join(setup.bin, "tellfix")) };
}

function cosignCalls(setup: Setup): string {
  return existsSync(setup.calls) ? readFileSync(setup.calls, "utf8") : "";
}

function ghCalls(setup: Setup): string {
  return existsSync(setup.ghCalls) ? readFileSync(setup.ghCalls, "utf8") : "";
}

describe("install.sh signature check", () => {
  it("checks the signature with cosign, against the release workflow's identity", () => {
    const setup = release({ signed: true });
    stubCosign(setup, true);
    const ran = installSh(setup);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.installed).toBe(true);
    expect(ran.stdout).toContain(`Verified the signature of tellfix ${VERSION} with cosign.`);
    const calls = cosignCalls(setup).split("\n");
    expect(calls[0]).toBe("verify-blob");
    expect(calls).toContain(IDENTITY);
    expect(calls).toContain("https://token.actions.githubusercontent.com");
  });

  it("refuses a release whose signature cosign rejects, and shows why", () => {
    const setup = release({ signed: true });
    stubCosign(setup, false);
    const ran = installSh(setup);
    expect(ran.status).toBe(1);
    expect(ran.installed).toBe(false);
    expect(ran.stderr).toContain("none of the expected identities matched");
    expect(ran.stderr).toContain(`cosign could not verify the signature of tellfix ${VERSION}`);
  });

  it("installs a release from before signing on its checksum alone", () => {
    const setup = release({ signed: false });
    stubCosign(setup, false);
    const ran = installSh(setup);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.installed).toBe(true);
    expect(ran.stdout).toContain(`tellfix ${VERSION} has no signature, so only its checksum is checked.`);
    expect(cosignCalls(setup)).toBe("");
  });

  it("with TELLFIX_REQUIRE_SIGNATURE=1, refuses a release with no signature", () => {
    const setup = release({ signed: false });
    stubCosign(setup, true);
    const ran = installSh(setup, { TELLFIX_REQUIRE_SIGNATURE: "1" });
    expect(ran.status).toBe(1);
    expect(ran.installed).toBe(false);
    expect(ran.stderr).toContain("has no signature to check");
  });

  it("with TELLFIX_REQUIRE_SIGNATURE=1, refuses to install without cosign", () => {
    const setup = release({ signed: true });
    const ran = installSh(setup, { TELLFIX_REQUIRE_SIGNATURE: "1" });
    expect(ran.status).toBe(1);
    expect(ran.installed).toBe(false);
    expect(ran.stderr).toContain("needs cosign");
  });

  it("without cosign, installs on the checksum and says cosign would check more", () => {
    const setup = release({ signed: true });
    const ran = installSh(setup);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.installed).toBe(true);
    expect(ran.stdout).toContain("install cosign to have the signature checked");
  });

  it("TELLFIX_SKIP_SIGNATURE=1 skips cosign, but not over TELLFIX_REQUIRE_SIGNATURE=1", () => {
    const setup = release({ signed: true });
    stubCosign(setup, false);
    const skipped = installSh(setup, { TELLFIX_SKIP_SIGNATURE: "1" });
    expect(skipped.status, skipped.stderr).toBe(0);
    expect(cosignCalls(setup)).toBe("");
    const required = installSh(setup, { TELLFIX_SKIP_SIGNATURE: "1", TELLFIX_REQUIRE_SIGNATURE: "1" });
    expect(required.status).toBe(1);
  });

  it("with TELLFIX_VERIFY_ATTESTATION=1, verifies the downloaded archive with gh against tellfix/tellfix", () => {
    const setup = release({ signed: false });
    stubGh(setup, true);
    const ran = installSh(setup, { TELLFIX_VERIFY_ATTESTATION: "1" });
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.installed).toBe(true);
    expect(ran.stdout).toContain(`Verified the build provenance attestation of tellfix ${VERSION} with gh.`);
    const calls = ghCalls(setup).trim().split("\n");
    expect(calls[0]).toBe("attestation");
    expect(calls[1]).toBe("verify");
    expect(calls[2]).toMatch(/tellfix-[a-z0-9-]+\.gz$/);
    expect(calls.slice(3)).toEqual(["--repo", "tellfix/tellfix"]);
  });

  it("with TELLFIX_VERIFY_ATTESTATION=1, refuses to install when gh rejects the attestation", () => {
    const setup = release({ signed: false });
    stubGh(setup, false);
    const ran = installSh(setup, { TELLFIX_VERIFY_ATTESTATION: "1" });
    expect(ran.status).toBe(1);
    expect(ran.installed).toBe(false);
    expect(ran.stderr).toContain("no attestations found for subject");
    expect(ran.stderr).toContain(`gh could not verify the build provenance attestation of tellfix ${VERSION}`);
  });

  it("with TELLFIX_VERIFY_ATTESTATION=1, refuses to install when gh is missing", () => {
    const setup = release({ signed: false });
    const ran = installSh(setup, { TELLFIX_VERIFY_ATTESTATION: "1" });
    expect(ran.status).toBe(1);
    expect(ran.installed).toBe(false);
    expect(ran.stderr).toContain("needs the GitHub CLI (gh)");
  });

  it("without TELLFIX_VERIFY_ATTESTATION=1, does not invoke gh even when installed", () => {
    const setup = release({ signed: false });
    stubGh(setup, false);
    const ran = installSh(setup);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.installed).toBe(true);
    expect(ghCalls(setup)).toBe("");
  });
});

// install.ps1 is Windows', but its signature check runs before anything
// Windows-only, so PowerShell 7 on any OS can run these branches.
const pwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

describe.skipIf(!pwsh)("install.ps1 signature check", () => {
  // PowerShell 7's Invoke-WebRequest has no file://, so the release is served.
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  async function installPs1(setup: Setup, env: Record<string, string> = {}) {
    server?.close();
    server = createServer((request, response) => {
      const file = join(setup.site, decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname));
      if (!file.startsWith(setup.site) || !existsSync(file)) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const child = spawn("pwsh", ["-NoProfile", "-NonInteractive", "-File", join(INSTALL, "install.ps1")], {
      env: {
        ...process.env,
        PATH: path(setup),
        TELLFIX_DOWNLOAD_URL: `http://127.0.0.1:${port}`,
        TELLFIX_INSTALL_DIR: setup.bin,
        ...env,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
    // PowerShell 7's ConciseView wraps long exception lines at 80 columns with ANSI codes and "     | " prefixes.
    const output = stripVTControlCharacters(`${stdout}${stderr}`).replace(/\r?\n\s*\|\s*/g, " ");
    return { status, stdout, stderr, output };
  }

  // A cold PowerShell process can take over five seconds on a busy CI runner.
  // One case starts it twice. Limit the longer timeout to these process tests.
  it("checks the signature with cosign, against the release workflow's identity", async () => {
    const setup = release({ signed: true });
    stubCosign(setup, true);
    const ran = await installPs1(setup);
    // The build is a stand-in, so on macOS or Linux it stops at running it.
    expect(ran.stdout).toContain(`Verified the signature of tellfix ${VERSION} with cosign.`);
    expect(cosignCalls(setup).split("\n")).toContain(IDENTITY);
  }, 20_000);

  it("refuses a release whose signature cosign rejects, and shows why", async () => {
    const setup = release({ signed: true });
    stubCosign(setup, false);
    const ran = await installPs1(setup);
    expect(ran.status).not.toBe(0);
    expect(ran.output).toContain("none of the expected identities matched");
    expect(ran.output).toContain(`cosign could not verify the signature of tellfix ${VERSION}`);
    expect(existsSync(join(setup.bin, "tellfix.exe"))).toBe(false);
  }, 20_000);

  it("installs a release from before signing on its checksum alone, unless a signature is required", async () => {
    const setup = release({ signed: false });
    stubCosign(setup, false);
    expect((await installPs1(setup)).stdout).toContain(
      `tellfix ${VERSION} has no signature, so only its checksum is checked.`,
    );
    const required = await installPs1(setup, { TELLFIX_REQUIRE_SIGNATURE: "1" });
    expect(required.status).not.toBe(0);
    expect(required.output).toContain("has no signature to check");
  }, 20_000);

  it("with TELLFIX_VERIFY_ATTESTATION=1, refuses to install when gh is missing", async () => {
    const missing = release({ signed: false });
    const noGh = await installPs1(missing, { TELLFIX_VERIFY_ATTESTATION: "1" });
    expect(noGh.status).not.toBe(0);
    expect(noGh.output).toContain("needs the GitHub CLI (gh)");
    expect(existsSync(join(missing.bin, "tellfix.exe"))).toBe(false);
  }, 20_000);

  it("with TELLFIX_VERIFY_ATTESTATION=1, refuses to install when gh rejects the attestation", async () => {
    const rejected = release({ signed: false });
    stubGh(rejected, false);
    const bad = await installPs1(rejected, { TELLFIX_VERIFY_ATTESTATION: "1" });
    expect(bad.status).not.toBe(0);
    expect(bad.output).toContain("no attestations found for subject");
    expect(bad.output).toContain(`gh could not verify the build provenance attestation of tellfix ${VERSION}`);
    expect(existsSync(join(rejected.bin, "tellfix.exe"))).toBe(false);
  }, 20_000);

  it("with TELLFIX_VERIFY_ATTESTATION=1, verifies the archive with gh against tellfix/tellfix", async () => {
    const valid = release({ signed: false });
    stubGh(valid, true);
    const ok = await installPs1(valid, { TELLFIX_VERIFY_ATTESTATION: "1" });
    expect(ok.stdout).toContain(`Verified the build provenance attestation of tellfix ${VERSION} with gh.`);
    const calls = ghCalls(valid).trim().split("\n");
    expect(calls[0]).toBe("attestation");
    expect(calls[1]).toBe("verify");
    expect(calls[2]).toMatch(/tellfix-windows-x64\.exe\.gz$/);
    expect(calls.slice(3)).toEqual(["--repo", "tellfix/tellfix"]);
  }, 20_000);
});

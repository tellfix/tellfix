// Releases the standalone CLI: builds it for every platform
// (scripts/binaries.ts) and puts it in the tellfix-cli R2 bucket, which
// tellfix.app serves at /cli/. The version is this package's; a version
// already in the bucket is left alone, so shipping a new CLI is bumping that
// version. `latest` moves last, once every file of the new version is there.
//
// CI runs it on main (the release-cli job, with CLOUDFLARE_API_TOKEN). By
// hand, logged in with `wrangler login`: pnpm -F @tellfix/cli release:binaries
// --force re-uploads a version that is already there.
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const BUCKET = "tellfix-cli"
const cli = join(import.meta.dirname, "..")
const { version } = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"))
const force = process.argv.includes("--force")
const buildOnly = process.argv.includes("--build")
const uploadOnly = process.argv.includes("--upload")

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
  }
}

function wrangler(args, options = {}) {
  return spawnSync("pnpm", ["exec", "wrangler", ...args], { cwd: cli, encoding: "utf8", ...options })
}

function put(key, file, contentType) {
  const ran = wrangler(["r2", "object", "put", `${BUCKET}/${key}`, "--remote", "--file", file, "--content-type", contentType], {
    stdio: "inherit",
  })
  if (ran.status !== 0) throw new Error(`Could not upload ${key}`)
}

/** Below 0, 0 or above 0 as version `a` is older than, the same as or newer
 *  than `b`. A pre-release (0.4.0-beta.1) comes before its release. */
function compareVersions(a, b) {
  const [coreA = "", ...preA] = a.split("-")
  const [coreB = "", ...preB] = b.split("-")
  const numbersA = coreA.split(".").map(Number)
  const numbersB = coreB.split(".").map(Number)
  for (let i = 0; i < 3; i++) {
    const diff = (numbersA[i] ?? 0) - (numbersB[i] ?? 0)
    if (diff !== 0) return diff
  }
  if (preA.length === 0 || preB.length === 0) return preB.length - preA.length
  return preA.join("-").localeCompare(preB.join("-"), "en", { numeric: true })
}

/** The version /cli/latest names, or null before the first release. */
function currentLatest() {
  const latest = wrangler(["r2", "object", "get", `${BUCKET}/latest`, "--remote", "--pipe"], { stdio: ["ignore", "pipe", "pipe"] })
  if (latest.status === 0) return latest.stdout.trim()
  if (/specified key does not exist/i.test(latest.stderr)) return null
  process.stderr.write(latest.stderr)
  throw new Error("Could not read /cli/latest")
}

/** Points /cli/latest at this version, last, once all of it is there. Only
 *  ever forward: a rerun of an older release leaves a newer one in place.
 *  Returns the version latest names afterwards. */
function moveLatest() {
  const current = currentLatest()
  if (current !== null && compareVersions(version, current) <= 0) return current
  const latest = join(mkdtempSync(join(tmpdir(), "tellfix-cli-")), "latest")
  writeFileSync(latest, `${version}\n`)
  put("latest", latest, "text/plain; charset=utf-8")
  return version
}

// Released, or not yet; anything else (a network error, a refused token)
// stops here rather than rebuilding a version that may be out already.
if (!uploadOnly) {
  const released = wrangler(["r2", "object", "get", `${BUCKET}/v${version}/SHA256SUMS`, "--remote", "--pipe"], {
    stdio: ["ignore", "ignore", "pipe"],
  })
  if (released.status !== 0 && !/specified key does not exist/i.test(released.stderr)) {
    process.stderr.write(released.stderr)
    throw new Error(`Could not tell whether tellfix ${version} is released`)
  }
  if (released.status === 0 && !force) {
    // A release that failed after its files but before `latest` finishes here.
    const latest = moveLatest()
    setOutput("released", "false")
    console.log(`tellfix ${version} is already released, and /cli/latest is ${latest}. Bump packages/cli's version to release a new one.`)
    process.exit(0)
  }

  execFileSync("pnpm", ["run", "build:binaries"], { cwd: cli, stdio: "inherit" })
  setOutput("released", "true")
  if (buildOnly) process.exit(0)
}

const built = join(cli, "dist-bin")
for (const name of readdirSync(built).filter((file) => file.endsWith(".gz"))) {
  put(`v${version}/${name}`, join(built, name), "application/gzip")
}
put(`v${version}/SHA256SUMS`, join(built, "SHA256SUMS"), "text/plain; charset=utf-8")

const bundle = join(built, "SHA256SUMS.sigstore.json")
if (existsSync(bundle)) {
  put(`v${version}/SHA256SUMS.sigstore.json`, bundle, "application/json; charset=utf-8")
} else if (uploadOnly) {
  throw new Error("Missing SHA256SUMS.sigstore.json; sign SHA256SUMS before uploading")
}

const latest = moveLatest()
console.log(`Released tellfix ${version}: https://tellfix.app/cli/v${version}/ (/cli/latest is ${latest})`)

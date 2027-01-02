# Releasing @tellfix/web and @tellfix/cli to npm

CI publishes both packages. There is no npm token: npm trusts the
`publish-npm` job in `.github/workflows/ci.yml` through
[trusted publishing](https://docs.npmjs.com/trusted-publishers).

## To release

1. In a pull request, bump `version` in `packages/web/package.json`,
   `packages/cli/package.json`, or both.
2. Merge it. On main, once `deploy-gate` passes (`checks`, `test`, `build`,
   `e2e`, and `frameworks` when it ran), `publish-npm` runs
   `node scripts/publish-npm.mjs`. Every
   push to main asks npm whether a version is new (`npm-pending`), so if the
   bump's own run fails, the next green run on main publishes it; to publish
   sooner, rerun the failed jobs.
3. Watch the `publish-npm` job. For each package whose version npm doesn't
   have yet, it builds the package, packs it with pnpm (which applies
   `publishConfig`, so the web package's exports point at `dist/`), checks the
   tarball and runs `npm publish` with a provenance attestation. A version
   npm already has is skipped, so reruns and merges that don't bump a version
   publish nothing. A package that fails doesn't stop the other one.
4. Check `npm view @tellfix/web version license` and
   `npm view @tellfix/cli version license`. Both should report the intended
   version and MIT. Run `npx @tellfix/cli --version` to check the installed CLI.

The pack step checks the MIT declaration and compares each archive's
`LICENSE` with the package's file. It also checks the web SDK's
`THIRD_PARTY_NOTICES`. When adding bundled code or assets, review their
licences and update the notices before publishing.

A bump to `packages/cli` also releases the standalone CLI at tellfix.app/cli
(the `release-cli` job). Every push to main checks whether that version is
there and `/cli/latest` names it (`cli-pending`), so if a standalone CLI
release fails, the next green run on main ships or finishes it.

To see what would be published without publishing:
`node scripts/publish-npm.mjs --dry-run`.

## By hand, when Actions is down

Logged in with `npm login` as an owner of the `tellfix` org, on a clean
checkout of `origin/main`:

```sh
TELLFIX_RELEASE=publish pnpm release
```

It runs `pnpm verify`, then the same `scripts/publish-npm.mjs`, which
refuses a working tree with changes or one not at `origin/main`. npm asks for
your two-factor code: the packages' "disallow tokens" setting (below) still
allows an interactive publish with 2FA. There is no provenance on a publish by
hand.

## How npm is set up

- Each package on npmjs.com, Settings > Trusted Publisher > GitHub Actions:
  organization `tellfix`, repository `tellfix`, workflow `ci.yml`,
  environment `npm`. The job must run on a GitHub-hosted runner
  (`ubuntu-latest`); npm doesn't take Blacksmith or other self-hosted ones.
- Each package, Settings > Publishing access: "Require two-factor
  authentication and disallow tokens". Trusted publishing still works.
- The `npm` environment in the GitHub repository settings, limited to `main`.
- Provenance: every CI publish carries one (`--provenance`; trusted
  publishing from a public repository attests it anyway). It needs each
  package.json's `repository.url` to name this repository.

# Releasing the self-hosted app

A release of the app is a tag and a GitHub release, `self-hosted-v<version>`,
on a commit of `main`. It is source only: people build it with `compose.yaml`
([self-hosting](self-hosting.md#docker-with-postgres)). It has its own version,
separate from the npm packages, the MCP server, the mobile SDKs and the
WordPress plugin (whose `wordpress-v*` tags publish it). Pushing a
`self-hosted-v*` tag starts no workflow, so it deploys and publishes nothing.

1. Pick a commit on `main` whose CI run passed.
2. On a clean clone of that exact commit, follow the Docker steps in
   [self-hosting](self-hosting.md#docker-with-postgres) through to a report in
   the inbox, with made-up data.
3. Write notes that say what was tested, what it needs and its known limits.
4. Once a maintainer approves, publish. Never move or reuse a published tag;
   fix a bad release with a new version.

   ```sh
   gh release create self-hosted-v<version> --repo tellfix/tellfix \
     --target <full commit SHA> --title "Tellfix self-hosted <version>" \
     --notes-file <notes.md>
   ```

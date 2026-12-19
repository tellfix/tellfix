# Releasing @tellfix/web and @tellfix/cli to npm

CI publishes both packages. There is no npm token: npm trusts the
`publish-npm` job in `.github/workflows/ci.yml` through
[trusted publishing](https://docs.npmjs.com/trusted-publishers).

## To release

1. In a pull request, bump `version` in `packages/web/package.json`,
   `packages/cli/package.json`, or both.
2. Merge it. On main, once `checks`, `test`, `build`, `e2e` (and `frameworks`
   when it ran) pass, `publish-npm` runs `node scripts/publish-npm.mjs`.
3. Watch the `publish-npm` job. For each package whose version npm doesn't
   have yet, it builds the package, packs it with pnpm (which applies
   `publishConfig`, so the web package's exports point at `dist/`), checks the
   tarball and runs `npm publish`. A version npm already has is skipped, so
   reruns and merges that don't bump a version publish nothing.
4. Check: `npm view @tellfix/web version`, `npx @tellfix/cli --version`.

A bump to `packages/cli` also releases the standalone CLI at tellfix.app/cli
(the `release-cli` job).

To see what would be published without publishing:
`node scripts/publish-npm.mjs --dry-run`.

## By hand, when Actions is down

Logged in with `npm login` as an owner of the `tellfix` org, on a clean
checkout of `origin/main`:

```sh
TELLFIX_RELEASE=publish pnpm release
```

It runs `pnpm verify`, then the same `scripts/publish-npm.mjs`. This only
works while token publishing is allowed on the packages (see below).

## How npm is set up

- Each package on npmjs.com, Settings > Trusted Publisher > GitHub Actions:
  organization `tellfix`, repository `tellfix`, workflow `ci.yml`,
  environment `npm`. The job must run on a GitHub-hosted runner
  (`ubuntu-latest`); npm doesn't take Blacksmith or other self-hosted ones.
- Each package, Settings > Publishing access: "Require two-factor
  authentication and disallow tokens". Trusted publishing still works.
- The `npm` environment in the GitHub repository settings, limited to `main`.
- Provenance is not turned on yet; the repository is public, so it can be.

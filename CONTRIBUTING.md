# Contributing

Thanks for helping improve `@ssojet/express`. Please open an issue before
starting a large change.

## Setup

Requires Node.js 20+ and pnpm (the version is pinned in `package.json`).

```bash
corepack enable
pnpm install --frozen-lockfile
```

## Checks (the same ones CI runs)

```bash
pnpm check            # Biome lint + format check
pnpm typecheck
pnpm build
pnpm test:coverage
pnpm check:cjs && pnpm check:esm
pnpm check:package    # publint + are-the-types-wrong
```

`pnpm format` fixes formatting.

## Pull requests

- Branch from `main`; changes land by pull request only.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for the PR title. CI lints it.
  `fix:` makes a patch release, `feat:` a minor release. `docs:`, `chore:`, `ci:` and `test:` do not release.
- Add or update tests. Login logic belongs in `@ssojet/server-js`, not here: this package is an Express adapter only.
- Never commit secrets. Tests use a mock identity provider and need no credentials.

## Releases

Releases are automated with release-please and published to npm with
provenance from GitHub Actions. Never publish from a laptop.

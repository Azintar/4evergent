#!/usr/bin/env bash
# 4evergent local development script.
#
# Mirrors CI's `validate` job (.github/workflows/ci.yml) so a green run here
# means the same checks passed locally: frozen-lockfile install, build,
# packed-CLI verification, OpenAPI check, lint, typecheck, and test, in CI
# order. The install is frozen, so this script never rewrites pnpm-lock.yaml.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Installing dependencies (frozen lockfile)"
pnpm install --frozen-lockfile

echo "==> Building packages"
pnpm build

echo "==> Verifying packed CLI install"
# Same steps as CI's "Verify packed CLI install": pack the CLI, install the
# tarball into a scratch prefix, and check the installed bin reports the
# package version.
cli_pack_dir="$(mktemp -d)"
trap 'rm -rf "$cli_pack_dir"' EXIT
mkdir -p "$cli_pack_dir/cli-pack"
pnpm --filter @4evergent/cli pack --pack-destination "$cli_pack_dir/cli-pack"
npm install --prefix "$cli_pack_dir/cli-install" "$cli_pack_dir"/cli-pack/*.tgz
expected="$(node -p "require('./apps/cli/package.json').version")"
actual="$("$cli_pack_dir/cli-install/node_modules/.bin/4evergent" --version)"
test "$actual" = "$expected"

echo "==> Validating OpenAPI document"
node scripts/check-openapi.mjs

echo "==> Linting"
pnpm exec eslint .

echo "==> Type checking"
pnpm typecheck

echo "==> Running tests"
pnpm test

echo "Done."

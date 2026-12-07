# Dependency and Third-Party Source Audit

## Runtime

The published library and CLI entrypoints use Node.js standard library modules plus two runtime npm dependencies:

- ajv 8.20.0: JSON Schema 2020-12 validation in lib/governance-validator.mjs, which lib/governance-executor.mjs, lib/credential-contract.mjs, bin/wsg-validate.mjs, and bin/wsg-tidy.mjs also load.
- ajv-formats 3.0.1: date-time and related format checks for the same validator.

Both are declared under `dependencies` and pinned by package-lock.json, so an install from the npm tarball or a Git checkout followed by `npm ci` gets them. Earlier revisions listed them only under `devDependencies`; an installed package then failed to import the validator, executor, and credential contract with `ERR_MODULE_NOT_FOUND`.

tests/api-contract.test.mjs fails when a module under lib/ or bin/ imports a package that is not a runtime dependency.

## Development

The test suite uses `node --test` and needs no extra development dependency. CI runs `npm ci` before `npm test`, `npm pack --dry-run`, and `git diff --check`.

## Upgrade rule

Dependency upgrades must keep the public boundary green, avoid real machine data in fixtures, and add a regression test if validation behavior changes. Do not add a dependency that reads credentials, sends telemetry, or writes outside the caller-authorized roots.

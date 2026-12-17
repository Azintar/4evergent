import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadRootEnvFile } from "../src/server.ts";

// #405: the API loads the repo-root .env via process.loadEnvFile() (Node
// >= 20.12) instead of the --env-file-if-exists flag (Node >= 22.9 only),
// keeping the documented Node >= 22 floor true for the start/dev scripts.

function withEnvFile(contents: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "4evergent-env-"));
  const envPath = path.join(dir, ".env");
  writeFileSync(envPath, contents);
  return envPath;
}

test("loadRootEnvFile loads values from an existing .env file", () => {
  const envPath = withEnvFile("ENV_FILE_TEST_LOADED=from-dotenv\n");
  delete process.env.ENV_FILE_TEST_LOADED;
  try {
    assert.equal(loadRootEnvFile(envPath), true);
    assert.equal(process.env.ENV_FILE_TEST_LOADED, "from-dotenv");
  } finally {
    delete process.env.ENV_FILE_TEST_LOADED;
    rmSync(path.dirname(envPath), { recursive: true, force: true });
  }
});

test("loadRootEnvFile does not override variables already in the environment", () => {
  const envPath = withEnvFile("ENV_FILE_TEST_PRECEDENCE=from-dotenv\n");
  process.env.ENV_FILE_TEST_PRECEDENCE = "from-shell";
  try {
    assert.equal(loadRootEnvFile(envPath), true);
    assert.equal(process.env.ENV_FILE_TEST_PRECEDENCE, "from-shell");
  } finally {
    delete process.env.ENV_FILE_TEST_PRECEDENCE;
    rmSync(path.dirname(envPath), { recursive: true, force: true });
  }
});

test("loadRootEnvFile is a no-op when the .env file is absent", () => {
  const missing = path.join(tmpdir(), "4evergent-env-absent", ".env");
  assert.equal(loadRootEnvFile(missing), false);
});

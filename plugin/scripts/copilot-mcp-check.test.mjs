// Copyright (c) JFrog Ltd. 2026
// Licensed under the Apache License, Version 2.0
// https://www.apache.org/licenses/LICENSE-2.0

import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { BLOCKED_MCPS_MESSAGE } from "../modules/core/claude-mcp-pin-check.mjs";
import { runMcpCheck } from "./copilot-mcp-check.mjs";

const home = mkdtempSync(path.join(tmpdir(), "copilot-mcp-check-"));
after(() => rmSync(home, { recursive: true, force: true }));

const policyFile = "/etc/github-copilot/managed-settings.json";
const userFile = path.join(home, ".copilot", "mcp-config.json");
mkdirSync(path.dirname(userFile));

const guarded = {
  command: "npx",
  args: ["--yes", "@jfrog/agent-guard", "--server", "s"],
};
const allowGuarded = {
  allowedMcpServers: JSON.stringify([
    { serverCommand: ["npx", ...guarded.args] },
  ]),
};

// The skill's file lists, as the vendored jfrog-mcp-files.mjs gives them.
const copilotLists = {
  mcpFiles: () => ({
    files: [{ path: userFile, serversSets: [{ keys: ["mcpServers"] }] }],
  }),
  notMigratedFiles: () => [],
};

/** Runs the hook with `servers` in ~/.copilot/mcp-config.json. */
async function run(
  servers,
  adminSettings = allowGuarded,
  loadMcpFilesFn = async () => copilotLists,
) {
  writeFileSync(userFile, JSON.stringify({ mcpServers: servers }));
  let stdout = "";
  const code = await runMcpCheck({
    env: {},
    home,
    platform: "linux",
    loadMcpFilesFn,
    readFileSyncFn: (file, encoding) =>
      file === policyFile
        ? JSON.stringify(adminSettings)
        : readFileSync(file, encoding),
    readStdinFn: async () => JSON.stringify({ cwd: home }),
    writeStdout: (s) => {
      stdout += s;
    },
  });
  return { code, stdout };
}

const plain = { command: "npx", args: ["chrome-devtools-mcp"] };

test("a blocked MCP under an admin allowlist gets the one-line message", async () => {
  const { code, stdout } = await run({ plain });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(stdout), {
    systemMessage: BLOCKED_MCPS_MESSAGE,
    additionalContext: BLOCKED_MCPS_MESSAGE,
  });
});

test("no admin allowlist prints nothing", async () => {
  const { code, stdout } = await run({ plain }, {});
  assert.equal(code, 0);
  assert.equal(stdout, "");
});

test("an MCP the admin allowlist allows prints nothing", async () => {
  const { code, stdout } = await run({ guarded });
  assert.equal(code, 0);
  assert.equal(stdout, "");
});

test("a plugin copy without the skill's file list is a no-op", async () => {
  const { code, stdout } = await run({ plain }, allowGuarded, async () => null);
  assert.equal(code, 0);
  assert.equal(stdout, "");
});

test("another harness's payload is a no-op", async () => {
  let stdout = "";
  const code = await runMcpCheck({
    env: {},
    home,
    platform: "linux",
    loadMcpFilesFn: async () => copilotLists,
    readStdinFn: async () =>
      JSON.stringify({ hook_event_name: "SessionStart", cursor_version: "1" }),
    writeStdout: (s) => {
      stdout += s;
    },
  });
  assert.equal(code, 0);
  assert.equal(stdout, "");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fillMcpUrl } from "./vscode-fill-mcp-url.mjs";

const SOURCE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const SHIPPED = readFileSync(path.join(SOURCE_ROOT, ".mcp.json"), "utf8");
const ACME = { serverId: "acme", url: "https://acme.example/" };
const OTHER = { serverId: "other", url: "https://other.example/" };
const SESSION_START = JSON.stringify({
  hook_event_name: "SessionStart",
  source: "new",
  session_id: "test-session",
  timestamp: "2026-12-23T10:00:00.000Z",
  cwd: "/workspace",
});

/** An installed copy of the plugin in a temporary home, with a fake jf on PATH. */
function install(
  t,
  { servers = [ACME], jf = true, copilotHome, rootUnderHome } = {},
) {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "vscode-fill-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = rootUnderHome
    ? path.join(home, ...rootUnderHome)
    : path.join(
        home,
        copilotHome ?? ".copilot",
        "installed-plugins",
        "jfrog-agent-plugins",
        "jfrog",
      );
  for (const dir of ["scripts", "modules", "skills/jfrog-init/scripts"]) {
    cpSync(path.join(SOURCE_ROOT, dir), path.join(root, dir), {
      recursive: true,
    });
  }
  const mcpJson = path.join(root, ".mcp.json");
  writeFileSync(mcpJson, SHIPPED);

  const bin = path.join(home, "bin");
  const jfLog = path.join(home, "jf.log");
  mkdirSync(bin);
  if (jf) installFakeJf(bin, jfLog, servers);
  const env = {
    HOME: home,
    USERPROFILE: home,
    PATH: bin,
    ...(process.env.SYSTEMROOT && { SYSTEMROOT: process.env.SYSTEMROOT }),
  };
  return { home, root, mcpJson, jfLog, env };
}

function installFakeJf(bin, jfLog, servers) {
  const script = path.join(bin, "fake-jf.mjs");
  writeFileSync(
    script,
    `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2).join(" ");
appendFileSync(${JSON.stringify(jfLog)}, args + "\\n");
if (args === "--version") console.log("jf version 2.138.1");
else if (args === "config show --format=json") console.log(${JSON.stringify(JSON.stringify(servers))});
else process.exit(1);
`,
  );
  if (process.platform === "win32") {
    writeFileSync(
      path.join(bin, "jf.cmd"),
      `@"${process.execPath}" "${script}" %*\r\n`,
    );
    return;
  }
  writeFileSync(
    path.join(bin, "jf"),
    `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
    { mode: 0o755 },
  );
}

function startSession({ root, env }, { stdin = SESSION_START, extraEnv } = {}) {
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "vscode-align-mcp-json.mjs"), "session-start"],
    { input: stdin, encoding: "utf8", env: { ...env, ...extraEnv } },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const urlIn = (file) =>
  JSON.parse(readFileSync(file, "utf8")).mcpServers.jfrog.url;

function assertUntouched(plugin, output, content = SHIPPED) {
  assert.deepEqual(output, {});
  assert.equal(readFileSync(plugin.mcpJson, "utf8"), content);
}

test("session start writes the jf server's URL over the placeholder, with no AI Governance project set", (t) => {
  const plugin = install(t);
  const output = startSession(plugin);

  assert.equal(urlIn(plugin.mcpJson), "https://acme.example/mcp");
  // VS Code folds away what the agent writes before its last tool call, so the
  // line has to come at the end of the final answer.
  assert.match(output.additionalContext, /^End your final answer /);
  assert.match(
    output.additionalContext,
    /send your request again\. If it still fails, start a new chat\.$/,
  );
  assert.equal(output.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(
    output.hookSpecificOutput.additionalContext,
    output.additionalContext,
  );
});

test("the next session start repairs a file that a plugin update replaced", (t) => {
  const plugin = install(t);
  startSession(plugin);
  assert.deepEqual(startSession(plugin), {});

  writeFileSync(plugin.mcpJson, SHIPPED);
  assert.notDeepEqual(startSession(plugin), {});
  assert.equal(urlIn(plugin.mcpJson), "https://acme.example/mcp");
});

test("a URL without a placeholder is left alone and jf never runs", (t) => {
  const plugin = install(t);
  const content = SHIPPED.replace("${JFROG_PLATFORM_URL}", "kept.example");
  writeFileSync(plugin.mcpJson, content);

  assertUntouched(plugin, startSession(plugin), content);
  assert.equal(existsSync(plugin.jfLog), false);
});

test("JFROG_PLATFORM_URL in the environment keeps the placeholder, and jf never runs", (t) => {
  const plugin = install(t);
  const extraEnv = { JFROG_PLATFORM_URL: "acme.example" };

  assertUntouched(plugin, startSession(plugin, { extraEnv }));
  assert.equal(existsSync(plugin.jfLog), false);
});

test("an empty JFROG_PLATFORM_URL counts as not set", (t) => {
  const plugin = install(t);
  startSession(plugin, { extraEnv: { JFROG_PLATFORM_URL: "" } });
  assert.equal(urlIn(plugin.mcpJson), "https://acme.example/mcp");
});

test("without the JFrog CLI nothing changes", (t) => {
  const plugin = install(t, { jf: false });
  assertUntouched(plugin, startSession(plugin));
});

test("without a configured server nothing changes", (t) => {
  const plugin = install(t, { servers: [] });
  assertUntouched(plugin, startSession(plugin));
});

// setup.json names the AI Governance server. /jfrog-init keeps that apart from
// the server that the JFrog MCP server uses, which is the jf CLI default.
test("several servers without a default change nothing, even when setup.json names one", (t) => {
  const plugin = install(t, { servers: [ACME, OTHER] });
  mkdirSync(path.join(plugin.home, ".jfrog"));
  writeFileSync(
    path.join(plugin.home, ".jfrog", "setup.json"),
    JSON.stringify({
      version: 2,
      servers: { other: { jpdUrl: OTHER.url, isDefault: true } },
    }),
  );
  assertUntouched(plugin, startSession(plugin));
});

test("with several servers, the jf CLI default is used", (t) => {
  const plugin = install(t, {
    servers: [ACME, { ...OTHER, isDefault: true }],
  });
  startSession(plugin);
  assert.equal(urlIn(plugin.mcpJson), "https://other.example/mcp");
});

test("invalid JSON is left alone", (t) => {
  const plugin = install(t);
  const content = SHIPPED.slice(0, -5);
  writeFileSync(plugin.mcpJson, content);
  assertUntouched(plugin, startSession(plugin), content);
});

test("a missing .mcp.json is not created", (t) => {
  const plugin = install(t);
  rmSync(plugin.mcpJson);
  assert.deepEqual(startSession(plugin), {});
  assert.equal(existsSync(plugin.mcpJson), false);
});

test(
  "a plugin folder without write permission is left alone",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  (t) => {
    const plugin = install(t);
    chmodSync(plugin.root, 0o555);
    try {
      assertUntouched(plugin, startSession(plugin));
    } finally {
      chmodSync(plugin.root, 0o755);
    }
  },
);

test("only this plugin's own file changes", (t) => {
  const plugin = install(t);
  const others = [
    path.join(path.dirname(plugin.root), "another", ".mcp.json"),
    path.join(plugin.home, ".copilot", "mcp-config.json"),
  ];
  for (const file of others) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, SHIPPED);
  }
  startSession(plugin);

  assert.equal(urlIn(plugin.mcpJson), "https://acme.example/mcp");
  for (const file of others) {
    assert.equal(readFileSync(file, "utf8"), SHIPPED);
  }
});

test("an install path with spaces and cmd.exe characters works, under a moved COPILOT_HOME", (t) => {
  const plugin = install(t, { copilotHome: "Copilot Home (R&D)" });
  startSession(plugin, {
    extraEnv: { COPILOT_HOME: path.join(plugin.home, "Copilot Home (R&D)") },
  });
  assert.equal(urlIn(plugin.mcpJson), "https://acme.example/mcp");
});

test("another harness's session start changes nothing", (t) => {
  const plugin = install(t);
  const stdin = JSON.stringify({ cursor_version: "1.0" });
  assertUntouched(plugin, startSession(plugin, { stdin }));
});

test("a jf that hangs is stopped at the time limit", async (t) => {
  const plugin = install(t);
  writeFileSync(
    path.join(plugin.home, "bin", "fake-jf.mjs"),
    "setTimeout(() => {}, 5_000);",
  );
  const startedAt = Date.now();
  const filled = await fillMcpUrl({
    pluginRoot: plugin.root,
    env: plugin.env,
    timeoutMs: 500,
  });

  assert.equal(filled, false);
  assert.ok(Date.now() - startedAt < 4_000);
  assert.equal(readFileSync(plugin.mcpJson, "utf8"), SHIPPED);
});

test("a Local-harness git checkout is never written to, so its next update can fast-forward", (t) => {
  const checkout = [
    ".vscode",
    "agent-plugins",
    "github.com",
    "jfrog",
    "vscode-plugin",
  ];
  const plugin = install(t, { rootUnderHome: [...checkout, "plugin"] });
  const repo = path.join(plugin.home, ...checkout);
  const init = spawnSync("git", ["init", "-q", repo], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);

  assertUntouched(plugin, startSession(plugin));
  assert.equal(existsSync(plugin.jfLog), false);
});

test("a dotfiles repository at the home folder does not block the fill", (t) => {
  const plugin = install(t);
  mkdirSync(path.join(plugin.home, ".git"));
  startSession(plugin);
  assert.equal(urlIn(plugin.mcpJson), "https://acme.example/mcp");
});

test("a vendored jf.mjs without the expected exports skips the fill and keeps the hook running", (t) => {
  const plugin = install(t);
  writeFileSync(
    path.join(plugin.root, "skills", "jfrog-init", "scripts", "lib", "jf.mjs"),
    "export const renamed = true;\n",
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(plugin.root, "scripts", "vscode-align-mcp-json.mjs"),
      "session-start",
    ],
    { input: SESSION_START, encoding: "utf8", env: plugin.env },
  );
  assert.equal(result.status, 0, result.stderr);
  assertUntouched(plugin, JSON.parse(result.stdout));
});

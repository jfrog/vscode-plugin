#!/usr/bin/env node

// Copyright (c) JFrog Ltd. 2026
// Licensed under the Apache License, Version 2.0
// https://www.apache.org/licenses/LICENSE-2.0

import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const pluginRoot = path.join(repoRoot, "plugin");
const adapter = path.join(pluginRoot, "modules", "copilot-session-start.mjs");
const alignAdapter = path.join(
  pluginRoot,
  "scripts",
  "vscode-align-mcp-json.mjs",
);
const hooksFile = path.join(pluginRoot, "hooks", "hooks.json");
const manifestFile = path.join(pluginRoot, ".claude-plugin", "plugin.json");
const marketplaceFile = path.join(repoRoot, "marketplace.json");
const expectedCommand =
  'node "${CLAUDE_PLUGIN_ROOT}/modules/copilot-session-start.mjs" package-resolution';
const expectedAlignCommand =
  'node "${CLAUDE_PLUGIN_ROOT}/scripts/vscode-align-mcp-json.mjs" session-start';

// Anything a developer or CI step may already have exported that would steer
// the hook away from the behaviour under test — a kill switch or a redirected
// JFrog home turns these checks red for reasons that have nothing to do with
// the assembly.
const STRIPPED_ENV = [
  "JF_AGENT_PACKAGE_RESOLUTION_DISABLE",
  "JF_AGENT_PACKAGE_RESOLUTION_ENABLED",
  "JF_AGENT_PACKAGE_RESOLUTION_LOG_LEVEL",
  "JF_AGENT_PACKAGE_RESOLUTION_LOG_FILE",
  "JF_AGENT_IDENTITY_PROBE",
  "JFROG_AGENT_HOOKS_LOG_FILE",
  "JFROG_CLI_HOME_DIR",
];

const failures = [];

/** Run the vendored adapter against a throwaway HOME and return its stdout JSON. */
function runAdapter(home, extraEnv = {}) {
  const env = { ...process.env, HOME: home, PATH: "", ...extraEnv };
  for (const key of STRIPPED_ENV) {
    if (!(key in extraEnv)) delete env[key];
  }
  const stdout = execFileSync(
    process.execPath,
    [adapter, "package-resolution"],
    {
      encoding: "utf8",
      env,
      input: JSON.stringify({
        hook_event_name: "SessionStart",
        session_id: "validation",
        source: "new",
        cwd: repoRoot,
      }),
    },
  );
  return JSON.parse(stdout);
}

function writeAgentsConf(home, config) {
  const jfrogHome = path.join(home, ".jfrog");
  mkdirSync(jfrogHome, { recursive: true });
  writeFileSync(
    path.join(jfrogHome, "agents-conf.json"),
    JSON.stringify(config),
  );
}

/** Minimal `jf` stand-in: only `jf config export` is needed to form an identity. */
function installFakeJf(home, { url = "https://validation.jfrog.io" } = {}) {
  const binDir = path.join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const blob = Buffer.from(
    JSON.stringify({
      url,
      accessToken: "validation-token",
      serverId: "validation",
    }),
  ).toString("base64");
  const jf = path.join(binDir, "jf");
  writeFileSync(
    jf,
    `#!/bin/sh\nif [ "$1" = "config" ] && [ "$2" = "export" ]; then printf %s '${blob}'; exit 0; fi\nexit 1\n`,
    { mode: 0o755 },
  );
  return binDir;
}

// resolver.mjs refuses to verify a repo over a non-HTTPS platform URL (never
// send credentials in cleartext), so the fake Artifactory must terminate TLS —
// a plain http server would make every verify attempt fail closed.
function generateSelfSignedCert(dir) {
  const keyPath = path.join(dir, "fake-artifactory-key.pem");
  const certPath = path.join(dir, "fake-artifactory-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-days",
      "1",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );
  return { keyPath, certPath };
}

function startFakeArtifactory(port, countFile, { keyPath, certPath }) {
  const server = spawn(
    process.execPath,
    [
      "-e",
      `
        const https = require("node:https");
        const fs = require("node:fs");
        const countFile = ${JSON.stringify(countFile)};
        https.createServer(
          {
            key: fs.readFileSync(${JSON.stringify(keyPath)}),
            cert: fs.readFileSync(${JSON.stringify(certPath)}),
          },
          (req, res) => {
            if (req.url === "/artifactory/api/repositories/npm-virtual") {
              const count = Number(fs.readFileSync(countFile, "utf8") || "0") + 1;
              fs.writeFileSync(countFile, String(count));
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify({ packageType: "npm" }));
              return;
            }
            res.statusCode = 404;
            res.end();
          },
        ).listen(${port}, "127.0.0.1");
      `,
    ],
    { stdio: "ignore" },
  );
  return server;
}

function additionalContextOf(output) {
  const hookOutput = output?.hookSpecificOutput;
  if (
    hookOutput?.hookEventName !== "SessionStart" ||
    typeof hookOutput.additionalContext !== "string"
  ) {
    throw new Error(
      `adapter emitted invalid SessionStart context: ${JSON.stringify(output)}`,
    );
  }
  return hookOutput.additionalContext;
}

function checkVendoredSupportModules(home) {
  const eagerSetup = pathToFileURL(
    path.join(
      pluginRoot,
      "modules",
      "package-resolution",
      "scripts",
      "eager-setup.mjs",
    ),
  ).href;
  const receipt = pathToFileURL(
    path.join(
      pluginRoot,
      "modules",
      "package-resolution",
      "scripts",
      "eager-setup-receipt.mjs",
    ),
  ).href;
  const conflict = pathToFileURL(
    path.join(
      pluginRoot,
      "modules",
      "package-resolution",
      "scripts",
      "setup-conflict.mjs",
    ),
  ).href;
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import assert from "node:assert/strict";
        import { computeEligibleJobs } from ${JSON.stringify(eagerSetup)};
        import {
          applySetupResult,
          evaluateSetupNeed,
          receiptEntry,
        } from ${JSON.stringify(receipt)};
        import { detectSetupConflict } from ${JSON.stringify(conflict)};

        const jobs = computeEligibleJobs(["npm"], {
          npm: { repoKey: "npm-virtual" },
        });
        assert.deepEqual(
          jobs.map(({ packageManager }) => packageManager),
          ["npm", "pnpm", "yarn"],
        );

        const receipt = { servers: {} };
        applySetupResult(receipt, {
          serverId: "validation",
          url: "https://validation.jfrog.io",
          packageManager: "npm",
          repoKey: "npm-virtual",
          status: "ok",
        });
        assert.equal(
          receiptEntry(receipt, "validation", "npm").status,
          "ok",
        );
        assert.deepEqual(
          evaluateSetupNeed(receipt, {
            serverId: "validation",
            url: "https://validation.jfrog.io",
            packageManager: "npm",
            ttlDays: 7,
            repoKey: "npm-virtual",
          }),
          { skip: true, reason: "receipt-hit" },
        );

        const conflict = detectSetupConflict(
          "npm",
          "https://validation.jfrog.io/artifactory/api/npm/npm-virtual",
          { home: ${JSON.stringify(home)} },
        );
        assert.equal(conflict.conflict, true);
      `,
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, HOME: home },
      stdio: "pipe",
    },
  );
}

function check(label, fn) {
  try {
    fn();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures.push(label);
    console.log(`  FAIL ${label}\n         ${error.message}`);
  }
}

function main() {
  console.log("Validating package-resolution hook assembly…");

  check("vendored adapter exists and parses", () => {
    if (!existsSync(adapter)) throw new Error(`missing: ${adapter}`);
    execFileSync(process.execPath, ["--check", adapter], { stdio: "pipe" });
  });

  check("MCP alignment adapter exists and parses", () => {
    if (!existsSync(alignAdapter)) throw new Error(`missing: ${alignAdapter}`);
    execFileSync(process.execPath, ["--check", alignAdapter], {
      stdio: "pipe",
    });
  });

  let manifest;
  let marketplacePlugin;
  check("plugin and marketplace versions match", () => {
    manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    const marketplace = JSON.parse(readFileSync(marketplaceFile, "utf8"));
    marketplacePlugin = marketplace.plugins?.find(
      (entry) => entry?.name === "jfrog",
    );
    if (!marketplacePlugin)
      throw new Error('marketplace has no plugin named "jfrog"');
    if (manifest.version !== marketplacePlugin.version) {
      throw new Error(
        `version mismatch: plugin=${manifest.version}, marketplace=${marketplacePlugin.version}`,
      );
    }
  });

  check("manifest references the hook configuration", () => {
    if (manifest?.hooks !== "hooks/hooks.json") {
      throw new Error(
        `unexpected hooks path: ${JSON.stringify(manifest?.hooks)}`,
      );
    }
    if (!existsSync(path.join(pluginRoot, manifest.hooks))) {
      throw new Error(`missing hooks file: ${manifest.hooks}`);
    }
  });

  check("SessionStart runs package resolution and MCP alignment", () => {
    const config = JSON.parse(readFileSync(hooksFile, "utf8"));
    const hooks = (config?.hooks?.SessionStart ?? []).flatMap(
      (entry) => entry.hooks ?? [],
    );
    // Located by CONTENT, never by index or list length: SessionStart is a shared list that
    // other features append to, so an index pins this check to whatever happens to sit there
    // and a length check fails the moment anything else registers.
    const commands = hooks.map((hook) => hook.command);
    const resolution = hooks.find((hook) => hook.command === expectedCommand);
    const align = hooks.find((hook) => hook.command === expectedAlignCommand);
    if (!resolution || !align) {
      throw new Error(
        `unexpected SessionStart commands: ${JSON.stringify(commands)}`,
      );
    }
    if (resolution.timeout !== 15) {
      throw new Error(
        `expected a 15-second hook timeout, got ${resolution.timeout}`,
      );
    }
    if (
      align.timeout !== 60 ||
      align.statusMessage !==
        "Securing plugin MCP servers with JFrog Agent Guard…"
    ) {
      throw new Error(
        `unexpected MCP alignment hook: ${JSON.stringify(align)}`,
      );
    }
  });

  check("adapter emits the unconfigured advisory when jf is absent", () => {
    const home = mkdtempSync(path.join(tmpdir(), "jfrog-vscode-hook-"));
    try {
      writeAgentsConf(home, { packageResolution: { enabled: true } });
      const context = additionalContextOf(runAdapter(home));
      if (!context.includes("NOT READY")) {
        throw new Error("expected the unconfigured advisory");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // The advisory and the routing policy come from different branches, and only
  // the routing branch carries the Artifactory URLs this plugin exists to
  // inject. Validating the advisory alone would pass with routing broken.
  check("adapter emits the routing policy when a server is configured", () => {
    const home = mkdtempSync(path.join(tmpdir(), "jfrog-vscode-hook-"));
    try {
      const port = 20000 + (process.pid % 1000);
      const verifyCountFile = path.join(home, "verify-count");
      writeFileSync(verifyCountFile, "0");
      const { keyPath, certPath } = generateSelfSignedCert(home);
      const server = startFakeArtifactory(port, verifyCountFile, {
        keyPath,
        certPath,
      });
      writeAgentsConf(home, {
        packageResolution: {
          enabled: true,
          verifyRepos: true,
          defaultGlobalRepos: { npm: "npm-virtual" },
        },
      });
      try {
        const fakeJfBin = installFakeJf(home, {
          url: `https://127.0.0.1:${port}`,
        });
        const context = additionalContextOf(
          runAdapter(home, {
            // Keep the host PATH after the isolated fake. Some platforms need
            // system paths available to launch a script-backed executable.
            PATH: [fakeJfBin, process.env.PATH]
              .filter(Boolean)
              .join(path.delimiter),
            // Documented production kill switch: keeps the readiness probe off
            // the network so CI does not depend on a reachable platform.
            JF_AGENT_IDENTITY_PROBE: "0",
            JFROG_TEST_HARNESS: "1",
            JFROG_TEST_IDENTITY_PROBE: "skip",
            JFROG_AGENT_HOOKS_LOG_FILE: path.join(home, "hook.log"),
            // Trust the fake Artifactory's self-signed cert for this run only.
            NODE_EXTRA_CA_CERTS: certPath,
          }),
        );
        if (context.includes("NOT READY")) {
          throw new Error(
            `configured session still emitted the advisory: ${readFileSync(path.join(home, "hook.log"), "utf8")}`,
          );
        }
        if (!context.includes("npm-virtual")) {
          throw new Error(
            `routing policy missing the verified repo key: ${context.slice(0, 200)}`,
          );
        }
        const verifyCount = readFileSync(verifyCountFile, "utf8");
        if (verifyCount !== "1") {
          throw new Error(
            `expected one repository verification per session, got ${verifyCount}`,
          );
        }
      } finally {
        server.kill();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  check(
    "vendored eager-setup, receipt, and conflict modules behave correctly",
    () => {
      const home = mkdtempSync(path.join(tmpdir(), "jfrog-vscode-hook-"));
      try {
        writeAgentsConf(home, {
          packageResolution: {
            enabled: true,
            defaultGlobalRepos: { npm: "npm-virtual" },
            autoSetup: ["npm"],
          },
        });
        writeFileSync(
          path.join(home, ".npmrc"),
          "registry=https://registry.npmjs.org/\n",
        );
        checkVendoredSupportModules(home);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll checks passed.");
}

main();

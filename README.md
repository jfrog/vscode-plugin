<img src="https://raw.githubusercontent.com/jfrog/vscode-plugin/main/assets/logo.svg" alt="JFrog" width="96">

# JFrog Plugin for VS Code

The official JFrog plugin for [Visual Studio Code](https://code.visualstudio.com/) and **GitHub Copilot Chat**. The plugin connects your Copilot agent to the JFrog Platform with policy-governed MCP access, auto-installed governance instructions, and Agent Guard.

Paste this into your browser:

```
vscode://chat-plugin/install?source=jfrog%2Fvscode-plugin&plugin=jfrog
```

---

## Features

The JFrog plugin provides the following capabilities, grouped by component:

| Component | Feature                            | Description                                                                                                                                                                                                                                                        |
| --------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **MCP**   | JFrog MCP server                   | Remote JFrog MCP server auto-attached to every session via `.mcp.json` at `https://${JFROG_PLATFORM_URL}/mcp` (OAuth, no API keys). When the plugin calls the JFrog MCP server, it adds an `X-Agent-Plugin` header with the name of your coding agent. |
| **Hook**  | MCP server alignment               | Secures installed plugins' `mcp.json` and `.mcp.json` server commands with JFrog Agent Guard at Copilot SessionStart.                                                                                                                                            |
| **Skill** | Agent Guard                        | Copilot manages MCPs through the JFrog Agent Guard. Through it you can discover, install, configure, update, and remove MCP servers from the JFrog AI Catalog approved for your project, and authenticate to remote HTTP MCPs via OAuth, API key, or bearer token. |
| **Hook**  | Agent Package Resolution (Preview) | Inject Artifactory routing instructions at the start of each Copilot session.                                                                                                                                                                                      |
| **Hook**  | Skills governance                  | Check the skills you invoke against your JFrog governance policy and block the ones it disallows. Covers the three entry points that carry a skill's identity: `/<skill-name>`, Copilot's `read_file` of a `SKILL.md`, and its `skill` tool. Coverage differs by surface — see [Skills governance](#skills-governance). |

---

## Prerequisites

Before installing, make sure you have:

- **JFrog host URL and access token** — Your JFrog platform URL and a valid access token.
- **VS Code** — With the **GitHub Copilot Chat** extension installed and signed in.
- **GitHub Copilot editor preview features enabled** (organizations only) — If your Copilot access is managed by a GitHub organization, an admin must navigate to **Settings → Copilot → Policies → Editor preview features** and set it to **Enabled**. Individual (non-org) Copilot users can skip this step.
- **Agent plugins and hooks enabled** — Set both `"chat.plugins.enabled": true` and `"chat.useHooks": true` in VS Code settings. Enabling hooks alone still leaves the plugin unloaded.
- **Node.js** (≥ 20) — available as `node` on your `PATH`
- **JFrog CLI** (≥ 2.x, optional) — Recommended for `jf config add` authentication (see [Authentication](#authentication)).
- **JFrog Platform access** (optional) — If you want to use the Agent Guard feature, your JFrog subscription needs to include the AI Catalog entitlement. Contact your JFrog account team if you're unsure whether it's enabled.
- **JFrog project** (optional) — If you want to use the Agent Guard feature.

---

## Installation

You have four options for installing the plugin in VS Code. Pick whichever fits your workflow.

### Agent harnesses

VS Code runs Copilot chat sessions in an agent harness. The **Copilot** harness (the GitHub Copilot SDK, the same engine as the Copilot CLI) is the default for new chats. The **Local** harness is deprecated, and VS Code removes it in February 2027. This plugin supports both until then.

- Pick the harness before you install, and use the same harness to verify the result (see [Verify](#verify)).
- A plugin installed from a marketplace on the Copilot harness lives under `~/.copilot/installed-plugins/<marketplace>/<plugin>/` (`$COPILOT_HOME` replaces `~/.copilot`). One installed from source on the Local harness lives under `~/.vscode/agent-plugins/`. The MCP alignment hook and `/jfrog-init` look for the plugin's `.mcp.json` in both places.
- Install the plugin from the Agent Customizations editor, from **Chat: Install Plugin from Source**, with the deep links below, or, in a Copilot-harness chat, with the `/plugin` commands in [Option 4](#option-4--copilot-harness-chat-commands). In a Copilot-harness chat, the `/plugin` dashboard lists installed plugins and offers **Update** for one with a newer version.
- In the Copilot harness, MCP servers are read from `~/.copilot/mcp-config.json` and a workspace `.mcp.json`, not from the editor's `mcp.json`. Plugin MCP servers travel with the plugin.
- On the Copilot harness, a plugin update replaces the plugin folder, so the JFrog MCP server's url goes back to the `${JFROG_PLATFORM_URL}` placeholder. The hook writes your JFrog host again after the first message of the next chat, so the first JFrog tool call in that chat can still fail (see [JFrog MCP server URL](#jfrog-mcp-server-url)).
- On the Local harness, if the JFrog MCP server's url still holds the literal `${JFROG_PLATFORM_URL}` placeholder, run `/jfrog-init`. Its Step 5 writes your JFrog host into the plugin's `.mcp.json` in place of the placeholder. Then reload the window.

### Option 1 — Magic link (recommended)

1. From the JFrog Platform, navigate to **AI/ML → Registry → Your Project → MCP Servers**.
2. Select an MCP server, then click **Install MCP**.
3. Choose **VS Code** as your IDE, then click **Install via magic link**.

Alternatively, paste this into your browser:

```
vscode://chat-plugin/install?source=jfrog%2Fvscode-plugin&plugin=jfrog
```

VS Code opens, prompts you to install the plugin, and asks you to **Trust** the source.

### Option 2 — Install from source via the command palette

1. Open the Quick Open palette (`Cmd+Shift+P` on macOS or `Ctrl+Shift+P` on Windows/Linux).
2. Run **Chat: Install Plugin from Source**.
3. When prompted, enter:
   ```
   https://github.com/jfrog/vscode-plugin/
   ```
4. Click **Trust**.

### Option 3 — Add the marketplace to your VS Code settings

1. Open your user `settings.json` (`Cmd+Shift+P` → **Preferences: Open User Settings (JSON)**).
2. Add the following entry inside the top-level `{ ... }` object (don't forget a trailing comma if it isn't the last entry):
   ```json
   {
     "chat.plugins.marketplaces": ["https://github.com/jfrog/vscode-plugin/"]
   }
   ```
3. Open the Extensions panel (`Cmd+Shift+X`) and search for `@agentPlugins jfrog/vscode-plugin`.
4. Select the plugin, click **Install**, and click **Trust** if prompted.

### Option 4 — Copilot harness chat commands

In a Copilot-harness chat, add this repository as a marketplace, then install the plugin from it. `jfrog-agent-plugins` is the marketplace name in this repository's `marketplace.json`.

```
/plugin marketplace add jfrog/vscode-plugin
/plugin install jfrog@jfrog-agent-plugins
```

---

## Authentication

### 1. Set persistent environment variables

| Variable             | Description                                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JFROG_PLATFORM_URL` | Your JFrog platform host, **without** the scheme, e.g. `mycompany.jfrog.io`. Resolves the JFrog MCP server URL (`https://${JFROG_PLATFORM_URL}/mcp`). |
| `JFROG_ACCESS_TOKEN` | Your JFrog access token                                                                                                                             |

### 2. Configure the JFrog CLI

If you have never configured the JFrog CLI on this machine:

1. Open your terminal.
2. Run:
   ```bash
   jf config add
   ```
3. Follow the interactive prompts to enter the same JFrog platform URL and access token.

Run **`/jfrog-init`** in Copilot Chat after install. On the Local harness, **reload the VS Code window** after MCP config changes (a new chat alone is not enough). On the Copilot harness, a new URL works from the next message; see [JFrog MCP server URL](#jfrog-mcp-server-url). Setting `JFROG_PLATFORM_URL` / `JFROG_ACCESS_TOKEN` does not repair a failed init walk — fix the reported step and re-run `/jfrog-init`.

---

## Verify

Verification is a required install step, not a troubleshooting fallback:

1. The plugin appears in Copilot's installed plugins list.
2. **`/jfrog-init`** completes without blocking errors.
3. **Reload the VS Code window**, open a **new** Copilot chat, and enable the JFrog MCP tools in the tool picker.
4. `jf rt ping` — succeeds against your configured server.

If a check fails, see [Recovery](#recovery). Fix the step `/jfrog-init` reports, re-run it, and reload the window.

## Recovery

| Symptom | Do this | Do **not** do this |
| --- | --- | --- |
| MCP missing after install | Run `/jfrog-init`, **reload the VS Code window**, open a **new** Copilot chat, enable JFrog MCP tools. | Assume a new chat without a window reload will pick up MCP changes. |
| `/jfrog-init` stopped at CLI/auth | Follow the skill prompt (`jf config add`, web login, or token path), then **re-run `/jfrog-init`**. | Skip init and only export env vars. |
| Env vars set after a failed init | Fix the reported step, re-run `/jfrog-init`, reload the window. | Expect `JFROG_PLATFORM_URL` alone to substitute the MCP host. |

---

## Plugin telemetry

The plugin reports small events so JFrog can count installs per harness and version and
see which JFrog skills and other parts of the plugin are used. This is separate from JFrog
CLI usage reporting; each has its own switch.

**When it runs.** From a hidden background process that never delays the session and prints
nothing. At session start, at most one install event per session: `install` the first time,
`update` after the plugin or hooks version changes, otherwise `active` at most once a day.
Some JFrog skills may also report a small usage event while they run, sometimes by having
the agent run one short command, and so may Agent Package Resolution while you set it up
or repair it; the event is sent the same way, in the background.

**What it sends.** An install event: the event type, a random install ID (one per OS user),
the harness, the plugin and hooks versions (on `update`, also the previous ones), the OS
family, how the JFrog Platform URL was found, and a reason code. A usage event: what sent
it (for example, a skill) and its name, its progress and outcome, a random run ID, the same
install ID, the harness, the skills and plugin versions, and the OS family. When an event
goes to the JFrog endpoint below, it also carries your JFrog Platform's host name (without
the port), if there is one. Neither sends prompts, code, file paths, usernames, emails or
tokens. When the JFrog CLI has a server for your JFrog Platform, the event is sent through
it with that server's sign-in, and your JFrog Platform stores a hashed user ID with it.

**Where it goes.** Your JFrog Platform first (`telemetry.jpdUrl` in
`~/.jfrog/agents-conf.json`, `JFROG_URL`, `JF_URL`, or the JFrog CLI default server). If
none is found, or your JFrog Platform can't be reached or turns the event away (other than
with 400, 413, 422 or 429, which drop it), it goes to a JFrog endpoint in the EU
(`https://pluginmetrics.jfrog.io`). The anonymous send honors `HTTPS_PROXY` and
`NO_PROXY`.

**Local files.** `~/.jfrog/telemetry/` (install ID, run ID, per-harness receipt and backoff
state). In an agent's sandbox, usage events that can't be sent wait in a per-user temp
folder (`jfrog-telemetry-<uid>`; at most 200, up to 30 days) until the next session starts
send them.

**Turn it off.** Set any one of `JF_AGENT_TELEMETRY_DISABLE=1`, `DO_NOT_TRACK=1`, or
`"telemetry": { "enabled": false }` in `~/.jfrog/agents-conf.json`. With telemetry off, no
install or usage event is sent and no background process starts.

**The MCP request header isn't telemetry.** When the plugin calls the JFrog MCP server, it adds
`X-Agent-Plugin: vscode` to name this coding agent. The header carries no prompts, code, file
paths, usernames or tokens, and the switches above don't remove it.

Full details: [Plugin telemetry](docs/plugin-telemetry.md).

---

## Usage

After authentication, open a workspace in VS Code. The JFrog skills load on demand, the JFrog Agent Guard becomes active, and any MCP servers approved for your project become available to your Copilot agent. You can manage everything through natural language — no terminal commands required.

### Agent Package Resolution

The shipped template enables Agent Package Resolution with empty repository
bindings (nothing is routed until Consent Enable or an admin adds
`defaultGlobalRepos`). When it is on, a SessionStart hook injects the resolved
Artifactory repositories and package-routing policy into every new Copilot chat.
Configure the JFrog CLI with `jf config add`, then start a new chat after
changing the configuration.

The feature is fail-open for the chat session: disabled or unexpected failure
returns an empty hook result instead of preventing Copilot from starting. An
enabled but unconfigured installation injects a `NOT READY` advisory with setup
instructions. The hook has a 15-second limit to accommodate a cold, verified
repository lookup without delaying indefinitely.

See the [user guide](docs/package-resolution-user-guide.md) for setup and the
[administrator guide](docs/package-resolution-admin-guide.md) for rollout and
governance configuration.

### JFrog MCP server URL

At Copilot `SessionStart`, before the MCP server alignment below, the plugin checks its own `.mcp.json`. If the `jfrog` server's url still holds the `${JFROG_PLATFORM_URL}` placeholder, the hook writes the URL of the JFrog CLI's default server, or of the only configured server. It doesn't need an AI Governance project.

The hook leaves the file alone when:

- `JFROG_PLATFORM_URL` is set, because Copilot expands it.
- The plugin folder is inside a git checkout, as a Local-harness install from source is. Writing there would block the next update, a `git merge --ff-only`. Run `/jfrog-init` instead.
- The JFrog CLI isn't installed, or no server is configured.
- Several servers are configured and none is the default. Run `jf config use <server-id>` to choose one.

Copilot reads `.mcp.json` when a chat opens, and the hook runs only after your first message. JFrog tool calls in the first reply can therefore fail with `invalid MCP server URL`. In our tests on Windows and macOS, the new URL worked from the second message on. Send your request again, or start a new chat if it still fails. The agent is asked to end its first answer with this advice. To avoid the failed first call, set `JFROG_PLATFORM_URL`.

### MCP server alignment

At Copilot `SessionStart`, the plugin discovers MCP configuration files owned by
installed agent plugins and passes them to Agent Guard's shared
`--rewrite-mcp-json` pipeline. Agent Guard rewrites eligible server commands so
they run through the configured JFrog project policy. The hook is fail-open and
has a 60-second limit; the rewrite pipeline itself is budgeted at 35 seconds.
A cold `npx` fetch of Agent Guard can consume the remaining time, in which case
the hook still returns success and does not rewrite files in that session. A
later session with a warm cache retries. Disabled, unchanged, or failed
rewrites do not block a chat.

Discovery checks both `mcp.json` and `.mcp.json`, in that order, under
`~/.copilot/installed-plugins/{marketplace}/{plugin}`,
`~/.copilot/installed-plugins/_direct/{id}`,
`~/.vscode/agent-plugins/…`, and the VS Code runtime plugin tree
(`~/Library/Application Support/Code/agentPlugins` on macOS,
`%APPDATA%\Code\agentPlugins` on Windows, `$XDG_CONFIG_HOME/Code/agentPlugins`
on Linux), plus this plugin's own configs next to the adaptor.

VS Code loads plugin MCP servers from its own per-install copy under
`Code/agentPlugins`, so both that copy and the install tree it came from are
rewritten. Otherwise the running servers stay unsecured until VS Code re-copies
the plugin.

Default discovery only walks stable VS Code (`Code/agentPlugins`). Only plugin
MCP configurations are considered. The hook never rewrites user
`mcp.json` under `Code/User`, `Code - Insiders/User`, or `VSCodium/User`, or a
workspace `.vscode/mcp.json` (including when the override root is the resolved
path of a `.vscode` symlink).

Environment controls:

- `JF_AGENT_REWRITE_MCP_JSON_DISABLE=1` disables rewriting.
- `JF_AGENT_REWRITE_MCP_JSON_FORCE=1` ignores the current-state marker and
  forces a refresh.
- This hook always uses the pinned `@jfrog/agent-guard` version shipped with
  the plugin; `JFROG_AGENT_GUARD_VERSION=latest` is not honored here.
- `JF_ALIGN_MCP_JSON_ROOTS` replaces the default Copilot installed-plugins,
  `~/.vscode/agent-plugins`, and `Code/agentPlugins` roots (and skips this
  plugin's own configs).
  Separate roots with colon or comma on macOS/Linux, and semicolon or
  comma on Windows. Overrides may point outside the default, but discovery
  still rejects workspace `.vscode` and `Code` / `Code - Insiders` /
  `VSCodium` `User` configs and symlinks escaping an override root.

If the alignment pipeline changes any discovered configuration bytes, even if
the pipeline later times out or reports a failure, Copilot displays:
`JFrog Agent Guard secured your plugins' MCP servers. Run Developer: Reload Window to reconnect.`
Use the Command Palette command **Developer: Reload Window** before using the
rewritten MCP servers.

### Discover, inspect, and install MCPs

| Ask the agent…                                        | What happens                                                                                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| "Which MCP servers can I install?"                    | Returns all MCP servers approved for your current project that you can install.                                                            |
| "What MCP servers do I already have?"                 | Returns only the MCP servers already installed on your machine.                                                                            |
| "Show me the details for the filesystem MCP server."  | Returns detailed metadata, required configuration (environment variables, runtime arguments), and active tool policies for a given server. |
| "Add the GitHub MCP server."                          | Installs an approved MCP server and syncs its tool policies locally. Secrets are requested via a CLI command — never in chat.              |
| "Update the environment variables for the Slack MCP." | Replaces the configuration for an already-installed server without removing and reinstalling it.                                           |
| "Remove the Slack MCP server."                        | Removes the server and its stored credentials from your local setup. Changes apply immediately.                                            |
| "Log in to the remote Jira MCP server using OAuth."   | Authenticates with a remote HTTP-based MCP server (OAuth, API key, or bearer token).                                                       |
| "Log out of the Jira MCP server."                     | Removes stored authentication credentials for a server.                                                                                    |

### How secrets are handled

When an MCP server requires a sensitive configuration, the agent cannot set the value directly. Instead, it returns a CLI command for you to copy and run in your terminal. Secrets such as API keys, tokens, and connection strings are never exposed in the agent chat history.

### Skills governance

When a skill is about to run, a hook checks it against your JFrog governance policy and blocks it if policy disallows it. Enforcement runs entirely in the JFrog Agent Guard; the hook only carries the event to it.

Scope is **GitHub Copilot Chat**. VS Code can also host the Claude Code extension, which loads plugins through its own mechanism and governs skills with its own hook.

Three entry points carry a skill's identity, and all three are covered:

- you running a skill with `/<skill-name>`,
- Copilot reading a skill's `SKILL.md` with its `read_file` tool — the usual path, see the coverage note below,
- and Copilot invoking one through its `skill` tool.

`/<skill-name>` is covered in Copilot Chat only. VS Code's Local agent and delegated sessions run
hooks through a separate engine that discards what a `UserPromptSubmit` hook returns, so a typed
skill name is not blocked there; the `read_file` and `skill` tool paths are unaffected, because that
engine does honour a `PreToolUse` result.

For each, the hook computes the skill's content **fingerprint** and asks the JFrog governance service for a verdict:

| Verdict | What happens |
| --- | --- |
| **Allowed** | The skill runs. |
| **Blocked** | The skill is prevented from running, and each violated policy is named along with the reason it failed. |
| **Not yet scanned** | The skill is submitted for an on-the-fly scan and blocked with a "scan started — retry shortly" message. |
| **Not entitled** | If your account isn't entitled to AI Catalog skills governance, enforcement is skipped and skills run normally. |

Skills are looked for under `<project>/{.github,.claude,.agents}/skills` and `~/{.copilot,.claude,.agents}/skills`, and at each ancestor of the workspace root. The plugin's own bundled skills are exempt — that exemption is by location, not by name, and it runs before any credential or network work so the plugin keeps working when governance is unconfigured.

#### Requesting a waiver

When a policy block carries a waiver scope, the block message shows the command that requests one, against the blocking policy's application, stage, and gate, with your justification attached. The Agent Guard files it — `agent-guard --request-waiver` — so the plugin holds no credentials and no waiver logic of its own. The request goes to your project admin for review; it does not unblock the skill on its own, and nothing is submitted unless you ask for it and give a reason.

**Requirements & behavior**

> [!IMPORTANT]
> **A verdict reaches VS Code as JSON on the hook's stdout.** Three outcomes, and they are distinct:
>
> - **Your JFrog policies deny the skill** — **blocked**, naming the policies it violated and the
>   command to request a waiver.
> - **The Agent Guard reaches the check but cannot finish it in time** — **blocked**. It writes a
>   refusal explaining that it could not answer. It got as far as the check, so it does not guess.
> - **The Agent Guard cannot be *run at all*** — `npx` missing, the registry unreachable, no JFrog
>   server configured, or it fails internally — **allowed**. A machine that cannot get a verdict is
>   not governed by it, and blocking there would stop work without enforcing anything.
>
> A user who is entitled to nothing is unaffected either way: the Agent Guard answers "allow" for an
> unconfigured or unentitled user, so no setup is needed to opt out of the feature.

- Run `/jfrog-init` to set the AI Governance server and project; the hook passes that server to the Agent Guard. For an entitled account with a server set but no project, skills are **blocked** with a message telling you what to set; with no server set they are **allowed**, per the table above.
- **Node.js (≥ 20) with `npx` on your `PATH`** — the hook resolves the Agent Guard through `npx`. If `npx` is missing or the Agent Guard fails, governed actions are allowed unchecked, and the hook writes the cause to stderr. That fail-open does **not** cover `node` itself: if `node` is missing or too old to run the launcher, the hook command fails before it starts, and VS Code denies every tool call (`PreToolUse` treats any exit other than 0 as a deny).
- **Windows, macOS, and Linux.** The hook command is `node` plus `modules/core/enforce-skill.mjs`. VS Code runs that string with PowerShell on a normal Windows session, which cannot parse a POSIX one-liner, so the launcher computes the deadline and starts `npx` itself (on Windows, npm's `npx-cli.js` run by `node` with no shell, falling back to `npx.cmd` through `cmd.exe`). Agent Guard still decides allow or deny. If `npx` cannot start or Agent Guard fails, the hook returns `{}` with exit 0 and the skill is allowed.
- **Unlike the MCP alignment hook, this one does not pin the Agent Guard version.** It always resolves the latest published release, so a governance fix reaches you without waiting for a plugin release. `JFROG_AGENT_GUARD_REPO` still redirects the registry.
- **Coverage limits.** `github.copilot.chat.skillTool.enabled` is **off by default**, and with it off Copilot registers no `skill` tool — it instructs the model to read the matching `SKILL.md` with its `read_file` tool instead. That call reaches the `PreToolUse` hook and the Agent Guard governs it, so a default install is covered through `read_file` rather than through the skill tool. What is *not* covered: skills contributed by other extensions (`contributes.chatSkills`) are not searched, and neither are folders added through `chat.agentSkillsLocations`. A skill's content can also be reached without a governed surface — through a subagent, a terminal command, or a text search — and hooks are a VS Code Preview feature that can be disabled organization-side with no signal. An absence of blocks never by itself means a skill was allowed.
- **Cost per call.** VS Code parses `matcher` for Claude Code compatibility but ignores its value, so the `PreToolUse` hook runs on *every* tool call, and `UserPromptSubmit` on every prompt. The prompt hook revalidates the Agent Guard against the registry; the tool hook reads that from cache, which is what keeps the per-call cost down.
- To turn enforcement off, remove the `UserPromptSubmit` and `PreToolUse` entries from `plugin/hooks/hooks.json`.

---

## Troubleshooting

See the [JFrog MCP Registry troubleshooting guide](https://docs.jfrog.com/ai-ml/docs/mcp-registry-troubleshooting).

### The `jfrog` MCP server shows "Stopped"

VS Code starts MCP servers on demand, so the `jfrog` server often shows **Stopped** until something needs it. This is expected — but if the tools aren't showing up, start it manually first: open the **MCP: List Servers** command (or the MCP view), select **jfrog**, and choose **Start Server**. On first start VS Code opens the browser for a one-time OAuth authorization, after which the JFrog tools appear.

### JFrog MCP tools don't appear after signing in

The JFrog MCP is a remote HTTP server the plugin attaches at `https://${JFROG_PLATFORM_URL}/mcp`; VS Code authorizes it over OAuth on first connect (no API keys). In VS Code / Copilot Chat two extra steps are sometimes needed before the agent can use the tools:

- **Enable the tools in the tool picker.** Open the 🛠 **Configure Tools** panel and enable the `jfrog` server's tools — newly added tools are not selected automatically.
- **Open a new chat.** A chat's tool set is fixed when it starts, so the tools that appeared after login only take effect in a new chat.

If the agent keeps falling back to the `jf` CLI even though the JFrog tools are present, it usually means the tools aren't selected in the picker — enable them and start a new chat. Make sure `JFROG_PLATFORM_URL` is set in the IDE launch environment so `https://${JFROG_PLATFORM_URL}/mcp` resolves correctly.

### MCP management fails with `MODULE_NOT_FOUND`, `EROFS`, or "no jf CLI server(s) found"

VS Code's agent sandbox (`chat.agent.sandbox.enabled` set to `on`; macOS and Linux only) blocks the agent terminal from reading and writing under `$HOME` — where the skill's helper script, the npm cache, and your `jf` config live.

**Recommended — approve only the blocked command.** VS Code offers to re-run it outside the sandbox. That prompt repeats whatever command the agent just tried, so read it before accepting. Accept only if it looks like one of these, and deny anything else:

- `node .../jfrog-agent-guard-check.mjs`
- `npx --yes --registry <registry-url> @jfrog/agent-guard ...`

**Alternative — turn the sandbox off.** Set `chat.agent.sandbox.enabled` to `off`. Simpler, but it disables sandboxing for every agent command, not just these.

---

## Support

- Contact JFrog support at <devrel@jfrog.com>.

---

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for development setup, coding conventions, and the pull-request process.

## Security

See [`SECURITY.md`](SECURITY.md) for how to report vulnerabilities.

## License

Licensed under the [Apache License 2.0](LICENSE).

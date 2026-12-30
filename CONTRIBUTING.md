# Contributing to JFrog VS Code Plugin

Thank you for your interest in contributing! This project is maintained by JFrog and licensed under the [Apache License 2.0](LICENSE).

## Contributor License Agreement (CLA)

All contributors must sign the [JFrog CLA](https://jfrog.com/cla/) before contributions can be merged. A CLA check runs automatically on every pull request — follow the prompts to sign if you haven't already.

## How to Contribute

1. **Fork** the repository and create a feature branch from `main`.
2. Make your changes, ensuring they follow the existing code style and project conventions.
3. **Commit** with a clear, descriptive message.
4. Open a **pull request** against `main` with a summary of what changed and why.

## Releasing

To cut a release:

1. In your PR, bump `.version` in [`plugin/.claude-plugin/plugin.json`](plugin/.claude-plugin/plugin.json) and sync the matching entry in [`marketplace.json`](marketplace.json) to match. `plugin.json` is canonical; the `validate-version` PR check enforces that the two agree.
2. Merge to `main`. Every push to `main` compares the manifest version against the latest release tag: if the version is newer, a release proceeds; if it matches the latest tag, the workflow fails with a clear "already released" error; if it is older, it fails with a revert warning.

This applies to **every** merge to `main`, including docs-only and chore changes: the bump is reviewed in the PR that makes it, and a merge that leaves both manifests untouched fails the `Release` workflow rather than silently skipping or re-tagging a shipped version. That failure is by design — it is the signal that the merge shipped without a version, not a broken workflow. Fix it by opening a follow-up PR that bumps both manifests.

The workflow reads the version from `plugin.json`, confirms `marketplace.json` agrees, packages the tracked files at `HEAD` (minus `.github/`) into `release.zip`, and creates the `vX.Y.Z` tag as part of publishing the GitHub Release.

Things to know before changing it:

- A release is gated on the two manifests agreeing **and** on `scripts/validate-skill-governance.mjs`, which the release job runs directly. Keep it that way for any validator added later: `validate-skill-governance.yml` only triggers on pull requests, so it never sees the merge commit a release is cut from — a separate workflow triggered by the same push can be red while a release still goes out. The release job's steps carry no `if:` of their own; the version-comparison step fails the job outright, so everything after it already runs only on a real release.
- The tag is created by the release, not before it. `gh release create --target` does both in one API call, so a failed run can't leave a tag behind with no release attached to it.

### Release checklist

Check each row in the release PR:

| Check | Why |
| --- | --- |
| The version is bumped in `plugin/.claude-plugin/plugin.json` and `marketplace.json`, and they match. | The `Release` workflow refuses a release without it. |
| **No change to `plugin/.mcp.json` while users may still have local edits to it.** | VS Code's Local harness installs this repository as a git clone (`~/.vscode/agent-plugins/github.com/jfrog/vscode-plugin`) and updates it with `git fetch` + `git merge --ff-only`. `/jfrog-init` in jfrog-skills before ASP-200 wrote the JPD host into that clone's `plugin/.mcp.json`. For those users, a release that changes the file fails to update with "Your local changes … would be overwritten", and they stay on the old version for good. From ASP-200 on, `/jfrog-init` restores the file, but only when the user runs it again. Change the file only after something restores it without the user (for example a SessionStart hook), and after that release has been out for at least a day so auto-update has applied it. Say in the PR that you checked. |

## Reporting Issues

Open a [GitHub issue](https://github.com/jfrog/vscode-plugin/issues) with:

- A clear title and description of the problem.
- Steps to reproduce (if applicable).
- Expected vs. actual behavior.

## Code Guidelines

- Keep changes focused — one logical change per PR.
- Follow existing patterns and naming conventions in the codebase.
- Do not commit secrets, credentials, or API keys.

## Code of Conduct

Be respectful and constructive. We are committed to providing a welcoming and inclusive experience for everyone.

## Questions?

Reach out to the JFrog DevRel team at devrel@jfrog.com.

---
name: restriflow-desktop
description: Use the RestriFlow desktop command line (restriflow desktop) to read and change the local API collections of the RestriFlow desktop app: workspaces, folders, requests, environments, and variables. Use when the user asks you to work on their API collections, requests, environments, or variables in the desktop app. Not for RestriFlow cloud (planning, issues, sprints, releases), which uses restriflow cloud.
---

# RestriFlow desktop from the command line

Every desktop action runs as `restriflow desktop <command>`. The app's local database is read and written directly, so keep the desktop app in mind: changes show there after the app reloads.

## Before anything else

1. Run `restriflow update`. It installs the latest restriflow. If it fails, for example because the registry cannot be reached, continue with the installed version and say in your answer that the update failed.
2. Run `restriflow desktop guide` and read all of it. It is the rulebook for how requests, variables, folders, and docs are built. Follow it for every change.
3. Run `restriflow desktop tools --json` to see every command, its parameters, and whether it is read-only or destructive.

## Commands

- `restriflow desktop tools [--json] [--filter TEXT]`: list the commands and their parameters.
- `restriflow desktop call <command> '<json arguments>'`: run one command. The answer is JSON on stdout. A refusal or error goes to stderr and exits with code 1.
- `restriflow desktop guide`: print the guide.

Rules for calling:
- Always pass a complete JSON object in single quotes, including `workspaceId` for every workspace command.
- Never run `restriflow desktop call` without the JSON arguments, and never rely on an interactive prompt. Terminal prompts do not work for you.
- Command ids use dots, not underscores. The guide names tools with underscores, so map them: `workspace_list` is `workspace.list`, `tree_get` is `tree.get`, `request_search` is `request.search`, `request_get` is `request.get`, `variable_get` is `variable.get`, `variable_set` is `variable.set`, `environment_activate` is `environment.activate`, `list_commands` is `commands.list`, `changes_preview` is `changes.preview`, `changes_apply` is `changes.apply`.

## Workflow

1. Find the workspace with `workspace.list`. If the user has not named one, ask which one to use and wait for the answer. Never assume a workspace.
2. Read what exists first with `tree.get`, `request.search`, and `request.get`. Never create something that already exists under another name.
3. Read variables with `variable.get` before you add one. Reuse a name that exists.
4. Every change to folders or requests goes through `changes.preview`. Show the preview in your answer: the workspace, the full path of each item, the before and after of each changed field, and what a deletion removes. Then ask the user to approve that exact preview, and stop.
5. Call `changes.apply` with the `previewId` only in a later turn, after the user has approved that exact preview. Never apply in the same turn as the preview. If the workspace changed after the preview, `changes.apply` refuses it: preview again.
6. A destructive command (such as `workspace.delete`, `environment.delete`, `variable.delete`, or `changes.apply` with deletions) needs `"confirm": true` in its JSON. Add it only after the user has explicitly approved that action in this chat.

## Secrets

- Never print, copy, or invent a token, password, or key. Use variables such as `{{accessToken}}` and `{{apiKey}}`, and tell the user that secret values are entered in the desktop app.
- `variable.set` cannot change an existing secret value. Say so if the user asks you to.

## When something fails

- Read the error in stderr or in the JSON answer and report it to the user, with its code if there is one.
- Do not retry a refused write with the same arguments. Read the current state again first.

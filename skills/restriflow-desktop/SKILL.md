---
name: restriflow-desktop
description: Use the RestriFlow desktop command line (restriflow desktop) to read and change the local API collections of the RestriFlow desktop app (workspaces, folders, requests, environments, and variables), and to commit, pull, and push them. Use when the user asks you to work on their API collections, requests, environments, or variables in the desktop app. Not for RestriFlow cloud (planning, issues, sprints, releases), which uses restriflow cloud.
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
- Command ids use dots, not underscores. The guide names tools with underscores, so map them: `workspace_list` is `workspace.list`, `tree_get` is `tree.get`, `request_search` is `request.search`, `request_get` is `request.get`, `variable_get` is `variable.get`, `variable_set` is `variable.set`, `environment_activate` is `environment.activate`, `list_commands` is `commands.list`, `changes_preview` is `changes.preview`, `changes_apply` is `changes.apply`, `sync_status` is `sync.status`, `sync_commit` is `sync.commit`, `sync_pull` is `sync.pull`, `sync_push_preview` is `sync.push_preview`, `sync_push` is `sync.push`, `sync_resolve_preview` is `sync.resolve_preview`, `sync_resolve` is `sync.resolve`.

## Workflow

1. Find the workspace with `workspace.list`. If the user has not named one, ask which one to use and wait for the answer. Never assume a workspace.
2. Read what exists first with `tree.get`, `request.search`, and `request.get`. Never create something that already exists under another name.
3. Read variables with `variable.get` before you add one. Reuse a name that exists.
4. Every change to folders or requests goes through `changes.preview`. Show the preview in your answer: the workspace, the full path of each item, the before and after of each changed field, and what a deletion removes. Then ask the user to approve that exact preview, and stop.
5. Call `changes.apply` with the `previewId` only in a later turn, after the user has approved that exact preview. Never apply in the same turn as the preview. If the workspace changed after the preview, `changes.apply` refuses it: preview again.
6. Never use the direct write commands `folder.create`, `folder.rename`, `folder.delete`, `request.create`, `request.update`, `request.duplicate`, `request.deprecate`, or `request.delete`. They skip the preview.
7. Deleting needs a flag in the JSON: `"confirmDelete": true` for `changes.apply` when the preview says `deletesItems`, and `"confirm": true` for commands that list a `confirm` parameter. Add it only after the user has explicitly approved that deletion in this chat.

## Operations for changes.preview

`changes.preview` takes `workspaceId` and `operations`, a list of objects with an `action`:

- `create_folder`: `parentId` (null for the top level), `name`
- `create_request`: `parentId`, `request` with `name`, `method`, `url`, and optionally `auth`, `headers`, `params`, `pathParams`, `body`, `bodyMode`, `documentation`, `responses`
- `update_request`: `requestId`, `patch` with only the fields that change
- `rename_folder`: `folderId`, `name`
- `move_node`: `nodeId`, `parentId`, optional `index`
- `deprecate_request`: `requestId`, optional `reason`
- `delete_node`: `nodeId`

Example:

```
restriflow desktop call changes.preview '{"workspaceId":"<id>","operations":[{"action":"create_request","parentId":"<folder id>","request":{"name":"Health Check","method":"GET","url":"{{baseUrl}}/health","auth":{"type":"none"},"documentation":"...","responses":[{"statusCode":"200","description":"Healthy","content":[{"mediaType":"application/json","schema":"","example":"{\"status\":\"ok\"}"}]}]}}]}'
```

A new folder has no usable id until it is applied. To add requests to a new folder, preview and apply the folder first, read its id with `tree.get`, then preview the requests. Tell the user about both steps at the start. A preview is valid for 10 minutes.

## References

A reference fills a field from a saved response of another request, or from the request itself. It is written inside `{{ }}`:

- `{{response.<requestId>.body.$.<path>}}`: a value from the JSON body of the last saved 2xx response of that request, such as `{{response.login.body.$.data.token}}`.
- `{{response.<requestId>.raw}}`, `{{response.<requestId>.header.<name>}}`, `{{response.<requestId>.url}}`.
- `{{request.name}}`, `{{request.folder}}`, `{{request.url}}`, `{{request.query.<name>}}`, `{{request.header.<name>}}`.
- An option after `|`: `|trigger=noHistory` sends the source request once when it has no saved response. `|trigger=expired,maxAge=<seconds>` sends it again when its saved response is older than that. The default, `never`, waits until the user sends the request.

Rules:

- A saved response belongs to one environment and exists only after the source request was sent there. Say so when a reference reports that a response is missing.
- `changes.preview` and `variable.set` refuse a reference with a wrong attribute, path, or option, before anything is written. The message says what to fix.
- Variable names cannot start with `response.` or `request.`. Those prefixes are reserved.
- A dry run never sends the source request. It reports the missing response instead.
- Values that a reference reads are shown as `<redacted>` in the output of `request.send`, including the URL of a dry run.

## Documentation

When you create or change a request, or the user asks for better docs, follow sections 5 and 5a of the guide: read the backend code first, write in English, and commit before and after replacing existing docs so the history keeps the old text.

## Commit, pull, and push

Follow section 8c of the guide. In short:

```
restriflow desktop call sync.status '{"workspaceId":"<id>"}'
restriflow desktop call sync.commit '{"workspaceId":"<id>","message":"add health check"}'
restriflow desktop call sync.pull '{"workspaceId":"<id>"}'
restriflow desktop call sync.push_preview '{"workspaceId":"<id>"}'
restriflow desktop call sync.push '{"previewId":"<id>"}'
```

`sync.push` and `sync.resolve` run only in a later turn, after the user approved the preview. Describe changes and conflicts in plain words, not JSON.

## History, saved responses, OpenAPI, and client code

- `sync.history` lists the commits on this device. `sync.diff` says in words what the uncommitted changes, or one commit, changed. Use them to write a commit message.
- `response.list` and `response.get` show the saved responses that `{{response.<requestId>.body.$...}}` reads, per environment, with tokens hidden. `response.delete` needs `"confirm": true`.
- `openapi.export` returns an OpenAPI 3 document as text. `openapi.import_preview` returns a preview like `changes.preview`: show it, wait for approval, and apply it with `changes.apply` in a later turn.
- `request.client_code` returns a cURL command with variables left as written.
- Not available here: switching a workspace's branch, the app's send history, and running scripts.

## Secrets

- Never print, copy, or invent a token, password, or key. Use variables such as `{{accessToken}}` and `{{apiKey}}`, and tell the user that secret values are entered in the desktop app.
- `variable.set` cannot change an existing secret value. Say so if the user asks you to.
- A value that a reference reads is hidden in the output of `request.send`, even when the server sends it back.

## When something fails

- Read the error in stderr or in the JSON answer and report it to the user, with its code if there is one.
- Do not retry a refused write with the same arguments. Read the current state again first.

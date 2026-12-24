# RestriFlow (`restriflow`)

Command-line and MCP access to the API Documentation desktop app (`restriflow desktop ...`) and to RestriFlow cloud (`restriflow cloud ...`). Every command reads and writes the same local workspace database the app uses, so an agent or a script can create workspaces, folders, requests, environments, and variables, and send requests, without anyone clicking through the app. The app picks changes up while it is open.

The desktop app must be installed and opened at least once on this computer.

## Use with an AI client (MCP)

```json
{
  "mcpServers": {
    "RestriFlow-Desktop": {
      "command": "npx",
      "args": ["-y", "--registry", "https://registry.respati.web.id/", "restriflow-desktop@latest"]
    }
  }
}
```

For Codex:

```
codex mcp add RestriFlow-Desktop -- npx -y --registry https://registry.respati.web.id/ restriflow-desktop@latest
```

Requires Node.js 22 or newer. Start with `list_commands` to see every command and its parameters.

The `npx` form above installs the latest published version from the Verdaccio registry (`https://registry.respati.web.id/`). For local development, run `npm run build`, then start `node dist/index.js`.

## Use from the command line

```
restriflow-desktop commands                       # every command, read-only or write, destructive or not
restriflow-desktop commands --json --filter env   # JSON, filtered
restriflow-desktop call workspace.list
restriflow-desktop call workspace.create '{"name":"Payments"}'
restriflow-desktop run script.json                # JSON array or JSON lines of {"command","params"}
cat steps.jsonl | restriflow-desktop run -        # from stdin
```

`run` executes steps in order and prints one JSON line per step. A failed step is reported and the run continues. Exit code is 1 when any step failed.

## RestriFlow cloud

Sign in once through the browser, then run the cloud tools from the same command. The sign-in is a session of your account, and it has every tool your roles allow.

```
restriflow cloud login                       # opens the portal sign-in in the browser
restriflow cloud tools                       # every tool this sign-in can run
restriflow cloud call workspaces_list '{}'   # run one tool, print its JSON result
restriflow cloud logout                      # sign out here and in the desktop app
```

### Project knowledge

One set of knowledge per workspace (product, architecture, conventions, published specs and contracts, product flows, API list), so every agent works from the same facts.

```bash
restriflow knowledge pull                    # write .restriflow/knowledge/ and print its INDEX.md
restriflow knowledge pull --workspace <id>   # first pull, when you belong to more than one workspace
restriflow knowledge pull --hook             # also pull at the start of every Claude Code session
```

The files are read-only copies and are kept out of git. Change a page in the portal or with the `knowledge_save` tool. `--hook` adds a `SessionStart` hook to `.claude/settings.local.json`; other agents run the pull themselves.

### Stitchkit design

```
restriflow stitchkit tools                                   # the stitchkit_ tools this sign-in can run
restriflow stitchkit guide [overview|web|mobile|design-system]
restriflow stitchkit call get_design_context '{"projectId":"..."}'
restriflow stitchkit apply --project <id> --file bundle.json --dry-run
```

These run the same tools as the portal's MCP endpoint, so the roles still apply: the workspace owner and UI/UX change designs, everyone else can read and comment. `apply` takes a JSON array of operations, or an object with `ops`, `expect` and `resolveComments`, from `--file` or stdin. `--dry-run` checks the bundle without writing. Add `--workspace <id>` when you belong to more than one workspace.

The portal address is built in (`src/cloud/config.ts`). Set `RESTRIFLOW_SERVER` to test against another portal. The sign-in is kept in the OS keychain (macOS Keychain, Windows Credential Manager, or Secret Service on Linux) and is shared with the desktop app: signing in or out in one does the same in the other. A machine without a keychain, such as a headless server, cannot sign in. A token left by an older version in `~/.config/restriflow/cloud.json` moves to the keychain on first use.

Without a sign-in, cloud commands stop with "Not signed in". `logout` ends the session on the server too.

## Agent skills

```
restriflow skill install                        # asks where and which agents
restriflow skill install --agent claude,codex   # for scripts: claude, codex, gemini, agents
restriflow skill install --agent claude --scope project
```

Writes the `restriflow-desktop`, `restriflow-cloud` and `restriflow-stitchkit` skills for each chosen agent, replacing older copies. `--scope global` (the default in scripts) uses the user folders (`~/.claude/skills`, `~/.codex/skills`, `~/.gemini/skills`, `~/.agents/skills`). `--scope project` uses the same folder names inside the current directory. Run it again after `restriflow update`.

## Data location

- Linux: `~/.config/api-documentation-bit`
- macOS: `~/Library/Application Support/api-documentation-bit`
- Windows: `%APPDATA%\api-documentation-bit`

Set `API_DOCS_USER_DATA_DIR` if the app uses a custom data folder.

## Commands

| Group | Commands |
|---|---|
| workspace | `workspace.list`, `workspace.create`, `workspace.rename`, `workspace.delete`, `tree.get` |
| collection | `folder.create`, `folder.rename`, `folder.delete`, `node.move` |
| request | `request.search`, `request.get`, `request.create`, `request.update`, `request.duplicate`, `request.deprecate`, `request.delete`, `request.send`, `request.client_code` |
| response | `response.list`, `response.get`, `response.delete` |
| openapi | `openapi.export`, `openapi.import_preview` |
| environment | `environment.list`, `environment.create`, `environment.rename`, `environment.duplicate`, `environment.delete`, `environment.activate`, `variable.set`, `variable.delete` |
| changes | `changes.preview`, `changes.apply` |
| sync | `sync.status`, `sync.history`, `sync.diff`, `sync.commit`, `sync.pull`, `sync.push_preview`, `sync.push`, `sync.resolve_preview`, `sync.resolve` |
| meta | `commands.list` |

Destructive commands (`*.delete`) require `"confirm": true`. Only set it after the user confirms.

`response.list` and `response.get` show the saved responses a reference can read, with tokens hidden. `sync.history` and `sync.diff` list commits and describe what changed, in words and never values. `openapi.export` returns an OpenAPI 3 document as text, and `openapi.import_preview` turns one into a preview that `changes.apply` applies. `request.client_code` returns a cURL command with variables left as written.

Not in the CLI: switching the branch a workspace follows, the send history (the app keeps it for the session only), and running scripts (they are stored, not run).

Collection edits go through `changes.preview` and then `changes.apply`. Apply refuses a preview when the workspace changed after it, so nothing newer is overwritten.

MCP clients do not get the direct collection writes (`folder.*`, `node.move`, `request.create`, `request.update`, `request.duplicate`, `request.deprecate`, `request.delete`). They stay in the CLI for scripts. Sending a request from an MCP client needs `dryRun: true` first, then `confirmUrl` set to the URL it showed.

## Limits and safety

- Secret values are never returned. `environment.list` shows them as `<secret>`. Request params, headers, body, auth, responses, and docs all go through `request.create` and `request.update`. Literal tokens in a request are shown as `<redacted>`, but `{{variable}}` references are shown as written, so an agent can see that auth uses `{{accessToken}}`.
- A secret variable is created empty when `variable.set` gets `"secret": true` with no value. Its value is entered in the desktop app. An existing secret cannot be changed from the CLI.
- Variable writes are checked against what was read. `variable.get` returns a `revision`. `variable.set` and `variable.delete` take `expectedRevision` and refuse the write if the variable changed since then. The revision of a secret covers its stored form, so a secret the app sets again also counts as a change. MCP clients must pass `expectedRevision`, using `null` for a variable that does not exist yet.
- `sync.status`, `sync.commit`, `sync.pull`, and `sync.push` work like the Changes panel of the desktop app, and use the shared cloud sign-in. A push (`sync.push_preview`, then `sync.push`) and a conflict resolution (`sync.resolve_preview`, then `sync.resolve`) are previewed first. Publishing a new cloud workspace needs `confirmPublish`. Cloud workspaces are not renamed or deleted from the CLI, and workspaces that sync by branch are left to the app.
- Viewer workspaces refuse writes.
- Accounts: the desktop app writes the signed-in account id to `app_settings`. Workspaces the CLI creates get that account, and the CLI shows and edits only the active account's workspaces plus workspaces that predate accounts. With no account signed in, every workspace is visible.
- Writes to the workspace database are not coordinated with the app. The CLI's own writes are atomic, but an edit the app saves during a CLI write can overwrite it. Keep the app idle while the CLI writes, then check the result in the app.
- `request.send` sends JSON, text, XML, YAML, GraphQL, and urlencoded bodies, with bearer, basic, and API-key auth. Multipart and file bodies must be sent from the app. Path parameters are not substituted yet.
- Variables from the active environment (or the one you pass) and globals are filled in. A variable with no value stops the send and names what is missing.

## Legacy tool names

These tools keep working for clients configured earlier: `list_workspaces`, `get_collection_tree`, `search_requests`, `get_request`, `preview_changes`, `apply_changes`.

## Development

The sync logic in `src/sync/desktop/` is a copy of the desktop app's. Do not edit it here: change the app, then run `node scripts/copy-desktop-sync.mjs ../desktop` (`--check` only compares).

```
npm ci
npm run typecheck
npm test
npm run build
```

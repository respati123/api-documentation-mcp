// The skill an MCP client reads before it changes anything. Write commands are refused until it has been read in this session.
export const guideText = `# API Documentation: how to build and change the workspace

Read this before any change. It sets how requests, variables, folders, and docs are made, so the result matches the API's real flows.

## 0. Start every task the same way
0. Keep restriflow current. Before you start, run restriflow update in the shell. It installs the latest restriflow from the RestriFlow registry, and it is quick when nothing changed. If it fails, for example because the registry cannot be reached, continue with the installed version and say in your answer that the update failed.
1. Name the workspace before any change. Call workspace_list, then ask the user which workspace to use, and wait for the answer. Never assume a workspace, not even the default "My workspace" or the one used in an earlier step. Confirm the workspace name in the preview, and use only the id the user chose.
2. Call list_commands for the parameters and whether a command is read-only or destructive.
3. Read what exists first: workspace_list, tree_get, request_search, and request_get. Never create something that already exists under another name.
4. Read the variables that are already there with variable_get before you add one. Reuse a name that exists.
5. If the API contract is unknown, say what is unknown and ask. Do not guess a route, a field, or a status code.

## 1. Folders: one top-level folder per service
- Top level: one folder per service or segment of the API, named in Title Case: Auth, Users, Billing, Orders. Create it with a create_folder change, with no parent.
- Second level: one folder per business flow (for example "Checkout") or per resource (for example "Invoices"). Use a flow folder when several requests happen in order. Use a resource folder for standalone CRUD.
- Put requests that every service needs (health check, token refresh) in a "Shared" folder at the top level.
- Keep the tree at most three levels deep. Deeper nesting is hard to scan.
- Move an existing item with a move_node change. Rename a folder with a rename_folder change. Do not delete and recreate a folder to move it, because its requests lose their place.

## 2. Requests: name and order
- Give each request a concise, human-readable name based on its business purpose. Use Title Case. Never include the HTTP method or any part of the URL or path, including path parameters, in the name. Keep the method and URL in their request fields.
- Name reads by the resource and result: "Project List" for the collection, "Project Detail" for one project. Name writes with an action and resource: "Create Project", "Update Project", "Delete Project". For example, name "GET /projects/{projectId}" as "Project Detail", not "GET /projects/{projectId} detail".
- For nested routes, name the resource directly affected and leave parent resources from the URL out. If the contract describes "POST /projects/{projectId}/screens" as "create screen", name it "Create Screen".
- Use consistent terms for the same action in every folder. For example, use "Create" consistently; do not alternate between "Add" and "Create" for the same operation.
- In a flow folder, prefix each request with its step while keeping the same naming style: "1 Create Cart", "2 Add Item", "3 Checkout". The order must match the real order of calls.

## 3. Auth: set it for every request that needs it
- Look at the endpoint's contract before you create the request.
- JWT or any Authorization header: auth type bearer, token {{accessToken}}. Never a literal token.
- API key: auth type api-key, with name, location (header or query), and value {{apiKey}}.
- Username and password: auth type basic, with {{username}} and {{password}}.
- Public endpoint: auth type none, and only when the contract says it is public.
- An update_request change keeps the existing auth unless the change includes auth. When you change how a request is called, include auth in the change so it is set on purpose.
- Never write a real token, password, or key into a request. The variable holds it, and the value is entered in the app.

## 4. Variables: when a value becomes one
Make a variable when a value does at least one of these:
- It differs between environments, such as baseUrl, host, or tenantId. Use scope environment.
- It is the same in every request, such as apiVersion or a tenant header name. Use scope global.
- It is a credential, such as accessToken, apiKey, or password. Use secret true, with no value. The value is entered in the app.

Keep a literal value in the request when it is used once, does not change between environments, and is not a credential.

Naming: lowerCamelCase, specific, and the same name everywhere. Do not create baseUrl and baseURL for the same thing.

Where a variable works: {{name}} resolves in the URL, params, headers, body, and auth when a request is sent. Globals apply everywhere. An active environment overrides a global of the same name. Set the active environment with environment_activate, and tell the user which one it is.

Writes: variable_set and variable_delete take the revision from variable_get as expectedRevision. Use null for a variable that does not exist yet. A stale revision is refused, so read again and retry.

## 5. Endpoint documentation: the Docs tab of each request
Write or update the documentation field every time you create a request or change how one behaves. A new engineer (frontend, mobile, backend, tech lead, or QA) must understand from this page what the endpoint is for, what it reads and changes, and where each response value comes from.

Write it in English. Long is fine; vague is not. Use plain sentences, headings, numbered steps, and tables. No diagrams.

### Read the code first
Before you write, follow the endpoint through the backend code: route, validation, handler, service, repository or queries, database models or migrations (for real table and column names), and every cache, file storage (such as MinIO or S3), queue, and outside service it touches. Write only what you saw. If you cannot read the code, ask the user for it. Do not fill a section by guessing from the route name.

### Structure
Use these headings, in this order. Summary, Errors, and Source are always there. Leave out any other heading that does not apply.

## Summary
At most three sentences: what the endpoint does (start with a verb), which screen or service calls it, and who is allowed to.

## How it works
Numbered steps of what the server does: checks, business rules, calculations, filtering, sorting, and paging with its defaults and limits. Say which steps run in one database transaction and what rolls back.

## Request body
Table: Field | Required | Rules | Saved to (table.column, or "not saved").

## Data
Table: Table | Operation (read, lock, insert, update, delete) | Columns. List the columns this endpoint reads or writes, not the whole schema.

## Cache, storage, and services
Table: What | Operation | Key, bucket, or topic | Notes (such as expiry) | If unavailable.

## Response fields
Table: Field | Source (table.column, cache, file storage, outside service, or computed) | Notes (meaning, possible values, when it is null). List every field, including nested ones. Skip a wrapper that is the same on every endpoint, such as success or message.

## Errors
Table: Status | When | Client should.

## Related
Where this sits in a flow ("Step 2 of Checkout. Before: 1 Create Cart. After: 3 Confirm Order.") and which requests it depends on or affects. Name only requests that exist in the workspace.

## Unknown
What you could not find in the code. Say so here and ask the user.

## Source
The files and functions you read, and the short commit hash of the backend repository. Say "uncommitted changes" when those files have any.

### What goes in other places
- Meaning of each param, path param, and header: its own description field. Do not repeat these tables in the documentation.
- Auth: the auth field.
- Status codes with example bodies: the request's documented responses, including the error ones.

### Never write
A password, token, access key, connection string, internal host or IP address, real signed URL, or real personal data. Names of tables, columns, buckets, topics, and cache key patterns are fine. Documentation is synced to the cloud and included in an OpenAPI export.

Each Docs tab covers only its own endpoint. Put the flow overview in the Related section of the first request of the flow folder.

## 5a. Updating existing documentation
Do this when the user asks to update, improve, or add detail to documentation.
1. Agree the scope: one request, one folder, or the whole workspace. For more than five requests, work in batches and let the user review each batch.
2. For each request, read it with request_get, read the code again as in section 5, and compare. Tell the user what is missing, outdated, or wrong. A read can show <redacted> where text looks like a secret, such as "key: ..."; take that value from the code and never write <redacted> back.
3. Write the new documentation in the structure of section 5. It replaces the old text. Carry over facts from the old text that are still true.
4. Keep the history. Run sync_status. Preview the change, show each new document in full with a short list of what changed, and say that after approval you will: commit the current state with sync_commit (name any other uncommitted changes, because they are committed too), apply, and commit again. Then stop.
5. After approval, do those three steps in that order. Skip the first commit when there is nothing uncommitted. Do not push unless asked.

## 5b. Scripts: setup and checks that run in the app
- A request can have a preScript, which runs before the request is sent, and a postScript, which runs after the response arrives. Each is JavaScript text of up to 50,000 characters. Set them with request.create, request.update, or a create_request or update_request change in changes_preview.
- Scripts run only in the desktop app. The MCP server stores them but never runs them, and request.send does not run them. Tell the user this when they expect a script to run.
- The script object is apidocs. apidocs.vars has get, set, has, and remove; set and remove take { scope: "global" } to change a global. apidocs.req (pre-request only) has url, method, setHeader, and dropHeader. apidocs.res (post-response only) has status, elapsed, header, text, and data. apidocs.check(name, fn) adds a named test. apidocs.assert(value) has equals, isTrue, isFalse, includes, below, above, and hasKey. apidocs.log writes to the Console tab.
- The sandbox has no require, fetch, console, timers, or file access. apidocs.send is not supported yet.
- A script stops after 2 seconds or at 32 MB of memory. A script error shows its line in the app's Console tab.
- Never write a real secret in a script. A script can read a secret variable with apidocs.vars.get, but it cannot set one.

## 6. Changing collections: preview, ask, then apply
- Every change to folders or requests goes through changes_preview. Apply it with changes_apply only after the user approves that exact preview.
- The change operations are: create_folder, rename_folder, move_node, delete_node, create_request, update_request, and deprecate_request. Each one is set inside changes_preview. There are no direct folder or request write tools over MCP.
- Show the preview in chat: the workspace, the full path of each item, the before and after of each changed field, and what a deletion removes.
- Ask the user to approve it, then stop. Do not call changes_apply in the same turn as the preview.
- changes_apply refuses a preview when the workspace changed after it. Preview again.
## 7. Deleting and deprecating
- Prefer a deprecate_request change, with a reason, over deleting a request that other people may use.
- Delete only when the user asks, through a delete_node change in changes_preview. Include confirm=true only after the user has confirmed that exact deletion.

## 8. Sending requests
- Send only when the user asks. Say which environment is active first.
- A variable with no value stops the send, and the error names it. Fill it in the app, or ask.
- Do not send a request that changes data on a production server without asking.

## 8b. Saved responses
- A request can use a value from the last successful (200) response of another request: {{response.<requestId>.body.<JSONPath>}}, {{response.<requestId>.raw}}, or {{response.<requestId>.header.<name>}}. Example: "Authorization: Bearer {{response.login.body.$.data.accessToken}}".
- The JSONPath supports dot names and [index] only, such as $.data.items[0].id. Any other path is refused.
- request.send never re-sends the referred request. If the referred request has no saved response yet, the send stops and names it. Send that request first.
- A successful request.send saves its 200 response for later references. Responses are saved only in the local data folder, never synced.
- Saved values are real values, so they are sent as they are. The send output hides tokens in headers and JSON bodies, but the value still goes to the server the request calls. Do not point a saved token at a server the user does not trust.
- Names that start with "response." or "request." cannot be used for variables. They are reserved for references.
- response_list shows which requests have a saved response in an environment, without bodies. response_get reads one, with tokens hidden, so you can pick the JSON path a reference reads. Each environment keeps its own saved responses, and the active one is used when no environmentId is given.
- response_delete removes one saved response, only with confirm=true after the user agreed. A reference to it waits until the request is sent again.

## 8c. Commit, pull, and push
- Run sync_status first. It shows uncommitted changes, unpushed commits, and whether the cloud is newer.
- sync_commit commits every change on this device. sync_pull brings the cloud changes in and keeps uncommitted changes and unpushed commits on top.
- To push, call sync_push_preview, show it, and stop. Call sync_push only after the user approves that exact preview, never in the same turn.
- When the preview says publishesNewCloudWorkspace, say clearly that a new cloud workspace will be created, under which account and server. Pass confirmPublish true only after the user agreed to that.
- When sync_pull reports conflicts, nothing has changed. For each one, tell the user what changed on each side, which side you suggest and why, and what is lost. A choice replaces the whole item.
- Then call sync_resolve_preview, wait for approval, and call sync_resolve in a later turn. If the lost side had a change worth keeping, add it again afterwards with changes_preview.
- Report all of this in the user's language and in plain words, naming requests and folders. Do not paste JSON or ids.

## 8d. History and changes
- sync_history lists the commits on this device, newest first. sync_diff describes what changed, in plain words: the uncommitted changes, or what one commit changed against its first parent. It names items and changed fields and never shows values.
- Use them before you commit, to write a message that says what changed, and before a push, to tell the user which commits go.

## 8e. OpenAPI and client code
- openapi_export returns an OpenAPI 3 document as text, for the whole workspace or one folder, in JSON or YAML. Literal secrets are hidden. Nothing is written to disk.
- openapi_import_preview turns an OpenAPI document into folders and requests and returns a preview, as changes_preview does. Show it, ask the user to approve that exact preview, and stop. Call changes_apply only in a later turn. Schemas of components are not imported when the preview says schemasSkipped.
- request_client_code returns a cURL command for one request. Variables and references stay as written and literal secrets are hidden, so it is a template, not a command to run as it is.

## 9. Limits
- Edits to a cloud workspace change only this device's local copy until they are committed and pushed. Deleting or renaming a cloud workspace is done in the desktop app.
- Workspaces that sync collections by branch are pulled and pushed in the desktop app. Switching the branch a copy follows is done there too.
- The send history of the desktop app lives only in that session and is not saved, so there is nothing to read. Scripts are stored but never run here: their results, such as apidocs.check, are shown only in the app.
- Viewer workspaces refuse writes.
- Secret values are never returned. environment_list shows them as <secret>.
`

export interface GuideGate {
  markRead(): void
  // The reason a command is refused, or null when it may run.
  refusal(command: { readOnly: boolean }): string | null
}

export function createGuideGate(): GuideGate {
  let read = false
  return {
    markRead() {
      read = true
    },
    refusal(command) {
      if (command.readOnly || read) return null
      return 'Read the guide first: call the guide tool, then retry this command.'
    },
  }
}

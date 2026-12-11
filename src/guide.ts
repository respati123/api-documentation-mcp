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
Every request must have its Docs tab filled in, so a reader knows why the endpoint exists without reading the code. Write it in the request's documentation field, in this order. Keep each part short. Use headings, short lists, and tables for parameters and responses.

1. Purpose: one or two sentences on what the endpoint does. Start with a verb, for example "Creates an invoice for a confirmed order."
2. Business need: the feature or flow that needs this endpoint, and who calls it (web app, desktop app, or another service).
3. Place in the flow: "Step 2 of Checkout. Before: 1 Create cart. After: 3 Confirm order." Name the requests exactly as they are named in the workspace.
4. Preconditions: what must be true first, and which variables must be set.
5. Auth: which variable provides it, for example {{accessToken}}.
6. Request: a table with name, location (path, query, header, or body), type, required, meaning, and example. Use {{variables}} in examples, never a real value.
7. Responses: one entry per status code the contract lists, with an example body. Write the same entries in the request's documented responses. Include the error responses: the code, the error body, and when it happens.
8. Side effects: what data changes on the server, and which other requests are affected.
9. Related: the requests this one depends on or affects, named as they appear in the workspace. Name only requests that exist in the workspace.
10. Unknown: anything the contract does not say. Write "Unknown: ..." and ask the user. Do not guess.

Each endpoint's Docs tab covers only that endpoint. Put the flow overview in the first request of the flow folder.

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
- Names that start with "response." cannot be used for variables.

## 8c. Commit, pull, and push
- Run sync_status first. It shows uncommitted changes, unpushed commits, and whether the cloud is newer.
- sync_commit commits every change on this device. sync_pull brings the cloud changes in, and refuses while there are uncommitted changes.
- To push, call sync_push_preview, show it, and stop. Call sync_push only after the user approves that exact preview, never in the same turn.
- When the preview says publishesNewCloudWorkspace, say clearly that a new cloud workspace will be created, under which account and server. Pass confirmPublish true only after the user agreed to that.
- When sync_pull reports conflicts, nothing has changed. For each one, tell the user what changed on each side, which side you suggest and why, and what is lost. A choice replaces the whole item.
- Then call sync_resolve_preview, wait for approval, and call sync_resolve in a later turn. If the lost side had a change worth keeping, add it again afterwards with changes_preview.
- Report all of this in the user's language and in plain words, naming requests and folders. Do not paste JSON or ids.

## 9. Limits
- Edits to a cloud workspace change only this device's local copy until they are committed and pushed. Deleting or renaming a cloud workspace is done in the desktop app.
- Workspaces that sync collections by branch are pulled and pushed in the desktop app.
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

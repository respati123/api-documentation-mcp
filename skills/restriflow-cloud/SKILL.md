---
name: restriflow-cloud
description: Use the RestriFlow cloud command line (restriflow cloud) to read and change planning, issues, sprints, releases and team data. Use when the user asks you to work in RestriFlow cloud from the terminal.
---

# RestriFlow cloud from the command line

Every cloud action runs as `restriflow cloud <command>`. The commands are:

- `restriflow cloud tools [--json]`: the tools this sign-in can run, with their descriptions.
- `restriflow cloud call <tool> '<json arguments>'`: run one tool. The answer is JSON. A refusal exits with code 1.

## Before anything else

1. Run `restriflow cloud tools` once. If it says "Not signed in", stop and tell the user to run `restriflow cloud login` themselves. Never try to sign in on their behalf, and never look for or print a token.
2. Find the workspace with `restriflow cloud call workspaces_list '{}'`. Every other tool takes its `workspaceId`.
3. Before any write tool, run `restriflow cloud call planning_guide '{"workspaceId":"<id>"}'` and follow the playbook. Write tools refuse until the current guide has been read in the last 12 hours, and a refused write carries the guide in its answer.

## Rules

- Arguments are always one JSON object in single quotes. Include `workspaceId` for every workspace tool.
- Approvals: approve a draft only when the person you work for told you to in this session. Never approve your own draft.
- Drafts are reviewed in the web app. Say so when you create one.
- Never read the keychain or print a token or an invite link. The answers do not contain them.
- When a call fails, read the `code` and `error` in the answer and report them. Do not retry a refused write with the same arguments.

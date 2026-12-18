---
name: restriflow-stitchkit
description: Design screens in Stitchkit from the command line (restriflow stitchkit): read the design context, build screens and components in one bundle, check them, and answer comments. Use when the user asks you to design, change or review UI screens in Stitchkit.
---

# Stitchkit design from the command line

Every Stitchkit action runs as `restriflow stitchkit <command>`. It uses the cloud sign-in of `restriflow cloud login`.

- `restriflow stitchkit tools [--json]`: the Stitchkit tools this sign-in can run.
- `restriflow stitchkit call <tool> '<json>'`: run one tool. The `stitchkit_` prefix is optional.
- `restriflow stitchkit guide [overview|web|mobile|design-system]`: the design guide.
- `restriflow stitchkit apply --project <id> [--file bundle.json] [--dry-run]`: apply a bundle of operations in one transaction (stdin when there is no `--file`).

Add `--workspace <id>` when you belong to more than one workspace (find it with `restriflow cloud call workspaces_list '{}'`).

## Before anything else

1. If a command says "Not signed in", stop and tell the user to run `restriflow cloud login` themselves.
2. Read `restriflow stitchkit guide` once, then the guide for the platform of the screens you build (`mobile` or `web`).
3. Read the project once with `restriflow stitchkit call get_design_context '{"projectId":"<id>"}'`. DESIGN.md and the reference images win over the general guide.

## How to work

- Build first, send once: put tokens, components, screens and links in one bundle and run it with `apply`. A bundle is all or nothing. Run it with `--dry-run` first when you are unsure; nothing is written and the answer carries the lint warnings.
- For a screen that already exists, send its version in `expect` (`{"<screenId>": <version>}`) so a change the user made in the editor is not overwritten. A stale version rejects the whole bundle: read the screen again and resend.
- Every new screen gets three variants with the `create_variants` operation, unless the project turned variants off. The user picks one in the editor; call `choose_variant` only when the user decided in the conversation.
- Fix every warning in the answer. Then `check_layout` and `get_screenshot`, and look at the image.
- Comments: `list_comments` lists the open ones. `changed: true` means the element changed since the comment, so check whether it is already fixed. Fix them in one bundle and close them with `resolveComments: {"ids": [...], "note": "<one sentence>"}`. Never close a comment you did not fix.

## Rules

- Only the workspace owner and UI/UX change designs. Any other role can read and comment (`add_comment`, `reply_comment`); a refusal says so. Do not look for another way around it.
- `purge_trash` and the other owner tools need the person you work for to tell you to, in this session.
- Never print or look for a token. When a call fails, report the `code` and `error` and read the state again before retrying. Do not retry a refused write with the same arguments.
- Tell the user what you created or changed, and which screens still have warnings.

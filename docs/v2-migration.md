# OpenCode 2 engine migration

The extension moves from the OpenCode 1.x engine (`opencode-windows-x64-baseline@1.19.3`) to
OpenCode 2 (`@opencode/cli-windows-x64-baseline@2.1.2`). OpenCode 2 replaces the whole HTTP API
(`/session/...` → `/api/...`), the message model (`info` + `parts` → typed messages with a
`content` list), the event stream (`message.part.*` → `session.step.*`, `session.text.*`,
`session.tool.*`, `session.inbox.*`), questions (now forms), and permission rule fields.

## Approach

Only the engine boundary changes. The extension host talks to the v2 API and converts every
response and event into the internal model the webview already renders (`MessageWithParts` and
the v1-style `message.updated` / `message.part.updated` / `message.part.delta` events). The
webview keeps its rendering, reducer, token and context-window logic.

| Layer | File | Change |
|---|---|---|
| Engine package | `package.json`, `scripts/prepare-binary.mjs` | Bundle `@opencode/cli-windows-x64-baseline@2.1.2` |
| Engine process | `src/server.ts` | `serve --log-level warn`, readiness on `GET /api/info`, one-time v1 database backup |
| API client | `src/client.ts` | All `/api/*` routes, `location[directory]` scoping, `{ data }` unwrapping |
| Conversion | `src/v2Adapter.ts` | Sessions, messages, models, agents, permissions, forms → internal types |
| Events | `src/v2Events.ts` | Stateful translation of the v2 stream into internal events |
| Permission modes | `src/types.ts`, `src/harness.ts` | Rules use `{ action, resource, effect }`; `bash` is now `shell` |
| Harness | `src/harness.ts` | Agent registered under the v2 `agents` key with `system` and `permissions` |
| Queue | `src/queue.ts`, `webview/main.ts` | Queued = still in the engine inbox; the subagent tool is `subagent` |
| Chat | `src/chatView.ts` | Model/agent switching before a prompt, forms as questions, subagent backgrounding |

## Stages

1. **Engine package and process.** Bundle the v2 binary, start it with lowercase log level,
   wait for `/api/info`. Before the first v2 start, copy the v1 database (`opencode.db`, `-wal`,
   `-shm`) to `opencode.v1-backup.db`, because v2 migrates the same file in place.
2. **API client and conversion.** Replace every v1 route. Sessions list with `parentID=null`
   (roots) and the workspace `project`; messages arrive newest first and are reversed; inbox
   items that have not been delivered yet are appended as queued user messages.
3. **Event translation.** Map step/text/reasoning/tool/inbox/execution events to message and part
   updates; `permission.asked/replied`, `form.created/replied/cancelled` to the existing permission
   and question flows; `session.created/renamed/deleted` to session refreshes.
4. **Prompts and commands.** v2 prompts carry no model or agent, so the session is switched with
   `POST /model` and `POST /agent` when the picker differs from what the session last used.
   Attachments become `files: [{ uri, name }]` (data URLs for selections and images, `file://` for
   mentions). Commands send `{ name, text }`.
5. **Questions and permissions.** Question tool calls arrive as forms whose fields are `q0`, `q1`…
   Answers go back as `{ answer: { q0: "label" | ["a", "b"] } }`; skipping deletes the form.
   Permission replies send `{ decision }`.
6. **Messages while a subagent runs.** A message sent while a foreground subagent runs waits in
   the parent's inbox. With `opencodeIntegrated.subagents.deliverWhileRunning` (default on) the
   extension calls `POST /api/session/{id}/background`, so the main agent reads the message right
   away while the subagent keeps working and reports back when it finishes.
   With `opencodeIntegrated.subagents.runInBackground` (default on) the extension does not wait for
   a message: `SubagentBackgrounder` (`src/subagents.ts`) calls the same route as soon as a
   subagent the model called without `background: true` has its child session, so the result always
   arrives later as a synthetic input. The engine also gets an instruction file (config
   `instructions`, written to the extension's global storage) that tells the agent to pass
   `background: true`, to launch independent tasks together, and to launch a task that depends on
   another only after that one's result has arrived.
7. **Harness and permission modes.** Re-express the mode rules and the Mini-SWE-V2 agent in v2
   terms (`shell` instead of `bash`; `doom_loop` no longer exists).
8. **Tests, smoke test, docs, version 0.5.0.**

## Verified against engine 2.1.2

- v1 sessions and messages remain readable after v2 migrates the database
  (`GET /api/experimental/migration/v1` → `completed`); v1 `auth.json` credentials are picked up.
- `OPENCODE_CONFIG_CONTENT` accepts the v2 `agents` shape; agent permissions are appended after the
  defaults, so a trailing deny-all plus `shell: ask` restricts the agent to the shell.
- A steer sent during a foreground subagent stays in the inbox until `POST /background`, after
  which the parent answers immediately and the subagent result arrives later as a synthetic input.

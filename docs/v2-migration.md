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
6. **Subagents.** Since engine 2.3.0 every subagent runs in the background: the `subagent` tool
   call returns at once with `metadata.status: "running"`, and the parent receives a
   `<background-result kind="subagent">` message each time the child session goes idle. The tool
   has no `background` parameter any more, so the extension no longer calls
   `POST /api/session/{id}/background`. Because the tool call is finished while the subagent still
   works, the **Subagents: N active** count comes from the child sessions: `BusySessions`
   (`src/subagents.ts`) tracks running sessions from `session.status` events and
   `GET /api/session/active`, and `runningSubagents` (`src/queue.ts`) counts the subagent calls
   whose child session is running. With `opencodeIntegrated.subagents.instructions` (default on)
   the engine also gets an instruction file (config `instructions`, written to the extension's
   global storage) that tells the agent to delegate when asked and whenever tasks are independent,
   to launch independent tasks together, and to launch a task that depends on another only after
   that one's result has arrived.
7. **Harness and permission modes.** Re-express the mode rules and the Mini-SWE-V2 agent in v2
   terms (`shell` instead of `bash`; `doom_loop` no longer exists).
8. **Tests, smoke test, docs, version 0.5.0.**

## Verified against engine 2.1.2

- v1 sessions and messages remain readable after v2 migrates the database
  (`GET /api/experimental/migration/v1` → `completed`); v1 `auth.json` credentials are picked up.
- `OPENCODE_CONFIG_CONTENT` accepts the v2 `agents` shape; agent permissions are appended after the
  defaults, so a trailing deny-all plus `shell: ask` restricts the agent to the shell.

## Offline mode

With `opencodeIntegrated.offline` (default on) `src/offline.ts` starts the engine with
`OPENCODE_DISABLE_MODELS_FETCH`, `OPENCODE_DISABLE_FREE_MODELS`, `OPENCODE_DISABLE_AUTOUPDATE` and an
`OPENCODE_MODELS_PATH` that points at an empty catalog (`{}`) in the extension's global storage.
The three switches alone are not enough: the catalog built into the binary still enables Anthropic,
OpenAI, OpenRouter and the OpenCode providers as soon as their API keys are in the environment, and
those then call out. With the empty catalog only the providers from `opencode.json` remain.
Measured against 2.4.6 behind a logging proxy: the default start lists the `opencode` provider
(12–13 free models) and connects to `models.opencode.ai`; with offline mode the provider list is
the configured gateway only and no outbound connection is attempted, also with hosted API keys set.
A custom `@ai-sdk/openai-compatible` provider is served by a package built into the engine, so
nothing is downloaded for it.

## Engine 2.4.6

The bundled engine moved from 2.1.2 to 2.4.6. `npm run smoke` and `npm run e2e` pass against it.

- Subagents always run in the background (2.3.0); see stage 6. The settings
  `subagents.runInBackground` and `subagents.deliverWhileRunning` are gone, and
  `subagents.instructions` replaces the first.
- A shell command that outlives its timeout moves to the background instead of being killed (2.3.1).
- Unhandled server errors return a JSON body with `message` and `ref` (2.3.1); the client already
  reads `message` from an error body.
- `agent.list` no longer waits for plugins (2.2.7, 2.4.0); the extension already reloads its
  catalogs on the `*.updated` events.
- Engine features that need no extension code and work through the chat: automations
  (`/automation`, 2.4.0), `generate_image` and `generate_video` when a provider has such models,
  audio and video files in `read` on Gemini (2.4.6), background compaction (2.3.1).
- Not surfaced in the extension UI: `/goal` (TUI and Desktop command), the job list and
  `experimental.job.updated` events, artifacts.

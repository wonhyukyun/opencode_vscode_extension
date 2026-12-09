# OpenCode Integrated

OpenCode Integrated is a terminal-free VS Code client for OpenCode. It packages the OpenCode 2 engine (2.4.6) inside the extension and presents chat, streaming responses, sessions, models, editor context, tool activity, permissions, and provider sign-in in the VS Code UI.

## Install

Requires VS Code 1.106 or newer for the Secondary Side Bar contribution. Install the VSIX that matches the VS Code extension host. The current build target is Windows x64:

```powershell
code --install-extension artifacts/opencode-integrated-0.5.0-win32-x64.vsix
```

You do not need to install `opencode` separately. After installation, open a folder and select the OpenCode icon in the activity bar.

Upgrading from 0.4.x: OpenCode 2 reads your existing 1.x history and provider credentials, but it migrates the database in place and 1.x cannot open it afterwards. Before the first OpenCode 2 start the extension copies `~/.local/share/opencode/opencode.db` (with `-wal`/`-shm`) to `opencode.v1-backup.db` once. Restore that file to go back to a 1.x engine. The migration is described in `docs/v2-migration.md` in the source repository.

## Use

- The left **OpenCode > History** view lists saved conversations, newest first. Click a conversation to open it in the right **OpenCode Chat** sidebar.
- Click **New chat** in the history list, its **+** toolbar button, or press `Ctrl+Shift+Esc` to start a chat on the right.
- `Ctrl+Esc` or the editor title chat icon opens the left history and right chat views. Chat no longer opens an editor tab.
- **History** in the chat header focuses the left history list. Its search button opens **OpenCode: Search Chat History**; the refresh button reloads the list.
- **Load older chats...** expands the list beyond the first 50. Each opened chat currently loads its latest 200 messages.
- To delete conversations from the left History view, click **Select chats** (or the checklist toolbar icon), check the conversations, then click **Delete (N)** (or the trash icon) and confirm. **Cancel selection** exits without deleting anything. Failed deletions remain selected for retry; successfully deleted chats are removed from the list.
- Views use VS Code's default left/right sidebar placement. If you manually relocate them, VS Code remembers your layout.
- **OpenCode: Add Selection to Chat** attaches the selected editor text.
- Models come from your OpenCode configuration (`opencode.json` and OpenCode's credential store). Configure providers with the OpenCode CLI or config file; the extension does not manage credentials.
- Internal AI gateway: the standard `opencode.json` (router `large` / `medium`, API key read from the `LIG_AI_GATEWAY_API_KEY` user environment variable) is in `docs/portal/02-install.md`, section 3.4. Never put the key itself in `opencode.json`.
- Installer: `npm run package` also builds `artifacts/<name>-<version>-win32-x64-setup.zip` (VSIX + `installer/install.bat` + `installer/install.ps1`). `install.bat` opens a window that asks for the API key, stores it in `LIG_AI_GATEWAY_API_KEY`, merges the gateway provider into `opencode.json` (with a backup) and installs the VSIX. `install.bat -NoUI` does the same in the console. `npm run package-setup` rebuilds only the zip.
- Select an agent and then choose its model and thinking effort. The assignment is saved per workspace and restored when you switch back to that agent, including after reopening the chat. These assignments apply to directly selected agents; configure internally invoked subagent models separately in OpenCode's agent configuration.
- Offline by default, for on-premise use: only the providers written in `opencode.json` are available. The hosted providers built into OpenCode (its free models, Anthropic, OpenAI, OpenRouter and others) are removed even when their API keys are in the environment, and the engine does not download the model catalog or check for updates. Set `opencodeIntegrated.offline` to `false` and reload the window to use a hosted provider.
- Tool permissions appear above the composer and can be allowed once, always allowed, or denied.
- You can type while OpenCode works. A message waits in the engine inbox (shown as **Queued**) until the agent's current step ends.
- Subagents run in the background: the main agent does not block on a subagent, and the result is delivered to it when the subagent finishes. **Subagents: N active** under the composer counts the subagents still working, including after the main agent has ended its turn. The agent is told to use subagents when you ask for them and whenever a request splits into independent tasks, to launch independent tasks together, and to run dependent tasks one at a time, each after the previous result has arrived. Turn these instructions off with `opencodeIntegrated.subagents.instructions`. The `mini-swe-v2` agent is shell-only and cannot delegate.
- Agent questions show an explicit **Waiting for your answer** status. Select an answer or use **Other**, then **Send answer**; single-choice questions have no preselected answer. **Skip without answering** rejects the question.
- Question drafts survive incoming events and switching conversations in the same chat view. Failed submissions retain the question and answer for retry. Reconnecting reloads pending questions, permissions and execution status.
- Question tool messages display readable questions and responses in the conversation history, using the engine's saved tool output.

## Development

```powershell
npm install
npm run prepare-binary
npm run check-types
npm test
npm run compile
npm run smoke   # drives the bundled engine through the extension's API client
npm run e2e     # live run with a free model: tools, questions, permissions, background and ordered subagents (needs network)
```

Press `F5` from VS Code after preparing the binary. `opencodeIntegrated.binaryPath` is available only as a development override; normal installations always use the bundled engine.

## Packaging model

Native executables cannot be shared between operating systems, so releases are target-specific VSIX files. This keeps each installed extension self-contained without shipping every platform's executable in one very large package.

## 1. 인터페이스 개요

OpenCode Integrated는 REST API나 라이브러리를 외부에 제공하지 않는 GUI 확장입니다. 대신 아래 네 가지 연동 지점이 있습니다. 이 문서는 각 연동 지점의 규격을 설명합니다.

| 연동 지점 | 방향 | 형태 | 용도 |
|---|---|---|---|
| VS Code 명령·단축키·설정 | 사용자·다른 확장 → 확장 | VS Code 확장 API (`executeCommand`, `settings.json`) | 채팅 열기, 새 채팅, 선택 영역 첨부, 동작 설정 |
| OpenCode 설정 파일 | 사용자·설치 프로그램 → 엔진 | `%USERPROFILE%\.config\opencode\opencode.json` (UTF-8 JSON) | 모델 제공자(사내 AI 게이트웨이), 기본 모델, MCP 서버 |
| 사내 AI 게이트웨이 | 엔진 → 서버 | OpenAI 호환 HTTP API | AI 응답과 도구 호출 생성 |
| 내장 OpenCode 엔진 API | 확장 → 엔진 | HTTP/JSON + SSE, `http://127.0.0.1:<임시포트>` | 세션·메시지·모델·권한·질문 처리 |

**인증**

- 사내 AI 게이트웨이: 엔진이 `opencode.json`의 `apiKey` 값을 Bearer 토큰으로 보냅니다. 표준 설정은 `{env:LIG_AI_GATEWAY_API_KEY}`로 사용자 환경 변수에서 키를 읽습니다.
- 내장 엔진 API: Basic 인증. 사용자명 `opencode`, 비밀번호는 실행마다 무작위로 만듭니다. 포트와 비밀번호는 확장 프로세스 안에만 있고 밖으로 노출되지 않습니다. 따라서 엔진 API는 이 확장을 고치거나 확장하는 개발자용 참고 정보입니다.

**버전 정책**

- 내장 엔진은 OpenCode 2 (`@opencode/cli-windows-x64-baseline` 2.4.6)입니다. 엔진 전체 명세는 엔진이 `GET /openapi.json`으로 제공합니다.
- 설정 파일 하위 호환: 설치 프로그램은 기존 `opencode.json`의 다른 항목을 유지하고 `provider.lig-ai-gateway`와 `model`만 바꿉니다.
- OpenCode 1.x에서 2로 바뀌면서 셸 도구의 권한 이름이 `bash`에서 `shell`로 바뀌었습니다.
- deprecated 표기 방식: [확인필요]

## 2. API 명세

### 2.1 VS Code 명령

| 명령 ID | 제목 | 설명 |
|---|---|---|
| `opencodeIntegrated.open` | OpenCode: Open Chat | History 뷰와 Chat 뷰를 엶 |
| `opencodeIntegrated.openSidebar` | OpenCode: Open Chat in Sidebar | 채팅 뷰를 사이드바에 표시 |
| `opencodeIntegrated.newChat` | OpenCode: New Chat | 새 대화를 만들고 선택 |
| `opencodeIntegrated.attachSelection` | OpenCode: Add Selection to Chat | 편집기 선택 영역(없으면 파일)을 다음 메시지에 첨부 |
| `opencodeIntegrated.showHistory` | OpenCode: Show Chat History | History 뷰로 이동 |
| `opencodeIntegrated.searchHistory` | OpenCode: Search Chat History | 대화 제목·날짜·폴더 검색 |
| `opencodeIntegrated.refreshHistory` | OpenCode: Refresh Chat History | 대화 목록 새로 고침 |
| `opencodeIntegrated.loadOlderHistory` | OpenCode: Load Older Chats | 이전 대화 더 불러오기 |
| `opencodeIntegrated.startHistorySelection` | OpenCode: Select Chats | 여러 대화 선택 모드 시작 |
| `opencodeIntegrated.cancelHistorySelection` | OpenCode: Cancel Selection | 선택 모드 취소 |
| `opencodeIntegrated.deleteSelectedHistory` | OpenCode: Delete Selected Chats | 선택한 대화 삭제 |
| `opencodeIntegrated.refreshSkills` | OpenCode: Refresh Skills | Skills 목록 다시 받기 |
| `opencodeIntegrated.refreshMcp` | OpenCode: Refresh MCP Servers | MCP 서버 목록 다시 받기 |
| `opencodeIntegrated.dumpDebug` | OpenCode: Dump Debug Log | 엔진 로그와 최근 이벤트를 출력 채널에 기록 |
| `opencodeIntegrated.deleteHistoryItem` | Delete Chat | History 항목 삭제 (명령 팔레트에는 표시 안 함) |

파라미터는 없습니다(`deleteHistoryItem`은 History 항목 메뉴 전용). 다른 확장에서 호출하는 예시는 아래와 같습니다.

```typescript
// 값은 예시입니다.
await vscode.commands.executeCommand("opencodeIntegrated.attachSelection")
```

### 2.2 키 바인딩

| 명령 | 기본 키 (Windows/Linux) | macOS |
|---|---|---|
| `opencodeIntegrated.open` | `ctrl+escape` | `cmd+escape` |
| `opencodeIntegrated.newChat` | `ctrl+shift+escape` | `cmd+shift+escape` |

### 2.3 확장 설정

| 이름 | 타입 | 필수 | 설명 | 예시 |
|---|---|---|---|---|
| `opencodeIntegrated.defaultModel` | string | 아니오 | `provider/model` 형식으로 먼저 선택할 모델. 에이전트에 고른 모델이 아직 없을 때 사용. 고치면 바로 적용. 빈 값이면 엔진 기본값 | `"lig-ai-gateway/large"` |
| `opencodeIntegrated.offline` | boolean | 아니오 | 오프라인 모드. 엔진을 환경 변수 `OPENCODE_DISABLE_MODELS_FETCH`, `OPENCODE_DISABLE_FREE_MODELS`, `OPENCODE_DISABLE_AUTOUPDATE`와 빈 모델 카탈로그(`OPENCODE_MODELS_PATH`)로 실행. `opencode.json`에 등록한 제공자만 남고, 인터넷 제공자는 API 키가 환경 변수에 있어도 제외됨. 사용자가 `OPENCODE_MODELS_PATH`를 직접 지정했으면 그 파일을 사용. 기본값 `true`. 창 다시 로드 후 적용 | `false` |
| `opencodeIntegrated.subagents.instructions` | boolean | 아니오 | 하위 에이전트 지침을 엔진에 전달. 요청받았거나 작업이 서로 의존하지 않으면 하위 에이전트에 맡기고, 의존하는 작업은 차례로 맡기게 함. 기본값 `true`. 창 다시 로드 후 적용. v0.5.4에서 `subagents.runInBackground`, `subagents.deliverWhileRunning`을 대체 | `false` |
| `opencodeIntegrated.harness.miniSweV2.enabled` | boolean | 아니오 | Mini-SWE-V2 하네스를 `mini-swe-v2` 에이전트로 등록(셸만 쓰고 한 단계에 명령 하나). 기본값 `true`. 창 다시 로드 후 적용 | `false` |
| `opencodeIntegrated.harness.miniSweV2.shell` | string | 아니오 | `mini-swe-v2`가 쓰는 셸. `auto`(기본값), `bash`, `powershell`, `pwsh`. `auto`가 아니면 엔진의 모든 에이전트 셸이 바뀜. 창 다시 로드 후 적용 | `"powershell"` |
| `opencodeIntegrated.harness.miniSweV2.stepLimit` | number | 아니오 | `mini-swe-v2`의 요청당 최대 단계 수. `0`(기본값)은 제한 없음. 창 다시 로드 후 적용 | `50` |
| `opencodeIntegrated.binaryPath` | string | 아니오 | 개발용 엔진 실행 파일 경로 재정의. 빈 값이면 내장 엔진 사용 | `"C:\\dev\\opencode\\opencode.exe"` |

`settings.json` 예시 (값은 예시):

```json
{
  "opencodeIntegrated.defaultModel": "lig-ai-gateway/large",
  "opencodeIntegrated.subagents.instructions": true
}
```

### 2.4 OpenCode 설정 파일 `opencode.json`

위치는 `%USERPROFILE%\.config\opencode\opencode.json`입니다(`XDG_CONFIG_HOME`이 있으면 그 아래 `opencode\opencode.json`). 설치 프로그램이 아래 항목을 만들거나 덮어씁니다.

| 이름 | 타입 | 값 | 설명 |
|---|---|---|---|
| `model` | string | `"lig-ai-gateway/large"` 또는 `"lig-ai-gateway/medium"` | 기본 모델 |
| `provider.lig-ai-gateway.npm` | string | `"@ai-sdk/openai-compatible"` | OpenAI 호환 제공자 어댑터 |
| `provider.lig-ai-gateway.name` | string | `"LIG AI Gateway"` | 모델 선택 상자에 보이는 제공자 이름 |
| `provider.lig-ai-gateway.options.baseURL` | string | [보안검토필요: 사내 AI 게이트웨이 router 주소] | 게이트웨이 주소 (`/v1`까지 포함) |
| `provider.lig-ai-gateway.options.apiKey` | string | `"{env:LIG_AI_GATEWAY_API_KEY}"` | 환경 변수 참조. 키 자체를 적지 않음 |
| `provider.lig-ai-gateway.models.large.limit` | object | `{ "context": 1048576, "output": 16000 }` | 컨텍스트 창·출력 한도. 생각(추론) 모드 기본 켜짐 |
| `provider.lig-ai-gateway.models.medium.limit` | object | `{ "context": 160000, "output": 16000 }` | 컨텍스트 창·출력 한도 |

| 환경 변수 | 범위 | 설명 |
|---|---|---|
| `LIG_AI_GATEWAY_API_KEY` | 사용자 | AI 게이트웨이 API 키. 설치 프로그램이 저장. 새로 시작한 VS Code부터 적용 |

- 그 밖의 `opencode.json` 항목(`mcp`, `agent`, `permission` 등)은 OpenCode 2 설정 규격을 따릅니다. [확인필요: OpenCode 공식 설정 문서 링크]
- `opencode.json`에서 셸 권한을 직접 설정했다면 OpenCode 2에서는 이름을 `bash` 대신 `shell`로 씁니다.

### 2.5 사내 AI 게이트웨이 (엔진이 호출하는 API)

| Method | Endpoint | 설명 |
|---|---|---|
| POST | `{baseURL}/chat/completions` | 대화·도구 호출 요청. 엔진의 OpenAI 호환 어댑터가 호출 |
| GET | `{baseURL}/models` | 모델 목록. 설치 프로그램의 **키 확인**이 키 검증에 사용 |

- 모든 요청에 `Authorization: Bearer <API 키>` 헤더가 붙습니다.
- 요청·응답 필드는 OpenAI 호환 규격을 따르며, 구체적인 필드 구성은 엔진(`@ai-sdk/openai-compatible`)이 정합니다. [확인필요: 게이트웨이 router의 지원 필드·제한(분당 요청 수 등) 문서]

**키 확인 결과 해석** (설치 프로그램 `install.ps1`의 `GET {baseURL}/models`, 제한 시간 15초)

| 결과 | 표시 메시지 |
|---|---|
| 2xx | `키 확인 완료 (HTTP <코드>)` |
| 401 / 403 | `게이트웨이가 키를 거부했습니다 (HTTP <코드>). 키를 다시 확인하세요.` |
| 5xx | `게이트웨이 서버 오류 (HTTP <코드>). 키 문제는 아닐 수 있습니다. 잠시 후 다시 시도하세요.` |
| 연결 실패 | `게이트웨이에 연결할 수 없습니다: <오류>` |

### 2.6 내장 엔진 기동 방식

확장은 엔진을 아래 명령으로 실행하고 `GET /api/info`가 응답할 때까지 최대 20초 기다립니다.

```text
opencode.exe serve --hostname 127.0.0.1 --port <임시포트> --log-level warn
```

| 환경 변수 | 값 | 설명 |
|---|---|---|
| `OPENCODE_CALLER` | `vscode-integrated` | 호출 주체 식별 |
| `OPENCODE_SERVER_USERNAME` | `opencode` | Basic 인증 사용자명 |
| `OPENCODE_SERVER_PASSWORD` | 32바이트 무작위 base64url | Basic 인증 비밀번호. 실행마다 새로 만듦 |
| `OPENCODE_CONFIG_CONTENT` | JSON | Mini-SWE-V2 하네스 에이전트 등록. 사용자가 이미 설정한 값은 유지 |

- 모든 요청에 `Authorization: Basic base64(opencode:<비밀번호>)`와 `Content-Type: application/json` 헤더가 붙습니다.
- 워크스페이스 범위가 필요한 목록 요청에는 `location[directory]=<워크스페이스 절대 경로>` 쿼리를 붙입니다. 세션을 만들 때는 본문의 `location.directory`로 지정합니다.
- 처음 OpenCode 2를 띄우기 전에 1.x DB(`~/.local/share/opencode/opencode.db`, `-wal`, `-shm` 포함)를 같은 폴더의 `opencode.v1-backup.db`로 한 번 복사합니다. OpenCode 2는 1.x DB를 같은 자리에서 변환하며, 변환한 뒤에는 1.x 엔진이 열 수 없습니다.

### 2.7 확장이 사용하는 엔진 엔드포인트

`src/client.ts`가 호출하는 엔드포인트입니다. 대부분의 응답은 `{ data }`로 감싸져 있고, `src/v2Adapter.ts`가 웹뷰용 내부 형식으로 바꿉니다.

| Method | Endpoint | 설명 |
|---|---|---|
| GET | `/api/info` | 엔진 준비 상태와 버전 |
| GET | `/api/location` | 워크스페이스의 프로젝트 ID |
| GET | `/api/session?parentID=null&project=<id>&limit=50` | 워크스페이스의 최상위 대화 목록 |
| GET | `/api/session?parentID=null&limit=50`, `/api/project` | 전체 프로젝트 대화 목록. History 뷰의 저장소별 묶음에 사용 |
| POST | `/api/session` | 대화 생성 (`{ location: { directory } }`) |
| GET | `/api/session/{id}` | 대화 조회. 하위 에이전트 대화는 `parentID`를 가짐 |
| PATCH | `/api/session/{id}` | 대화 권한 규칙 갱신 (`permissions` 배열) |
| DELETE | `/api/session/{id}` | 대화 삭제 |
| GET | `/api/session/{id}/message?limit=200&order=desc` | 메시지 목록 (최신순으로 받아 뒤집음) |
| GET | `/api/session/{id}/inbox` | 아직 에이전트에 전달되지 않은 입력. **Queued**로 표시 |
| POST | `/api/session/{id}/model` | 대화 모델 변경. 선택이 바뀐 경우에만 호출 |
| POST | `/api/session/{id}/agent` | 대화 에이전트 변경. 선택이 바뀐 경우에만 호출 |
| POST | `/api/session/{id}/prompt` | 메시지 전송 (`{ text, files }`) |
| POST | `/api/session/{id}/command` | 슬래시 명령 실행 (`{ name, text }`) |
| POST | `/api/session/{id}/interrupt` | 진행 중 응답 중단 |
| GET | `/api/session/active` | 실행 중인 대화 목록. 하위 에이전트 대화도 포함하며 `Subagents: N active` 계산에 사용 |
| GET | `/api/agent`, `/api/command`, `/api/skill`, `/api/mcp` | 에이전트·명령·스킬·MCP 서버 목록 |
| GET | `/api/provider`, `/api/model`, `/api/model/default` | 제공자 이름, 모델 목록, 기본 모델 |
| GET | `/api/fs/find?query=&type=file&limit=` | `@` 파일 검색 |
| GET | `/api/permission/request` | 대기 중 권한 요청 |
| POST | `/api/session/{id}/permission/{requestID}/reply` | 권한 응답 (`{ decision }`, 값은 `once`·`always`·`reject`) |
| GET | `/api/form` | 대기 중 질문(질문 도구, MCP 입력 요청) |
| POST | `/api/session/{id}/form/{formID}/reply` | 질문 응답 (`{ answer: { q0: "Blue" } }`) |
| DELETE | `/api/session/{id}/form/{formID}` | 질문 건너뛰기 |
| GET | `/api/event` | SSE 이벤트 스트림 |

- 엔진은 시작 직후 플러그인이 준비될 때까지 일부 요청에 HTTP 503을 돌려줍니다. 확장은 GET 요청의 503을 최대 약 10초 동안 다시 시도하고, `agent.updated`·`model.updated` 같은 이벤트를 받으면 목록을 다시 읽습니다.
- OpenCode 2의 메시지 전송 요청에는 모델·에이전트 필드가 없습니다. 선택한 모델·사고 강도·에이전트가 대화의 현재 값과 다를 때만 확장이 `POST /model`, `POST /agent`를 먼저 보냅니다.

**메시지 전송 요청 필드**

| 이름 | 타입 | 필수 | 설명 | 예시 |
|---|---|---|---|---|
| `text` | string | 예 | 메시지 본문 | `"이 함수를 설명해줘"` |
| `files` | array | 아니오 | 첨부. `@` 파일은 `file://` URI, 편집기 선택 영역과 이미지는 `data:` URL | 아래 예시 |

요청 예시 (값은 예시):

```json
{
  "text": "이 함수를 설명해줘",
  "files": [
    { "uri": "file:///C:/work/proj/src/server.ts", "name": "src/server.ts" },
    { "uri": "data:text/plain;base64,ZXhhbXBsZQ==", "name": "src/server.ts#L10-20" }
  ]
}
```

**권한 규칙 예시** (`PATCH /api/session/{id}`, 권한 모드 Plan에 해당):

```json
{
  "permissions": [
    { "action": "*", "resource": "*", "effect": "allow" },
    { "action": "edit", "resource": "*", "effect": "deny" },
    { "action": "shell", "resource": "*", "effect": "ask" }
  ]
}
```

**SSE 이벤트**

이벤트는 `data:` 줄의 JSON이며 `{ id, type, data }` 형태입니다. `src/v2Events.ts`가 아래 이벤트를 웹뷰용 이벤트로 바꿉니다.

| 이벤트 | 용도 |
|---|---|
| `session.step.*`, `session.text.*`, `session.reasoning.*`, `session.tool.*`, `session.retry.scheduled` | 응답 스트리밍 |
| `session.inbox.enqueued`, `session.inbox.delivered`, `session.inbox.cancelled` | **Queued** 표시 |
| `session.execution.started`, `.succeeded`, `.interrupted`, `.failed` | 실행 상태와 오류. 하위 에이전트 대화의 실행 상태로 `Subagents: N active`를 갱신 |
| `session.created`, `session.renamed`, `session.deleted` | 대화 목록 갱신, 하위 에이전트 대화 추적 |
| `session.compaction.ended` | 압축 후 대화 다시 불러오기 |
| `permission.asked`, `permission.replied` | 권한 카드 |
| `form.created`, `form.replied`, `form.cancelled` | 질문 카드 |
| `agent.updated`, `model.updated`, `provider.updated`, `command.updated`, `skill.updated`, `mcp.status.changed` | 목록 다시 읽기 |

## 3. 연동 예제

### 예제 1: 기본 모델을 medium으로 바꾸기

설치 프로그램으로 `opencode.json`의 기본 모델만 바꾸는 예입니다. 확장은 다시 설치하지 않습니다.

```powershell
.\install.bat -NoUI -Model medium -SkipExtension
```

사용자 한 명만 VS Code에서 기본 모델을 바꾸려면 `settings.json`에 적습니다.

```json
{
  "opencodeIntegrated.defaultModel": "lig-ai-gateway/medium"
}
```

### 예제 2: 내장 엔진을 직접 띄워 대화 만들기

확장과 같은 방식으로 엔진을 띄우고 대화를 만드는 예입니다. 저장소의 `scripts/smoke-server.mjs`는 같은 흐름을 확장의 클라이언트로 실행합니다. 값은 모두 예시입니다.

```javascript
// Node.js 20 이상. 값은 예시입니다.
import { spawn } from "node:child_process"

const port = 43123                      // 예시 포트
const password = "example-only"         // 예시 비밀번호
const baseUrl = `http://127.0.0.1:${port}`
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
const workspace = "C:\\work\\proj"      // 예시 경로

const child = spawn("bin/win32-x64/opencode.exe",
  ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--log-level", "error"],
  { cwd: workspace, env: { ...process.env, OPENCODE_SERVER_PASSWORD: password } })

const headers = { authorization, "content-type": "application/json" }

for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${baseUrl}/api/info`, { headers })).ok) break
  } catch {}
  await new Promise((r) => setTimeout(r, 100))
}

const { data: session } = await (await fetch(`${baseUrl}/api/session`, {
  method: "POST", headers, body: JSON.stringify({ location: { directory: workspace } }),
})).json()
console.log("session id:", session.id)

await fetch(`${baseUrl}/api/session/${session.id}/prompt`, {
  method: "POST", headers, body: JSON.stringify({ text: "hello" }),
})

child.kill()
```

## 4. 오류 코드

확장 자체의 숫자 오류 코드 체계는 없습니다. 엔진이 오류를 돌려주면 응답의 `data.message`, `error.message`, `message` 값을 꺼내 `OpenCode engine error: <내용> (<method> <경로> → HTTP <status>)` 형태로 알림에 표시합니다. 확장이 직접 만드는 오류는 아래와 같습니다.

| 코드 | 의미 | 발생 원인 | 클라이언트 조치 |
|---|---|---|---|
| `Open a folder or workspace before starting OpenCode.` | 워크스페이스 없음 | 폴더를 열지 않음 | 폴더를 열고 다시 시도 |
| `This extension package does not contain an OpenCode engine for <target>` | 플랫폼 불일치 | Windows x64가 아닌 환경 | Windows x64에서 사용 |
| `The configured OpenCode executable does not exist: <path>` | 재정의 경로 오류 | `binaryPath` 설정 잘못됨 | 설정을 고치거나 비움 |
| `Bundled OpenCode engine exited with code <n>` | 엔진 조기 종료 | 실행 차단, 손상된 실행 파일 등 | 출력 채널 로그 확인 |
| `Bundled OpenCode engine did not become ready: <detail>` | 기동 시간 초과(20초) | `/api/info` 응답 없음 | 로그 확인, 보안 SW 점검 |
| `Health check returned HTTP <status>` | 준비 확인 비정상 응답 | 인증 불일치 등 | 로그 확인 후 VS Code 다시 시작 |
| `Event stream failed with HTTP <status>` | SSE 연결 실패 | 엔진 재시작 중 | 0.75초 후 자동 재연결 |
| `OpenCode API returned <method> <경로> → HTTP <status>` | 엔진 오류 응답(본문 없음) | 요청 오류 | 로그 확인 |
| HTTP 401 (게이트웨이) | 인증 실패 | `LIG_AI_GATEWAY_API_KEY`가 비었거나 틀림 | `install.bat`으로 키를 다시 입력하고 VS Code 다시 시작 |
| `This permission request is no longer pending.` / `This question is no longer pending.` | 이미 처리된 요청 | 다른 창이나 자동 승인이 먼저 응답 | 조치 불필요 |
| 엔진 오류 코드 전체 목록 | [확인필요: OpenCode 공식 오류 코드 표] | | |

오류 상세는 **보기 → 출력(Output)**의 **OpenCode Integrated** 채널에서 확인합니다.

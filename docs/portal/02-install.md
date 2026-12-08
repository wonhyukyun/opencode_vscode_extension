## 1. 목적

이 문서를 따라 하면 Windows x64 PC의 VS Code에 OpenCode Integrated v0.1.0을 설치하고 첫 채팅까지 확인할 수 있습니다. 별도 `opencode` CLI 설치는 필요 없습니다. 예상 소요 시간은 10분 이내입니다. [확인필요: 실측 소요 시간]

## 2. 사전 요구사항

| 항목 | 요구사항 | 확인 명령 |
|---|---|---|
| OS | Windows x64 | `[Environment]::Is64BitOperatingSystem` (PowerShell, `True`면 정상) |
| VS Code | 1.94.0 이상 | `code --version` |
| 권한 | 사용자 계정으로 확장 설치 가능 | 별도 관리자 권한 불필요 [확인필요: 사내 정책] |
| 네트워크 | 확장 자체는 `127.0.0.1` 임시 포트만 사용. 모델은 사내 AI 게이트웨이 `http://ais.ligdefenseaerospace.com/ai_infra/llm_api/gateway/router/v1`에 접속 | [확인필요: 프록시 정책] |
| 배포 파일 | `opencode-integrated-0.1.0-win32-x64.vsix` | 「다운로드」 페이지 참고 |
| 모델 제공자 자격 증명 | AI 게이트웨이에서 발급받은 API 키 (3.2 설치 프로그램 또는 3.4 절차로 등록) | `$env:LIG_AI_GATEWAY_API_KEY` 값이 있으면 정상 |

## 3. 설치 절차

### 3.1 배포 파일 무결성 검증

1. 「다운로드」 페이지에서 VSIX 파일을 받습니다.
2. SHA-256 값을 계산합니다.
   ```powershell
   Get-FileHash .\opencode-integrated-0.1.0-win32-x64.vsix -Algorithm SHA256
   ```
   기대 결과: 출력된 `Hash` 값이 「다운로드」 페이지 표의 값과 일치하면 정상입니다.

### 3.2 설치 프로그램으로 설치 (권장)

설치 패키지 `opencode-integrated-<버전>-win32-x64-setup.zip`에는 VSIX, `install.bat`, `install.ps1`이 들어 있습니다. 설치 프로그램이 아래 3.3과 3.4를 한 번에 처리합니다.

1. zip의 압축을 모두 풉니다.
2. `install.bat`을 더블클릭합니다. 설치 화면이 열립니다.
3. "API 키" 칸에 AI 게이트웨이에서 발급받은 본인의 키를 입력합니다. 이미 등록된 키가 있으면 비워 두어도 됩니다.
4. (선택) "키 확인"을 눌러 게이트웨이가 키를 받아들이는지 확인합니다. 회사 네트워크에서만 확인할 수 있습니다.
5. 기본 모델(`large` 또는 `medium`)을 고르고 "설치"를 누릅니다.
6. 설치가 끝나면 모든 VS Code 창을 닫았다가 다시 엽니다.

설치 프로그램이 하는 일:

- API 키를 사용자 환경 변수 `LIG_AI_GATEWAY_API_KEY`에 저장합니다. 키는 설정 파일에 적지 않습니다.
- `%USERPROFILE%\.config\opencode\opencode.json`에 게이트웨이 제공자(`lig-ai-gateway`)와 기본 모델을 추가합니다. 기존 파일의 다른 설정은 유지하고 `opencode.json.bak-<시각>`으로 백업합니다.
- `code --install-extension`으로 VSIX를 설치합니다.

콘솔에서 실행하려면 다음과 같이 합니다. 키는 숨김 입력으로 묻습니다.

```powershell
.\install.bat -NoUI                  # 기본 모델 large
.\install.bat -NoUI -Model medium
.\install.bat -NoUI -SkipExtension   # 키와 opencode.json만 설정
```

키를 바꿀 때도 `install.bat`을 다시 실행해 새 키를 입력하면 됩니다. 수동으로 설치하려면 3.3과 3.4를 따릅니다.

### 3.3 확장 설치 (수동)

1. VSIX가 있는 폴더에서 PowerShell을 엽니다.
2. 확장을 설치합니다.
   ```powershell
   code --install-extension .\opencode-integrated-0.1.0-win32-x64.vsix
   ```
   기대 결과: `Extension 'opencode-integrated-0.1.0-win32-x64.vsix' was successfully installed.`가 출력되면 정상입니다.
3. VS Code를 다시 시작합니다.

### 3.4 모델 제공자 구성 (수동)

사내 AI 게이트웨이(router)의 `large`, `medium` 모델을 씁니다. API 키는 설정 파일에 적지 않고 사용자 환경 변수로 넣습니다.

1. AI 게이트웨이에서 발급받은 API 키를 사용자 환경 변수 `LIG_AI_GATEWAY_API_KEY`에 저장합니다.
   ```powershell
   [Environment]::SetEnvironmentVariable('LIG_AI_GATEWAY_API_KEY', '<발급받은 키>', 'User')
   ```
2. `%USERPROFILE%\.config\opencode\opencode.json`을 만들고 아래 내용을 넣습니다. 이미 파일이 있으면 `model`과 `provider` 항목만 추가합니다.
   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "model": "lig-ai-gateway/large",
     "provider": {
       "lig-ai-gateway": {
         "npm": "@ai-sdk/openai-compatible",
         "name": "LIG AI Gateway",
         "options": {
           "baseURL": "http://ais.ligdefenseaerospace.com/ai_infra/llm_api/gateway/router/v1",
           "apiKey": "{env:LIG_AI_GATEWAY_API_KEY}"
         },
         "models": {
           "large": { "name": "large", "limit": { "context": 1048576, "output": 16000 } },
           "medium": { "name": "medium", "limit": { "context": 160000, "output": 16000 } }
         }
       }
     }
   }
   ```
3. VS Code를 완전히 닫았다가 다시 엽니다. 환경 변수는 새로 시작한 VS Code부터 적용됩니다.

`large`는 생각(추론) 모드가 기본으로 켜져 있습니다. 확장은 자격 증명을 따로 저장하지 않습니다.

### 3.5 (선택) 확장 설정

| 항목 | 기본값 | 설명 |
|---|---|---|
| `opencodeIntegrated.binaryPath` | 빈 문자열 | 개발용 엔진 실행 파일 경로 재정의. 일반 설치에서는 비워 둡니다. |
| `opencodeIntegrated.defaultModel` | 빈 문자열 | `provider/model` 형식의 기본 모델. 비우면 OpenCode 설정의 기본값을 사용합니다. |

## 4. 설치 확인

1. VS Code에서 임의의 폴더를 엽니다. 폴더를 열지 않으면 엔진이 시작되지 않습니다.
2. 활동 표시줄의 OpenCode 아이콘을 선택하거나 `Ctrl+Esc`를 누릅니다.
3. 사이드바에 "Starting OpenCode…"가 표시된 뒤 입력창이 활성화되면 정상입니다.
4. 하단 모델 선택 상자에 등록한 모델이 보이는지 확인합니다.
5. 로그를 확인하려면 출력(Output) 패널에서 채널 "OpenCode Integrated"를 선택합니다. `OpenCode engine ready at http://127.0.0.1:<포트>`가 있으면 정상입니다.

## 5. 문제 해결

| 증상 | 원인 | 해결 |
|---|---|---|
| `This extension package does not contain an OpenCode engine for <platform>` | 설치한 VSIX가 현재 OS·아키텍처용이 아님 | 플랫폼에 맞는 VSIX를 설치합니다. 현재 제공 빌드는 `win32-x64`뿐입니다. |
| `Open a folder or workspace before starting OpenCode.` | 폴더를 열지 않은 상태에서 사이드바를 엶 | 폴더 또는 워크스페이스를 연 뒤 다시 시도합니다. |
| `Bundled OpenCode engine did not become ready` | 20초 내에 엔진 헬스체크 실패. 보안 SW 차단이나 포트 할당 실패 가능 | 출력 채널 "OpenCode Integrated" 로그를 확인합니다. 보안 SW가 `opencode.exe` 실행을 막는지 확인합니다. [확인필요: 사내 보안 SW 예외 등록 절차] |
| `The configured OpenCode executable does not exist: <경로>` | `opencodeIntegrated.binaryPath`에 잘못된 경로 설정 | 설정값을 비우거나 올바른 경로로 수정합니다. |
| 모델 선택 상자가 비어 있음 | OpenCode 설정에 제공자·모델 미등록 또는 자격 증명 누락 | install.bat을 다시 실행하거나 3.4 절차를 확인합니다. |
| 모델은 보이지만 응답 오류(401 등) | `LIG_AI_GATEWAY_API_KEY`가 비었거나 VS Code를 다시 시작하지 않음 | install.bat을 다시 실행해 키를 입력한 뒤 VS Code를 완전히 다시 시작합니다. |

---
**검증 필요 목록**
- 실측 설치 소요 시간
- 사내 정책상 관리자 권한 필요 여부, 보안 SW 예외 등록 절차
- 사내 프록시 정책

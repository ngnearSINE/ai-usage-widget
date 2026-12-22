# AI 사용량 위젯 (AI Usage Widget)

**한국어** | [English](README.en.md)

> 이 저장소는 [sallyHADEV/ai-usage-taskbar-widget](https://github.com/sallyHADEV/ai-usage-taskbar-widget)을 fork해서 개인적으로 원하는 대로 고친 버전입니다. 디자인·설정 화면·작업 표시줄 도킹·Claude 팀·개인 조직·Grok 지원·자동 업데이트 등을 바꾸거나 더했습니다. 원본을 만들어 주신 분께 감사드립니다.

Claude, Codex(ChatGPT), Antigravity, Grok의 사용 한도가 얼마나 남았는지 바탕화면이나 작업 표시줄에서 한눈에 보여 주는 데스크톱 앱입니다. **Windows(x64·arm64)와 Ubuntu(x64·arm64)**에서 동작합니다. 이미 로그인된 공식 앱·CLI의 정보를 읽기만 하므로 따로 로그인하거나 API 키를 넣을 필요가 없습니다.

![창 — 종합 디자인](docs/images/widget-rich.png)

처음 쓰신다면 [**사용 설명서**](docs/user-guide.md)부터 보세요. 설치, 서비스 연결, 화면 읽는 법, 도킹, 설정, 문제 해결을 순서대로 안내합니다.

---

## 주요 기능

- **한눈에 보는 남은 양**: 서비스마다 5시간·주간(Grok은 월간 크레딧도) 한도의 남은 양, 리셋까지 남은 시간, 지금 속도로 소진될 시점을 보여 줍니다.
- **페이스 눈금과 속도 주의**: 막대 위 세로 눈금이 '고르게 썼다면 지금 남아 있어야 할 양'을 표시합니다. 리셋 전에 바닥날 것 같으면 카드를 강조합니다.
- **디자인 6종과 반응형 배치**: 종합·숫자·막대·원형·타임라인·배터리. 창 크기와 비율, 서비스 수에 맞춰 정보량과 배치를 자동으로 바꾸고 스크롤을 만들지 않습니다. 서비스가 하나면 약 170×64까지 줄어듭니다.
- **작업 표시줄 도킹**: 제목줄을 화면 아래로 끌면 작업 표시줄의 실제 들어갈 자리에 미리보기가 뜨고, 놓으면 **작업 표시줄 독**으로 붙습니다. 붙은 채로 좌우로 옮기고, 위로 끌어 올리면 다시 창이 됩니다. 작업 표시줄 독을 한 번 누르면 **위젯**이 열립니다(창과 같은 화면, ✕ 단추와 Esc로 닫힘).
- **마우스 설명**: 막대·눈금·카드에 마우스를 올리면 무엇인지와 리셋 시각, 생략된 정보를 보여 줍니다.
- **여러 계정**: Claude는 CLI·데스크톱 앱의 로그인을 모두 찾아 팀·개인 **조직마다** 카드를 만듭니다. Claude 데스크톱 앱·Cursor를 다른 데이터 폴더(`--user-data-dir`)로 띄운 프로필도 자동으로 찾습니다(어떤 런처·바로가기로 만들었든 폴더 안의 로그인 흔적으로 판별). **폴더로 계정 추가**는 고른 폴더가 앱 프로필인지, 프로필을 담은 상위 폴더인지, Codex·Grok·Claude Code의 다른 로그인 폴더인지 알아서 판별합니다(Claude는 데스크톱 앱 없이 CLI만 쓰는 PC에서도 여러 계정을 볼 수 있습니다). 팀 요금제의 모델 전용 한도(예: Fable)도 표시합니다.
- **지금 쓸 계정 추천**: 같은 서비스 계정이 여럿이면 나란히 묶고, 남은 양이 가장 많거나 곧 초기화될 여유가 있는 계정에 '추천'을 붙입니다. 한도를 다 쓴 카드는 언제 다시 채워지는지와 함께 넘어갈 계정의 CLI를 바로 여는 단추를 보여 주고, 위험 알림에도 넘어갈 계정을 알려 줍니다. 화면 공유용 **이메일 가리기**도 있습니다.
- **알림과 기록**: 여유 부족, 소진 예상, 리셋, 남는 주간 여유를 Windows 알림으로 알려 주고, 사용량을 기록해 **사용량 통계** 창에서 일간·주간·월간(주간 한도 % 기준) 막대그래프로 보여 줍니다.
- **API 요금 환산**: Claude Code·Codex가 이 PC에 남긴 기록의 토큰을 API 정가로 계산해 오늘·7일·이번 달·30일 금액과 모델별 비용을 보여 줍니다(사용량 통계 창).
- **적응형 조회**: 화면이 잠겼거나 한동안 쓰지 않으면 조회를 느리게 하고, 한도가 리셋되면 바로 다시 확인합니다.
- **카드에서 바로**: 우클릭 메뉴(새로고침·기준·보여 줄 정보·순서·숨기기), 끌어서 순서 바꾸기, 숫자키 1~5로 크기 바꾸기, `Ctrl+1~6`으로 디자인 바꾸기, 제목줄 메뉴(☰), 두 번 눌러 집중 모드(그 서비스 하나만).
- **명령 찾기(Ctrl+K)와 단축키 보기(?)**: 서비스 이름·디자인·설정 일부를 쳐서 집중 보기·CLI 열기·설정 열기 등을 바로 실행합니다. ☰ 메뉴와 같은 명령 목록을 씁니다.
- **웹 페이지로 보기**: 설정에서 켜면 브라우저(같은 네트워크의 휴대폰 포함)로 사용량을 봅니다. 창과 같은 카드 화면이고 보기만 가능하며, 다른 기기 접속·포트·접속 암호를 설정에서 정합니다.
- **편의 기능**: 트레이 아이콘에 남은 %, 알림 쉬는 시간, 설정 백업·복원, 클릭 통과 잠금, 전역 단축키(`Ctrl+Alt+U` 보이기, `Ctrl+Alt+L` 잠금, `Ctrl+Alt+D` 디자인), 모니터 구성별 배치 기억, 남은 양에 따라 노랑→빨강으로 은은하게 바뀌는 경고 배경, 항상 위 핀 단추, 옮기고 크기를 바꿀 수 있는 위젯.
- **한국어·영어**: 화면 문구를 영어로도 볼 수 있습니다. 기본은 Windows 표시 언어를 따르고(한국어가 아니면 영어), 제목줄 메뉴(☰)·트레이 메뉴의 **언어 / Language**나 설정 → 일반에서 다시 시작하지 않고 바로 바꿉니다.
- **배경**: Windows Terminal처럼 '불투명도 + 아크릴 켬/끔'으로 정하고 창·위젯·설정 창에 함께 적용합니다. 배경 색도 고를 수 있습니다.

| 막대 | 작업 표시줄 도킹 | 설정 창 |
|---|---|---|
| ![막대](docs/images/widget-bars.png) | ![도킹](docs/images/docked.png) | ![설정](docs/images/settings-services.png) |

## 지원 서비스

| 서비스 | 필요한 것 | 보여 주는 한도 |
|---|---|---|
| Claude | Claude Code CLI(`claude`) 또는 Claude 데스크톱 앱 로그인 | 5시간, 주간, 모델 전용 주간(있을 때) |
| Codex / ChatGPT | Codex CLI·데스크톱 앱·VS Code 확장 중 하나 로그인 | 5시간, 주간 |
| Antigravity | Antigravity CLI(`agy`) 로그인 | 5시간, 주간 |
| Grok | Grok CLI(`grok`) 로그인 | 주간, 월간 크레딧(있을 때) |
| Cursor | Cursor 앱 로그인 | 이번 결제 주기(월간) 사용률 |
| GitHub Copilot | 편집기 Copilot 로그인 또는 GitHub CLI(`gh`) 로그인 | 월간(프리미엄 요청, 없으면 채팅) |
| Gemini CLI | Gemini CLI(`gemini`) 로그인, Code Assist Standard·Enterprise 또는 회사(Workspace) 계정 | 일간(Pro 모델) |

직접 숫자를 넣는 수동 계정도 추가할 수 있습니다.

## 설치

### Windows (x64·arm64)

1. [Releases](https://github.com/ngnearSINE/ai-usage-widget/releases/latest)에서 `AI-Usage-Widget-Setup-x.y.z.exe`를 내려받아 실행합니다. 설치 파일 하나에 x64·arm64가 함께 들어 있어 PC에 맞는 쪽이 설치됩니다. 관리자 권한 없이 사용자 폴더에 설치되고 바로 시작합니다. 설치 없이 쓰려면 `AI-Usage-Widget-x.y.z-win-x64.zip`(ARM PC는 `-win-arm64.zip`)의 압축을 풀고 `AI Usage Widget.exe`를 실행합니다.
2. 처음 실행할 때 Windows SmartScreen 경고가 뜨면 **추가 정보 → 실행**을 누릅니다(코드 서명 인증서가 없기 때문).
3. 앱이 이 PC의 로그인을 자동으로 찾아 카드를 보여 줍니다. 자세한 사용법은 [사용 설명서](docs/user-guide.md)에 있습니다.

Windows 설치판과 Ubuntu AppImage는 **자동으로 업데이트**됩니다. 새 버전이 나오면 뒤에서 내려받아 두고 매일 새벽 3시(PC 시계 기준, 설정에서 바꿀 수 있음)에 설치합니다. 받아 둔 새 버전이 있으면 제목줄의 **업데이트** 단추로 바로 설치할 수도 있습니다(정보·업데이트 창에서 자동 업데이트를 끌 수 있습니다). 휴대용 zip은 새 버전을 직접 내려받아야 합니다.

요구 사항: Windows 11(22H2 이상 권장). 작업 표시줄 도킹은 화면 아래쪽 작업 표시줄에서만 지원합니다.

### Ubuntu (x64·arm64)

[Releases](https://github.com/ngnearSINE/ai-usage-widget/releases/latest)에서 PC에 맞는 파일을 하나 고릅니다. 터미널에서 `uname -m`을 실행해 `x86_64`면 x64, `aarch64`면 arm64입니다.

| 종류 | x64 | arm64 |
|---|---|---|
| **AppImage**(권장, 자동 업데이트) | `AI-Usage-Widget-x.y.z-linux-x86_64.AppImage` | `AI-Usage-Widget-x.y.z-linux-arm64.AppImage` |
| **deb**(apt 설치, 자동 업데이트 없음) | `AI-Usage-Widget-x.y.z-linux-amd64.deb` | `AI-Usage-Widget-x.y.z-linux-arm64.deb` |

#### AppImage

1. 내 폴더 안에 둡니다(예: `~/Applications`). 자동 업데이트가 이 파일을 새 버전으로 바꾸므로 쓰기 권한이 있는 곳이어야 합니다.
2. 실행 권한을 주고 실행합니다.

   ```bash
   mkdir -p ~/Applications && mv ~/Downloads/AI-Usage-Widget-*-linux-*.AppImage ~/Applications/
   chmod +x ~/Applications/AI-Usage-Widget-*-linux-*.AppImage
   ~/Applications/AI-Usage-Widget-*-linux-*.AppImage
   ```

3. 실행되지 않고 FUSE 관련 오류가 나면 `libfuse2`를 설치합니다(Ubuntu 24.04는 `libfuse2t64`, 22.04는 `libfuse2`).

   ```bash
   sudo apt install libfuse2t64
   ```

4. 앱 목록에 띄우고 싶으면 바로가기를 만듭니다(파일 이름은 받은 것으로 바꾸세요). 로그인할 때 자동으로 켜려면 앱의 설정 → 일반 → **컴퓨터를 켤 때 함께 시작**을 켭니다.

   ```bash
   cat > ~/.local/share/applications/ai-usage-widget.desktop <<'EOF'
   [Desktop Entry]
   Type=Application
   Name=AI 사용량 위젯
   Exec=/home/사용자이름/Applications/AI-Usage-Widget-x.y.z-linux-x86_64.AppImage
   Categories=Utility;
   EOF
   ```

#### deb

설치하면 앱 목록에 **AI 사용량 위젯**이 생기고, 터미널에서는 `ai-usage-widget`으로 실행합니다. 새 버전은 새 deb를 받아 같은 명령으로 설치합니다.

```bash
sudo apt install ./AI-Usage-Widget-*-linux-*.deb
```

#### 제거

- deb: `sudo apt remove ai-usage-taskbar-widget`
- AppImage: 파일을 지웁니다. 로그인할 때 함께 시작을 켰다면 `~/.config/autostart/ai-usage-widget.desktop`, 바로가기를 만들었다면 `~/.local/share/applications/ai-usage-widget.desktop`도 지웁니다.
- 설정·기록까지 지우려면 `~/.config/ai-usage-taskbar-widget/`를 지웁니다.

#### Ubuntu에서 다른 점

- **작업 표시줄 독과 위젯은 없습니다**(Windows 작업 표시줄 전용). 창과 트레이로 씁니다. 아크릴 배경도 Windows 전용이라 불투명도만 조절합니다.
- **Claude 데스크톱 앱 계정**은 GNOME 키링에 저장된 암호로 읽습니다. 로그인해 키링이 열려 있어야 하고 `python3`가 필요합니다(Ubuntu 데스크톱 기본 설치).
- 트레이 아이콘은 Ubuntu 기본 AppIndicator 확장으로 보입니다. 다른 데스크톱 환경에서는 트레이가 보이지 않을 수 있습니다.
- 시험한 환경: Ubuntu 24.04 x64(GNOME Xorg)에서 실행, arm64에서 설치·실행. 1.5.2까지는 Ubuntu에서 창을 끌어 옮기지 못했고 1.5.3에서 고쳤습니다.

## 개인정보

- 로그인 정보는 이 PC 안에서 읽기만 하고, 각 서비스의 사용량 조회 주소로만 요청합니다. 로그인 정보를 새로 만들지 않고 사용 통계를 수집하지 않습니다. **예외 하나**: Claude Code CLI 토큰(8시간짜리)과 Grok CLI 토큰(6시간짜리)이 만료되고 10분이 지나도록 아무도 갱신하지 않으면, 앱이 그 CLI와 같은 방식으로 대신 갱신해 CLI 로그인 파일(`~/.claude/.credentials.json`, `~/.grok/auth.json`)에 다시 저장합니다. 쓰는 중인 유효한 토큰은 건드리지 않고, 그사이 CLI가 파일을 바꿨으면 쓰지 않습니다. 로그인 기간이 끝나면 터미널에서 `claude` 또는 `grok login`으로 다시 로그인해야 합니다.
- **웹 페이지로 보기**를 켠 경우에만 이 PC(또는 같은 네트워크)에서 사용량 페이지를 열 수 있습니다. 로그인 정보·파일 경로·접속 암호는 페이지로 보내지 않습니다.
- 자동 업데이트(설치판)는 GitHub Releases에 새 버전이 있는지만 확인하고 내려받습니다. 사용량·로그인 정보는 보내지 않습니다.
- 설정·기록은 `%APPDATA%\ai-usage-taskbar-widget\`(Ubuntu는 `~/.config/ai-usage-taskbar-widget/`)에 저장합니다.
- Claude 모델 전용 한도, Grok·Cursor·GitHub Copilot·Gemini CLI 사용량은 공식 문서에 없는 조회 방식입니다. 형식이 바뀌면 그 정보만 빠지고 나머지는 계속 표시됩니다.
- **API 요금 환산**은 Claude Code·Codex 기록에서 날짜·모델별 토큰 수만 모아 이 PC에 저장하고(대화 내용은 저장하지 않음), 가격표는 LiteLLM이 공개한 표를 하루 한 번 받습니다.

---

## 개발자 안내

### 준비

- Windows 11, Node.js 20 이상(검증: 22)
- .NET Framework 4의 `csc.exe`(Windows 기본 포함) — 작업 표시줄 보조 프로그램 `native/TaskbarDock.exe`를 컴파일합니다.

### 실행·빌드

의존성과 빌드 결과는 프로젝트 폴더가 아닌 사용자 캐시(`%USERPROFILE%\.cache\ai-usage-widget\<경로 해시>`)에 둡니다. 프로젝트가 Dropbox 같은 동기화 폴더에 있어도 `node_modules`가 동기화되지 않습니다.

```powershell
npm run local           # 빌드하고 실행
npm run local:preview   # 실제 계정 조회 없이 예시 데이터로 실행(설정도 별도 경로)
npm run local:build     # 빌드만
npm run local:package   # 설치 없이 실행하는 폴더(win-unpacked) 만들기
npm run release         # 배포본 만들기(아래 참고)
```

같은 빌드 캐시에서 실행 중인 앱이 있으면 먼저 트레이에서 종료하세요(보조 프로그램 파일을 다시 쓰기 때문). 캐시를 쓰지 않고 프로젝트 안에서 직접 다루려면 `npm install` 뒤 `npm run build`, `npm start`, `npm test`를 씁니다.

### 새 버전 배포 (`npm run publish`)

1. `main`에 변경을 커밋한 뒤 `npm run publish`를 실행합니다. 버전 마지막 자리를 1 올려 커밋하고 `v1.2.3` 태그를 붙여 올립니다.
2. 태그가 올라가면 GitHub Actions(`.github/workflows/release.yml`)가 Windows에서 빌드·테스트하고, 설치 파일·zip·업데이트 정보(`latest.yml`)를 [Releases](https://github.com/ngnearSINE/ai-usage-widget/releases)에 올립니다. PC를 켜 둘 필요가 없습니다.
3. 설치해 쓰는 앱은 6시간마다(시작 30초 뒤 한 번) 새 버전을 확인합니다.

### 이 PC에서 배포본 만들기 (`npm run release`)

1. 빌드 캐시 사본에서 버전 마지막 자리를 1 올립니다(1.4.1 → 1.4.2).
2. 빌드합니다. C# 컴파일 임시 파일 오류(`CVT1108`)가 나면 자동으로 다시 시도합니다.
3. 단위 테스트를 돌립니다. 실패하면 배포본을 만들지 않습니다.
4. `electron-builder`로 설치 파일(NSIS, 사용자별 설치)과 휴대용 zip을 만들어 `release/`에 **최신본만** 둡니다(Git 제외).
5. 모두 성공했을 때만 프로젝트의 `package.json`·`package-lock.json` 버전을 올립니다. 이 두 파일은 커밋할 때 함께 넣으세요.

### 구조

| 위치 | 내용 |
|---|---|
| `src/main/` | Electron 메인 프로세스. 창(공통 창 `surface-window.ts`), 도킹·끌기, 트레이, 설명 창, 알림, 기록 |
| `src/renderer/` | 창·위젯·작업 표시줄 독·설정 화면. 카드 그리기는 `components/usage-views.ts` |
| `src/services/` | 서비스별 사용량 조회(Claude 조직, Codex app-server, Antigravity CLI, Grok), 계정 저장 |
| `src/common/` | 화면과 테스트가 함께 쓰는 순수 계산(한도 모델, 배치, 알림 규칙, 기록) |
| `native/TaskbarDock.cs` | 작업 표시줄 도킹·좌우 이동, 마우스 감시, 창 투명도·아크릴 유지를 맡는 보조 프로그램. 앱이 상주 모드(`serve`)로 한 번 띄워 명령을 보냅니다 |
| `test/` | 단위 테스트(`node --test`) |
| `docs/` | 사용 설명서와 화면 사진 |

### 알려진 한계

- 작업 표시줄 도킹과 아크릴은 Windows API에 의존해 Windows에서만 됩니다.
- 화면 언어는 한국어와 영어만 지원합니다.
- 코드 서명이 없어 처음 실행할 때 SmartScreen 경고가 뜹니다.

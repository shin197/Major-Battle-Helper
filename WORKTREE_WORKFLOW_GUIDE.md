# Git Worktree 병렬 작업 & 검증 워크플로우 가이드

이 문서는 Antigravity에서 **여러 작업을 안전하게 병렬로 지시하고, 작업별로 깔끔하게 검수·머지·폐기**하기 위한 표준 워크플로우입니다.  
사용자가 직접 따라 할 수도 있고, 새 대화창에서 `@WORKTREE_WORKFLOW_GUIDE.md`를 멘션해 **AI 에이전트에게 이 절차대로 작업하도록 지시**할 수도 있습니다.

---

## 1. 이 워크플로우로 검증하려는 핵심 포인트

기존 단일 대화창/단일 폴더 방식 대비 아래 4가지가 얼마나 개선되는지 확인합니다.

| 비교 항목 | 기존 방식 (단일 폴더 일괄 지시) | Worktree 분할 방식 |
| :--- | :--- | :--- |
| **검수 난이도** | 여러 기능이 섞인 거대한 Diff를 한 번에 확인 | 기능(브랜치)별로 분리된 작은 Diff만 확인 |
| **부분 롤백** | 중간 기능만 빼려면 충돌/의존성 정리 필요 | 마음에 안 드는 Worktree/브랜치만 삭제하면 끝 |
| **병렬 처리** | 에이전트가 한 번에 하나씩 순차 처리 | 기능 A, B, C를 여러 대화창에서 동시 진행 |
| **안정성** | 한 기능이 깨지면 전체 빌드가 깨짐 | 각 기능별 독립 빌드·타입체크 후 검증된 것만 머지 |

---

## 2. 사전 준비: Worktree 생성 (Windows / Plasmo 환경)

`git worktree`는 `.gitignore`에 포함된 폴더(`node_modules`, `.plasmo`, `.env.dev`)를 복사하지 않습니다.  
따라서 Windows 환경에서는 **Junction(디렉터리 심볼릭 링크)으로 `node_modules`를 연결**하면 `pnpm install`을 다시 돌리지 않고도 1초 만에 독립 개발 환경을 띄울 수 있습니다.

### 2.1 기준 브랜치 상태 확인
먼저 메인 작업 폴더에서 커밋되지 않은 변경사항이 없는지 확인합니다.
```powershell
git status --short
```

### 2.2 기능별 Worktree 생성 (예: 2~3개 병렬 작업)
메인 폴더(`major-battle-helper`)의 상위 폴더(`티알\`)에 기능별 작업 폴더를 만듭니다.

```powershell
# 예: 기능 A (소유권 이전), 기능 B (이모지 입력) 동시 진행
git worktree add ../mbh-feat-ownership -b feat/ownership
git worktree add ../mbh-feat-emoji -b feat/emoji
```

### 2.3 `node_modules` 및 환경변수 연결 (1초 세팅)
각 Worktree 폴더에서 타입체크(`tsc`)와 빌드가 동작하도록 `node_modules`를 연결합니다.

```powershell
# PowerShell에서 실행 (관리자 권한 불필요)
New-Item -ItemType Junction -Path "..\mbh-feat-ownership\node_modules" -Target ".\node_modules"
New-Item -ItemType Junction -Path "..\mbh-feat-emoji\node_modules" -Target ".\node_modules"

# (dev 빌드나 .env.dev가 필요한 경우에만 복사)
if (Test-Path ".env.dev") {
  Copy-Item ".env.dev" "..\mbh-feat-ownership\.env.dev"
  Copy-Item ".env.dev" "..\mbh-feat-emoji\.env.dev"
}
```

> ⚠️ **주의:** Worktree에서 `pnpm install`이나 `pnpm add`로 새 패키지를 설치할 때는 Junction을 공유하는 상태이므로 메인 폴더에서 설치하거나 주의해야 합니다. 일반적인 코드 작성과 `tsc` / `plasmo build`에는 Junction 공유로 충분합니다.

---

## 3. Antigravity 에이전트 실행 프로토콜

Antigravity에서 **새 대화창(New Conversation)**을 작업 개수만큼 열고, 각 대화창에서 해당 Worktree 폴더(또는 경로)를 지정해 작업시킵니다.

### 3.1 사용자 → 에이전트 지시 프롬프트 (복사용 템플릿)

```text
@WORKTREE_WORKFLOW_GUIDE.md 의 "에이전트 작업 규칙"을 따라서 작업해 줘.

- 작업 폴더: C:\Users\spk77\Desktop\만능폴더\티알\mbh-feat-ownership
- 브랜치: feat/ownership
- 목표 기능: [여기에 구현할 기능 1개를 구체적으로 작성]
```

### 3.2 AI 에이전트 작업 규칙 (Agent Protocol)

이 문서를 지시받은 AI 에이전트는 아래 5단계를 **반드시 순서대로** 수행합니다.

1. **작업 범위 격리 확인**
   - 지정된 Worktree 디렉터리 내부의 파일만 수정합니다. (메인 저장소나 다른 Worktree 폴더 수정 금지)
   - `DUAL_BUILD_ARCHITECTURE.md` 규칙(공용 코드에서 `major-battle/` 직접 `import` 금지 등)을 준수합니다.
2. **작은 단위 구현 및 원자적 커밋 (Atomic Commit)**
   - 작업이 여러 단계(예: API 추가 → UI 연결)로 나뉘면 논리적 단위마다 커밋을 분리합니다.
   - 단, 관련 없는 파일이나 불필요한 포맷팅 변경은 포함하지 않습니다.
3. **자가 검증 (Self-Verification)**
   - 작업 완료 전 아래 검증 명령을 실행하고 모두 통과함을 확인합니다.
     ```powershell
     node .\node_modules\typescript\bin\tsc --noEmit
     node verify-public-bundle.js --source-only
     ```
   - (해당 기능의 단위 테스트가 있다면 함께 작성 및 실행합니다.)
4. **최종 커밋 고정**
   - 모든 변경 사항을 해당 브랜치에 깔끔하게 커밋합니다. (`git status --short`가 깨끗해야 함)
5. **검수용 요약 리포트 출력**
   - 사용자가 코드를 다 읽지 않고도 1분 안에 판단할 수 있도록 아래 양식으로 보고합니다.

```markdown
### [브랜치명] 작업 완료 리포트
- **커밋 목록**: `git log main..HEAD --oneline` 결과
- **변경 파일 및 핵심 요약**: (파일명: 1줄 설명)
- **검증 결과**: `tsc --noEmit` 통과 여부, `verify:isolation` 통과 여부, 기능 테스트 결과
- **수동 테스트 체크리스트**: 사용자가 브라우저/코코포리아에서 확인해야 할 동작 1~3가지
- **잠재적 충돌 예상 파일**: (예: `popup.tsx`, `contents/isolated.ts` 등 공용 진입점 수정 여부)
```

---

## 4. 사용자 검수 및 선택적 머지 / 폐기

모든(또는 완료된) 에이전트의 리포트를 받은 뒤, 메인 폴더(`major-battle-helper`)에서 다음 순서로 처리합니다.

### 4.1 Diff 미리보기 (기능별 독립 검수)
```powershell
# 특정 기능 브랜치의 변경사항만 깔끔하게 확인
git diff main..feat/ownership --stat
git diff main..feat/ownership
```

### 4.2 마음에 드는 기능만 선택 머지
```powershell
# 1. 통과한 기능 A 머지 (--no-ff로 기능 단위 히스토리 보존)
git merge --no-ff feat/ownership

# 2. 통과한 기능 B 머지 (공용 파일인 popup.tsx 등 끝부분만 겹치면 에이전트에게 머지 충돌 해결 위임)
git merge --no-ff feat/emoji
```

### 4.3 마음에 안 들거나 보류할 기능 폐기 (다른 기능에 영향 0%)
```powershell
# Worktree 폴더와 브랜치를 한 번에 정리 (Junction 먼저 제거 후 worktree remove 권장)
Remove-Item "..\mbh-feat-emoji\node_modules"
git worktree remove ../mbh-feat-emoji
git branch -D feat/emoji
```

### 4.4 모든 작업 종료 후 전체 정리
```powershell
# 머지 완료된 worktree 제거
Remove-Item "..\mbh-feat-ownership\node_modules"
git worktree remove ../mbh-feat-ownership
git branch -d feat/ownership

# worktree 목록 확인 (메인 폴더 1개만 남으면 완료)
git worktree list
```

---

## 5. 워크플로우 효과 측정 체크리스트 (파일럿 테스트용)

이번 파일럿 테스트를 진행한 뒤 아래 항목을 체크해 보세요.

- [ ] **병렬 속도**: 2개 이상의 에이전트가 동시에 일해서 대기 시간이 줄었는가?
- [ ] **검수 피로도**: 기능별 리포트 + `git diff main..<브랜치>`로 리뷰하는 것이 이전보다 얼마나 쉬웠는가?
- [ ] **롤백/폐기 안전성**: 한 기능을 수정하거나 버릴 때 다른 기능 코드가 깨지지 않았는가?
- [ ] **머지 충돌 빈도**: 머지할 때 충돌이 몇 군데 났으며, 해결하는 데 걸린 시간은 몇 분인가?
- [ ] **향후 개선점**: 다음에는 어떤 부분을 자동화하거나 규칙으로 빼면 좋을까?

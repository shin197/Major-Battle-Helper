---
trigger: always_on
description: major-battle-helper 워크스페이스 개발, 검증, 이중 빌드 격리 규칙
---

# Major-Battle-Helper 워크스페이스 규칙

## 1. 아키텍처 및 월드 격리 (World Isolation)
- **MAIN World** (`contents/main.ts`, `core/main/`): 코코포리아 페이지와 같은 JS 컨텍스트에서 실행되며 Redux Store / React Fiber(`core/main/hijack.ts`, `utils/main/token.ts`)에 접근합니다.
- **ISOLATED World** (`contents/isolated.ts`, `features/`, `core/isolated/`): DOM UI 주입 및 사용자 인터랙션을 담당하며, `core/isolated/ccfolia-api.ts`(`ccf`)를 통해 MAIN World와 `postMessage` 기반 RPC로 통신합니다.
- 확장 오브젝트 용어는 UI/문서 전반에서 **`트레이`**, **`그룹`**, **`스티커`**, **`라벨`**, **`커스텀 스키마`**로 일관되게 표기합니다.

## 2. 이중 빌드 격리 규칙 (Dual-Build Isolation)
자세한 내용은 [DUAL_BUILD_ARCHITECTURE.md](../../DUAL_BUILD_ARCHITECTURE.md)를 따릅니다.
1. **단방향 의존성**: 공용 영역(`contents/`, `features/`, `core/`, `utils/`, `popup.tsx`)에서 `~major-battle/...`을 정적/동적으로 `import`하지 않습니다.
2. **메이저배틀 전용 코드 격리**: 룰 전용 판정식, 명령어, 데이터, HUD는 `major-battle/` 내부에만 작성하고 `major-battle/contents/isolated.ts` 또는 `major-battle/contents/main.ts`를 통해 등록합니다.
3. **런타임 토글 연동**: `major-battle/` 기능은 `utils/feature-manager.ts`의 `loadFeatures` / `loadMainFeatures`에 `id: "major-battle"`로 등록합니다.
4. **공용 파일 최소 분기**: 불가피한 분기는 `process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true"` 형태만 허용합니다.

## 3. 검증 및 빌드 정책 (이중 빌드 생략 규칙)
- **일반 코드 수정 후**: `pnpm build:public` 및 `pnpm build:major`를 실행하지 **않습니다**. 대신 아래 두 가지만 실행해 빠르게 검증합니다.
  1. `pnpm exec tsc --noEmit`
  2. `pnpm verify:isolation` (`node verify-public-bundle.js --source-only`)
- **이중 빌드(`pnpm build:public`, `pnpm build:major`) 실행 조건**:
  - 사용자가 명시적으로 빌드 또는 최종 통합 검증을 요청했을 때만 실행합니다.
  - 단, `package.json`, `.env.*`, `set-icon.js`, `set-icon-major.js` 등 빌드 파이프라인 자체를 수정한 경우에는 빌드 필요 여부를 안내하거나 확인합니다.

## 4. 작업 및 Git 수칙
- 사용자가 명시적으로 요청하기 전에는 `git commit`을 실행하지 않습니다.
- Windows PowerShell 환경이므로 명령어 체이닝 시 `&&` 대신 `;`를 사용합니다.

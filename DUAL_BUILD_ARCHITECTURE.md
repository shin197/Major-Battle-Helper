# 이중 빌드 아키텍처 가이드 (Dual-Build Architecture Guide for AI Agents)

이 문서는 본 저장소(`major-battle-helper`)를 수정하거나 기능을 추가하는 **AI 에이전트 및 개발자**가 반드시 숙지해야 하는 **물리적 코드 분리(Dual-Build Isolation) 설계 원칙**을 설명합니다.

---

## 1. 설계 배경 및 목표

이 프로젝트는 단일 코드베이스에서 **두 가지 서로 다른 배포 타겟**을 생성합니다.

| 빌드 구분 | 빌드 명령어 | 환경변수 파일 | 확장 프로그램 이름 | 포함 범위 |
| :--- | :--- | :--- | :--- | :--- |
| **Public 빌드** | `pnpm build:public` | `.env.public` | **CCFolia Lover** | 모든 TTRPG 룰에서 유용한 **범용 편의성(QoL) 기능만** 포함 |
| **Major 빌드** | `pnpm build:major` / `pnpm dev` | `.env.major` / `.env.dev` | **Major Battle Helper** | 범용 기능 + **'메이저배틀' 전용 룰 자동화 코드** 모두 포함 |

### 핵심 보안 및 배포 요구사항
1. 일반 코코포리아 사용자는 특정 룰('메이저배틀') 전용 기능을 원하지 않을 수 있습니다.
2. **보안 및 비공개 룰 보호**를 위해, `public`으로 빌드된 결과물(`build/chrome-mv3-prod`)에는 `major-battle/` 디렉터리의 룰 로직·수식·데이터가 단순 런타임 `if` 분기로 숨겨지는 수준이 아니라 **번들 JS 파일 자체에서 물리적으로 완전히 제외(Zero-Byte Inclusion)**되어야 합니다.

---

## 2. 물리적 코드 제외 메커니즘

### 2.1 환경변수 매핑 (`.env.*`)

* **`.env.major` / `.env.dev`**
  ```env
  MAJOR_BATTLE_SCRIPT_ISOLATED="../major-battle/contents/isolated.ts"
  MAJOR_BATTLE_SCRIPT_MAIN="../major-battle/contents/main.ts"
  PLASMO_PUBLIC_MAJOR_BATTLE="true"
  PLASMO_PUBLIC_EXT_NAME="Major Battle Helper"
  PLASMO_PUBLIC_EXT_DESC="CCFolia Helper Extension for Major Battle"
  ```

* **`.env.public`**
  ```env
  MAJOR_BATTLE_SCRIPT_ISOLATED="../utils/empty.ts"
  MAJOR_BATTLE_SCRIPT_MAIN="../utils/empty.ts"
  PLASMO_PUBLIC_MAJOR_BATTLE="false"
  PLASMO_PUBLIC_EXT_NAME="CCFolia Lover"
  PLASMO_PUBLIC_EXT_DESC="CCFolia Helper Extension"
  ```

### 2.2 매니페스트 엔트리 치환 (`package.json` → `.plasmo/chrome-mv3.plasmo.manifest.json`)
`package.json`의 `manifest.content_scripts`는 환경변수 플레이스홀더(`$MAJOR_BATTLE_SCRIPT_ISOLATED`)를 참조합니다.

```json
"content_scripts": [
  {
    "matches": ["https://ccfolia.com/*"],
    "js": ["$MAJOR_BATTLE_SCRIPT_ISOLATED"]
  }
]
```

* Plasmo는 빌드 시작 시 `package.json`의 `manifest` 내 `$VAR` 문자열을 현재 `.env` 값으로 치환한 뒤 Parcel 번들러에 넘깁니다.
* 따라서 `public` 빌드 시 엔트리 포인트 자체가 빈 파일(`utils/empty.ts`)로 교체되며, Parcel의 모듈 의존성 그래프(Dependency Graph)가 `major-battle/contents/isolated.ts` 및 하위 모듈들을 **아예 탐색하지 않으므로 물리적으로 100% 배제**됩니다.
* 아이콘 역시 `prebuild:public`(`set-icon.js`)과 `prebuild:major` / `predev`(`set-icon-major.js`)를 통해 빌드 전 `assets/icon.png`를 물리적으로 교체합니다.

---

## 3. AI 에이전트 필수 준수 규칙 (Strict Rules)

코드를 작성하거나 리팩터링할 때 다음 4가지 규칙을 **절대 위반하지 마십시오.**

### 규칙 1: 공용 코드 → `major-battle/` 방향의 `import` 절대 금지 (One-Way Dependency)
* **공용 영역**(`contents/`, `features/`, `core/`, `utils/`, `popup.tsx`, `background.ts`)에서 `major-battle/` 내부의 어떤 파일도 정적/동적으로 `import` 해서는 안 됩니다.
  * ❌ 금지: `features/chat-input-box.ts`나 `contents/isolated.ts`, `contents/main.ts`에서 `import { ... } from "~major-battle/..."`
  * ✅ 허용: `major-battle/` 내부 파일에서 `import { ccf } from "~core/isolated/ccfolia-api"`, `import { ... } from "~features/..."`, `import { ... } from "~utils/..."`
* **이유**: 공용 파일에서 단 한 줄이라도 `~major-battle/...`을 `import`하면, 매니페스트 엔트리를 `empty.ts`로 바꾸더라도 공용 엔트리의 번들 그래프를 타고 `major-battle/` 코드가 `public` 빌드 산출물에 섞여 들어갑니다. 특히 모듈 내부에 최상위(Top-level) 실행 코드가 하나라도 있으면 번들러의 Tree-shaking(Dead Code Elimination)으로도 제거되지 않습니다.

### 규칙 2: 모든 메이저배틀 전용 로직은 `major-battle/` 내부에만 배치
* 메이저배틀 고유 판정식, 명령어(`/battle`, `/dmg`, `/u`, `/heal`), 동적 변수(`{S}`, `{S.#}`), 액션 자원 자동 차감(`【... 소모】`), 전용 데이터 테이블 등은 반드시 `major-battle/` 하위 파일에 작성하십시오.
* 기능 로딩은 반드시 `major-battle/contents/isolated.ts` 또는 메이저배틀 전용 MAIN 엔트리를 통해서만 등록하십시오.

### 규칙 3: 런타임 옵션 토글(`feature:major-battle`)과의 이중 연동
* `major` 빌드를 설치한 사용자도 확장 프로그램 팝업에서 **"메이저배틀 모드"** 스위치(`id: "major-battle"`)를 끄고 켤 수 있어야 합니다.
* 따라서 `major-battle/` 내의 기능 초기화 함수는 즉시 실행(Top-level side effect)하지 말고, 반드시 `utils/feature-manager.ts`의 `loadFeatures` 또는 `loadMainFeatures`에 `id: "major-battle"`로 등록하여 런타임 설정값을 따르도록 작성하십시오.

### 규칙 4: 공용 파일 내 분기가 불가피할 때의 작성법
* `popup.tsx`(토글 UI 노출 여부)나 `features/chat-input-box.ts`(기본 Ctrl+Enter 핸들러 중복 방지)처럼 공용 파일에서 빌드 종류만 확인해야 할 때는 오직 아래 형태만 사용하십시오.
  ```ts
  if (process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true") {
    // UI 노출 여부 등 최소한의 분기만 허용 (민감한 룰 로직이나 major-battle import 금지)
  }
  ```
* 프로덕션 빌드 시 Parcel이 `process.env.PLASMO_PUBLIC_MAJOR_BATTLE`을 `"false"` 문자열 리터럴로 인라인 치환하며, `"false" === "true"` 거짓 분기는 미니파이어 단계에서 제거됩니다. 단, 비공개 룰 수식이나 데이터 자체는 이 블록 안에도 넣지 말고 `major-battle/` 폴더로 분리하십시오.

---

## 4. Plasmo `MAIN` World 스크립트의 기술적 제약 및 주의사항

Chrome MV3 자체는 `manifest.json`의 `content_scripts`에 `"world": "MAIN"`을 지원하지만, 현재 프로젝트가 사용 중인 **Plasmo v0.90.5 (`@plasmohq/parcel-transformer-manifest@0.21.0`)**에는 다음과 같은 프레임워크 제약이 있습니다.

1. **`package.json`의 `manifest.content_scripts`에는 `"world": "MAIN"`을 직접 쓸 수 없음**:
   * `@plasmohq/parcel-transformer-manifest`의 내장 JSON Schema 검증기가 `content_scripts` 항목에서 `world` 키를 허용하지 않아(`additionalProperties: false`), 추가 시 `Invalid Web Extension manifest` 빌드 에러가 발생합니다.
   * `"world": "MAIN"` 없이 `$MAJOR_BATTLE_SCRIPT_MAIN`만 `manifest.content_scripts`에 넣으면 `ISOLATED` 월드로 주입되어 `window.__MY_REDUX` 및 `window.ccfoliaAPI`에 접근할 수 없습니다.
2. **Plasmo의 `world: "MAIN"` 자동 등록 방식**:
   * Plasmo는 오직 루트 `contents/` 폴더 내의 파일에서 `export const config: PlasmoCSConfig = { world: "MAIN", ... }`를 스캔하여 `.plasmo/static/background/main-world-scripts.ts`(`chrome.scripting.registerContentScripts`)를 자동 생성합니다.
3. **`MAIN` 월드 코드의 물리적 분리를 유지하는 방법**:
   * `contents/main.ts`에서 `~major-battle/...`을 직접 정적 `import`하면 하위 모듈의 Top-level 부수 효과로 인해 `public` 빌드에 코드가 남을 수 있습니다.
   * `MAIN` 월드 메이저배틀 기능까지 100% 물리적으로 분리하려면:
     * **방법 A (`prebuild` 브릿지 스왑)**: `set-icon.js` / `set-icon-major.js`와 동일하게 빌드 전 스크립트에서 `.gitignore` 처리된 `contents/major-main.ts`(`world: "MAIN"`)의 내용을 `major` 빌드 시에는 `import "~major-battle/contents/main"`, `public` 빌드 시에는 `export {}`로 교체합니다.
     * **방법 B (`ISOLATED` 경유 RPC 위임)**: 메시지 감시나 상태 패치를 이미 물리적으로 분리되어 있는 `major-battle/contents/isolated.ts`에서 `ccf` RPC 브릿지를 통해 수행합니다.

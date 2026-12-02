# 공용 구조체 · 태그 확장 기획 및 로드맵 (`STRUCT_EXPANSION_ROADMAP.md`)

본 문서는 코코포리아 확장 프로그램의 **공용 기반 레이어(`core/`, `features/`, `utils/`)**에서 동작하는 **보드 구조체(`#MBH_STRUCTS`) 및 태그(`[#태그]`) 시스템**을 범용적으로 대폭 확장하고, 이후 `major-battle/` 전용 규칙(버프 슬롯·지형 판정·진영 태그 등)이 깔끔하게 올라탈 수 있도록 3단계 확장 명세를 정의합니다.

> **아키텍처 원칙**
> - 모든 구조체·태그 코어 기능은 `public` 빌드(CCFolia Lover)에서도 동작하는 **범용 기능**으로 구현하며, `core/`, `features/`, `utils/`가 `major-battle/`을 역방향 `import`하지 않는 [DUAL_BUILD_ARCHITECTURE.md](./DUAL_BUILD_ARCHITECTURE.md) 원칙을 철저히 준수합니다.

---

## 1. 3대 확장 축 개요

```mermaid
flowchart TB
    P1["1단계: 태그 시스템 고도화 (이번 구현)"] --> P2["2단계: 정밀 컨테이너 레이아웃 엔진"]
    P2 --> P3["3단계: 구조체 템플릿/프리셋 스포너"]
    P1 --> P3
    P3 --> MB["후속: Major Battle 전용 연동<br/>(대시보드 버프 슬롯 · 지형 인접 · #아군/#적 자동화)"]
```

| 단계 | 핵심 목표 | 공용 레이어 위치 |
| :--- | :--- | :--- |
| **1단계 (구현 착수)** | 캐릭터 `@tags` 연동 · 구조체→파츠 단방향 동기화 · 다중 태그 쿼리(`AND`/`OR`/`제외`) & 통합 일괄 조작 · 공용 조회 API | `utils/tag-utils.ts`, `core/main/api/structs.ts`, `features/struct-manager.tsx`, `features/context-menu-actions.ts` |
| **2단계 (상세 설계)** | 최대 개수(`maxItems`), 내부 오프셋, 요소 간 간격(`gapX`/`gapY`), 90도 단위 회전(`0°/90°/180°/270°`)을 지원하는 컨테이너 자동 배치·재정렬 엔진 | `utils/types.ts`, `core/main/api/structs.ts`, `features/struct-manager.tsx` |
| **3단계 (설계 완료)** | 완성된 구조체를 템플릿(`templates[]`)으로 저장하고, 캐릭터 파츠 연결/복제/비움 옵션을 선택해 보드에 묶음 소환 + 자동 구조체 등록 | `utils/types.ts`, `core/main/api/structs.ts`, `features/struct-manager.tsx` |

---

## 2. 1단계 상세 명세: 태그 시스템 고도화 (구현 대상)

### 2.1 캐릭터(`roomCharacter`) 태그 지원 (`@tags` 파라미터)
- **저장 위치 (Source of Truth)**: 코코포리아 캐릭터 문서의 `params` 배열 내 `{ label: "@tags", value: "[#태그1] [#태그2]" }` 항목(`CHARACTER_TAG_PARAM_KEY = "@tags"`).
  - 캐릭터의 `memo`(RP/설정/시트 메모)를 오염시키지 않으면서, 채팅 팔레트에서도 `{@tags}` 형태로 참조 가능하고 캐릭터 JSON 복사·내보내기 시 함께 유지됩니다.
- **갱신 규칙**:
  - `@tags` 파라미터가 없으면 태그 추가 시 자동으로 `params` 끝에 생성하며, 기존 다른 파라미터들은 그대로 보존합니다.
  - 우클릭 컨텍스트 메뉴 `"태그 추가/제거..."` 및 `struct-manager` `[태그 관리]` 탭에서 `roomItem`·`roomMarker`와 동일하게 `roomCharacter`도 태그 편집 대상에 포함됩니다.

### 2.2 구조체(`BoardStructInstance.tags`) ↔ 직접 소속 파츠 단방향 동기화
- **동기화 방향**: `구조체 → 직접 소속 파츠` 단방향 푸시.
  1. 구조체 자체에 태그를 추가/제거하면, 해당 구조체에 직접 소속된 토큰(`roomItem`, `roomMarker`, `roomCharacter`)에 동일 `[#태그]`를 추가/제거합니다.
  2. 구조체에 새 파츠 토큰이 편입되면 구조체의 `tags`가 그 토큰에 자동 복사되며, 구조체에서 파츠가 제외(탈착)되면 해당 구조체의 `tags`가 그 토큰에서 회수됩니다.
- **경계 규칙**:
  - **컨테이너 자식 제외**: `isContainer: true` 슬롯(`buff_slot`, `debuff_slot`, `terrains` 등) 물리 영역 위에 일시적으로 올라와 있는 자식 토큰(`children`)은 구조체 소유 파츠가 아니므로 동기화 대상에서 제외합니다.
  - **하위 참조 구조체(`targetType: "struct"`) 재귀 전파 방지**: 참조된 다른 구조체까지 태그를 덮어쓰지 않습니다.
  - **개별 토큰 태그 보존**: 각 토큰에 개별적으로 붙어 있던 다른 `[#태그]`는 구조체 동기화 시 훼손되지 않습니다.

### 2.3 다중 태그 쿼리 (`AND` / `OR` / `제외`) 및 통합 일괄 조작
- **다중 태그 쿼리 (`TagQueryOptions`)**:
  - 포함 태그(`include: string[]`), 결합 방식(`mode: "all" | "any"`, 즉 `AND` / `OR`), 제외 태그(`exclude: string[]`)를 지원합니다.
- **통합 일괄 조작 (토큰 + 캐릭터 + 구조체)**:
  - **보드에서 선택**: `roomItem`(`item`), `roomMarker`(`marker`), `roomCharacter`(`character`) 모두 보드 선택 대상으로 매핑.
  - **나타내기 / 숨기기**: 스크린 패널(`roomItem.active`)뿐 아니라 캐릭터(`roomCharacter.active`)까지 일괄 활성/비활성 전환.
  - **위치 고정 / 해제**: `locked` 지원 토큰 일괄 패치.
  - **크기 고정 / 해제**: `freezed` 지원 토큰 일괄 패치.
  - **일괄 삭제**: 확인 프롬프트 후 일반 토큰은 `ccf.tokens.delete()`, 캐릭터는 `ccf.characters.delete()`로 안전하게 삭제.
  - **구조체 매칭 카드**: 현재 태그 조건에 일치하는 `BoardStructInstance`도 함께 조회하여, 해당 구조체 소속 파츠 전체에 일괄 조작(선택·숨김·표시·고정·삭제)을 실행할 수 있습니다.
- **공용 API 확장 (`ccf.structs` / `core/main/api/structs.ts`)**:
  - `findTokensByTags(query, options?)`: 태그 조건을 만족하는 `BoardToken[]` 반환.
  - `findStructsByTags(query)`: 태그 조건을 만족하는 `ResolvedBoardStruct[]` 반환.
  - `updateTokensTags(ops)`: 최신 Redux 상태 기준 안전한 일괄 태그 추가/제거/이름 변경.
  - `syncStructTagsToTokens(structId, tagsToAdd, tagsToRemove)`: 구조체→직접 소속 파츠 태그 동기화.

---

## 3. 2단계 상세 명세: 정밀 컨테이너 레이아웃 엔진

코코포리아 보드의 슬롯/지형 패널은 단순 직사각형 격자가 아니라 **패널 내부 상단 제목표시줄(헤더)**, **슬롯 최대 개수 제한**, **아이콘 간 여백**, **패널 회전(90도 단위)** 등 실전 배치 제약이 존재합니다. 이를 처리하기 위해 스키마 필드(`StructFieldDef`)에 정밀 레이아웃 설정을 도입합니다.

### 3.1 설정 스키마 (`ContainerLayoutConfig`)
```ts
export interface ContainerLayoutConfig {
  /** 최대 수용 개수 (0 또는 미지정 시 물리 면적이 허용하는 만큼 무제한) */
  maxItems?: number
  /** 컨테이너 로컬 기준 상/좌/우/하 여백 (그리드 단위, 소수점 허용 예: 0.5, 1) */
  offsetTop?: number
  offsetLeft?: number
  offsetRight?: number
  offsetBottom?: number
  /** 배치되는 자식 토큰 간의 가로/세로 간격 (그리드 단위, 기본 0) */
  gapX?: number
  gapY?: number
  /** 기본 채움 진행 순서 (로컬 회전 0° 기준) */
  flow?: "row" | "col"
  /** 공간/최대 개수 초과 시 동작: "reject"(배치 거부) | "adjacent"(컨테이너 인접 바깥 이어배치) */
  overflowPolicy?: "reject" | "adjacent"
}
```
- `StructFieldDef.containerLayout`에 기본 규칙을 정의하고, 필요 시 `BoardStructInstance.containerLayoutOverrides?.[fieldKey]`로 특정 인스턴스만 덮어쓸 수 있게 합니다.

### 3.2 90도 단위 회전 (`0° | 90° | 180° | 270°`) 기하 보정 모델
1. **`BoardToken.angle` 추출**: `normalizeToken()`에서 코코포리아 토큰의 `angle`(도 단위)을 추출하고, 배치 엔진에서는 가장 가까운 90도(`(((Math.round((angle || 0) / 90) * 90) % 360) + 360) % 360`)로 양자화(`0 | 90 | 180 | 270`)합니다. (90도 단위가 아닌 임의 각도 회전은 지원 대상에서 제외하거나 가장 가까운 90도로 경고 안내)
2. **회전에 따른 유효 외곽 박스 및 오프셋 변환**:
   - 원본 크기 `(W, H)`와 로컬 여백 `(T, L, R, B)`에 대해:
     - `0°`: 유효 크기 `(W, H)`, 여백 `(T, L, R, B)`, 기본 진행 방향 `+x → +y`
     - `90°` (시계 방향): 유효 크기 `(H, W)`, 여백 `(L, B, T, R)`, 진행 축 교환 (`+y → -x`)
     - `180°`: 유효 크기 `(W, H)`, 여백 `(B, R, T, L)`, 진행 방향 `-x → -y`
     - `270°`: 유효 크기 `(H, W)`, 여백 `(R, T, B, L)`, 진행 축 교환 (`-y → +x`)
   - 유효 내부 사각형 `innerRect = { left, top, right, bottom }`을 산출하여, 패널 제목 헤더 영역(예: `offsetTop: 1`)이 회전 방향에 따라 항상 비워진 채로 슬롯 좌표가 계산됩니다.
3. **슬롯 탐색 & 재정렬 (`placeInContainer` / `arrangeContainer`)**:
   - **최대 개수 검사**: 현재 컨테이너 내부 자식 수 `>= maxItems`이면 `overflowPolicy`에 따라 거부 또는 외부 인접 슬롯으로 분기.
   - **겹침 없는 스캔**: 대상 토큰 크기 `(tw, th)`와 `(gapX, gapY)`를 고려해 `innerRect` 안에서 기존 자식 토큰과 겹치지 않는 첫 좌표를 탐색하여 이동(`tokens.patch`).
   - **일괄 재정렬**: 컨테이너 내부 기존 자식 토큰들을 규칙된 여백·간격·회전 진행 순서대로 깔끔하게 재정렬합니다.

---

## 4. 3단계 상세 명세: 구조체 템플릿 / 프리셋 복제 스포너

### 4.1 템플릿 데이터 구조 (`BoardStructTemplate`)
`#MBH_STRUCTS` (`BoardStructStoreData.templates`)에 저장되며, 기준점(원점) 대비 상대 좌표(`dx`, `dy`)로 파츠 구성을 보관합니다.
```ts
export interface StructTemplatePartSpec {
  fieldKey: string
  /** "clone"(토큰 복제) | "character_prompt"(소환 시 캐릭터 연결/복제/비움 선택) | "skip" */
  spawnMode: "clone" | "character_prompt" | "skip"
  tokens: Array<{
    type: BoardTokenType
    dx: number
    dy: number
    width: number
    height: number
    z: number
    angle?: number
    payload: Record<string, any> // imageUrl, memo/text/name/color/locked/freezed 또는 캐릭터 스냅샷
  }>
}

export interface BoardStructTemplate {
  id: string
  name: string
  schemaId: string
  tags?: string[]
  syncMovement?: boolean
  parts: StructTemplatePartSpec[]
  createdAt: number
}
```

### 4.2 소환 시 캐릭터(`roomCharacter`) 파츠 3가지 처리 모드
템플릿에서 소환 모달을 열었을 때 `roomCharacter`가 포함된 파츠마다 아래 3가지 중 하나를 선택합니다.
1. **`기존 캐릭터 연결`**: 현재 방의 캐릭터 드롭다운에서 선택 → 소환된 대시보드 패널들과 함께 하나의 새 구조체로 즉시 바인딩(필요 시 해당 캐릭터 토큰을 템플릿 상대 좌표 위치로 이동 옵션 제공).
2. **`새 캐릭터로 복제`**: 템플릿 저장 당시의 캐릭터 스냅샷(`status`, `params`, `faces`, `iconUrl`, `commands` 등)으로 `ccf.characters.create()` 호출 → 새 캐릭터 + 새 패널 일체를 보드에 동시 생성하고 구조체 등록.
3. **`비움 (패널만 소환)`**: 캐릭터 파츠는 `null`로 비워두고 스크린/마커 패널 배치만 복제·구조체 등록.

### 4.3 후속 동기화
- 소환 직후 새 `BoardStructInstance`를 `#MBH_STRUCTS`에 자동 저장하며, 템플릿에 `tags`가 설정되어 있으면 **1단계 구조체→파츠 단방향 태그 동기화**를 즉시 적용합니다.

---

## 5. 후속 Major Battle 전용 소비 연동 (예정)

위 1~3단계가 공용 레이어에 구축되면, `major-battle/`은 별도 중복 구현 없이 다음 기능을 바로 얹을 수 있습니다.
1. **`캐릭터 대시보드` 버프/디버프 자동 슬롯 연동**: `resolveAll()` + `[#버프]`/`[#디버프]`/`[#부담]` 태그 + 2단계 `placeInContainer`를 연결하여, 버프 탭에서 드롭/적용 시 캐릭터 대시보드 `buff_slot`·`debuff_slot` 안 빈 칸에 자동 정렬(최대 개수 초과 알림 포함).
2. **`#아군` / `#적` / `#엄폐물` 캐릭터·기물 태그 연동**: `ccf.structs.findTokensByTags`로 전투 탭 진영 자동 분류 및 기물 파괴 판정 연동.
3. **`전장 지형 세트` 태그(`[#고지대]`, `[#은폐]`, `[#단절]`) + 유닛 위치 감지**: `terrains` 컨테이너의 `childStructs`를 읽어 어느 캐릭터가 어느 지형 위에 있는지 실시간 판별.

// verify-public-bundle.js — Public 빌드(CCFolia Lover)의 Major Battle 코드 Zero-Byte 물리적 배제 검증기
const fs = require("fs")
const path = require("path")

const ROOT_DIR = __dirname
const args = process.argv.slice(2)
const sourceOnly = args.includes("--source-only")
const customDirArg = args.find((a) => !a.startsWith("--"))
const BUILD_DIR = path.resolve(
  ROOT_DIR,
  customDirArg || "build/chrome-mv3-prod"
)

// major-battle/ 내 모든 핵심 모듈을 커버하는 고유 시그니처 목록 (공용 코드에는 존재하지 않는 문자열/식별자)
const FORBIDDEN_SIGNATURES = [
  // 브랜드 / UI / 로그 시그니처
  { pattern: "Major Battle Helper", reason: "확장 프로그램 Major 타이틀 노출" },
  { pattern: "Major-Battle", reason: "Major-Battle 런타임 로그/태그 포함" },
  { pattern: "메이저배틀", reason: "메이저배틀 UI/설명 텍스트 포함" },
  { pattern: "Major Battle 수식 기능", reason: "isolated.ts 초기화 로그 포함" },
  { pattern: "룰셋 플러그인 활성화", reason: "dicebot.ts 초기화 로그 포함" },

  // 주사위 판정 및 결과 저장 (dicebot.ts, dice-roll.ts, dice-result.ts, dice-var-exp.ts)
  { pattern: "🎲S=", reason: "dice-roll.ts 판정 배지 시그니처 포함" },
  { pattern: "ccf:lastDiceResult", reason: "dice-result.ts 스토리지 키 포함" },
  { pattern: "applyMajorBattleDiceResult", reason: "dice-roll.ts 판정 함수 식별자 포함" },
  { pattern: "expandDiceVars", reason: "dice-var-exp.ts 변수 치환 식별자 포함" },

  // 전투 초기화 및 데미지 계산 (battle-init.ts, enter-eval-mb.ts)
  { pattern: "초기마력", reason: "battle-init.ts 전투 초기화 파라미터 포함" },
  { pattern: "초기방어도", reason: "battle-init.ts 전투 초기화 파라미터 포함" },
  { pattern: "초기행동력", reason: "battle-init.ts 전투 초기화 파라미터 포함" },
  { pattern: "초기주사위", reason: "battle-init.ts 전투 초기화 파라미터 포함" },
  { pattern: "초기잔류", reason: "battle-init.ts 전투 초기화 파라미터 포함" },
  { pattern: "엄폐방사", reason: "battle-init.ts 고유 데미지 타입 로직 포함" },
  { pattern: "절반방사", reason: "battle-init.ts 고유 데미지 타입 로직 포함" },
  { pattern: "절반폭발", reason: "battle-init.ts 고유 데미지 타입 로직 포함" },
  { pattern: "registerMajorBattleHooks", reason: "register-hooks.ts 플러그인 등록 식별자 포함" },
  { pattern: "major-battle:dice-vars", reason: "register-hooks.ts 변수 훅 ID 포함" },
  { pattern: "major-battle:dmg", reason: "register-hooks.ts 명령어 훅 ID 포함" },

  // 액션 선언 자원 자동 차감 (action-cost.ts)
  { pattern: "mbh:processedActionCostMsgs:", reason: "action-cost.ts 세션 스토리지 키 포함" },
  { pattern: "액션 자원 차감 완료", reason: "action-cost.ts 로그 문자열 포함" },
  { pattern: "parseActionResourceCosts", reason: "action-cost.ts 파서 식별자 포함" },
  { pattern: "handleActionCostFromState", reason: "action-cost.ts 상태 핸들러 식별자 포함" },

  // 생성된 도감 데이터 (data/*.generated.ts)
  { pattern: "BUFF_CATALOG", reason: "buffs.generated.ts 버프 도감 데이터 포함" },
  { pattern: "getBuffCatalogEntry", reason: "buffs.generated.ts 버프 도감 조회 함수 포함" },

  // MajorRoomState 및 전광판 모드 스위치 (room-state.ts, scoreboard.ts)
  { pattern: "#MBH_MAJOR_STATE", reason: "room-state.ts 시나리오 노트 키 포함" },
  { pattern: "saveMajorRoomState", reason: "room-state.ts 상태 저장 함수 포함" },
  { pattern: "switchScoreboardMode", reason: "scoreboard.ts 모드 전환 함수 포함" },
  { pattern: "major-battle:room-state", reason: "room-state.ts Undo 훅 ID 포함" },
  { pattern: "major-battle:mode", reason: "register-hooks.ts /mode 명령어 훅 ID 포함" },

  // 메이저배틀 관제탑 HUD 및 버프 스포너 (major-battle/hud/*)
  { pattern: "mbh-major-hud-root", reason: "major-hud.tsx HUD 루트 컨테이너 ID 포함" },
  { pattern: "mbh:majorHudPrefs:v1", reason: "major-hud.tsx 로컬 스토리지 키 포함" },
  { pattern: "initMajorBattleHud", reason: "major-hud.tsx 초기화 함수 포함" },
  { pattern: "spawnBuffToken", reason: "buff-spawner.ts 버프 토큰 생성 함수 포함" },
  { pattern: "major-battle:buff-spawner", reason: "buff-spawner.ts Undo 훅 ID 포함" },
  { pattern: "major-battle:hud", reason: "register-hooks.ts /hud 명령어 훅 ID 포함" },

  // Milestone 2: 턴/행동권 관제 및 공격 대기열 (combat-manager.ts, tab-queue.tsx)
  { pattern: "computeQueuedAttackDamage", reason: "combat-manager.ts 대기열 피해 계산 함수 포함" },
  { pattern: "advanceCombatTurn", reason: "combat-manager.ts 턴 진행 함수 포함" },
  { pattern: "major-battle:qdmg", reason: "register-hooks.ts /qdmg 명령어 훅 ID 포함" },
  { pattern: "major-battle:queue-effect", reason: "register-hooks.ts /q 명령어 훅 ID 포함" }
]

function toUnicodeEscaped(str) {
  let out = ""
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code > 127) {
      out += "\\u" + code.toString(16).padStart(4, "0")
    } else {
      out += str[i]
    }
  }
  return out
}

function walkFiles(dir, ignoreDirs = new Set()) {
  if (!fs.existsSync(dir)) return []
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (ignoreDirs.has(entry.name)) continue
      results.push(...walkFiles(fullPath, ignoreDirs))
    } else {
      results.push(fullPath)
    }
  }
  return results
}

function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1")
}

const errors = []

// ============================================================================
// [1단계] 공용 소스 코드 -> major-battle/ 방향 import 정적 감사
// ============================================================================
const SHARED_IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".plasmo",
  "build",
  "dist",
  "out",
  "legacy",
  "major-battle"
])

const IMPORT_MAJOR_REGEX =
  /\b(?:import|export)\b[\s\S]*?\bfrom\s*["'`][^"'`]*major-battle[^"'`]*["'`]|\bimport\s*\(\s*["'`][^"'`]*major-battle[^"'`]*["'`]\s*\)|\bimport\s*["'`][^"'`]*major-battle[^"'`]*["'`]|\brequire\s*\(\s*["'`][^"'`]*major-battle[^"'`]*["'`]\s*\)/g

for (const file of walkFiles(ROOT_DIR, SHARED_IGNORE_DIRS)) {
  const rel = path.relative(ROOT_DIR, file).replace(/\\/g, "/")
  if (!/\.(ts|tsx|js|jsx|mjs)$/.test(rel)) continue
  // 자동 생성 브릿지 파일 및 검증/빌드 스크립트 자체는 별도 규칙으로 검사
  if (
    rel === "contents/major-main.ts" ||
    rel === "verify-public-bundle.js" ||
    rel === "set-icon-major.js" ||
    rel === "set-icon.js"
  ) {
    continue
  }

  const raw = fs.readFileSync(file, "utf8")
  const uncommented = stripComments(raw)
  IMPORT_MAJOR_REGEX.lastIndex = 0
  let match
  while ((match = IMPORT_MAJOR_REGEX.exec(uncommented)) !== null) {
    errors.push(
      `[소스 격리 위반] 공용 파일 '${rel}'에서 major-battle 모듈을 직접 참조하고 있습니다: ${match[0].trim()}`
    )
  }
}

if (!sourceOnly) {
  // Public 빌드 상태에서는 contents/major-main.ts 브릿지가 존재하면 안 됨
  const bridgePath = path.join(ROOT_DIR, "contents/major-main.ts")
  if (fs.existsSync(bridgePath)) {
    errors.push(
      "[브릿지 잔류] Public 상태임에도 'contents/major-main.ts'가 남아 있습니다. (node set-icon.js 실행 필요)"
    )
  }

  // ============================================================================
  // [2단계] 빌드 디렉터리 및 manifest.json 검증
  // ============================================================================
  if (!fs.existsSync(BUILD_DIR)) {
    errors.push(`[빌드 폴더 없음] 검증할 빌드 산출물 경로가 없습니다: ${BUILD_DIR}`)
  } else {
    const manifestPath = path.join(BUILD_DIR, "manifest.json")
    if (!fs.existsSync(manifestPath)) {
      errors.push(`[매니페스트 없음] ${manifestPath} 파일을 찾을 수 없습니다.`)
    } else {
      const manifestRaw = fs.readFileSync(manifestPath, "utf8")
      const manifest = JSON.parse(manifestRaw)

      if (/major\s*battle/i.test(manifest.name || "")) {
        errors.push(
          `[매니페스트 오염] manifest.name이 Public 이름이 아닙니다: "${manifest.name}"`
        )
      }
      if (/major\s*battle/i.test(manifest.description || "")) {
        errors.push(
          `[매니페스트 오염] manifest.description에 Major Battle 문구가 포함되어 있습니다: "${manifest.description}"`
        )
      }
      if (/major-main|major-battle/i.test(manifestRaw)) {
        errors.push(
          "[매니페스트 오염] manifest.json 내부에 major 관련 스크립트 경로가 남아 있습니다."
        )
      }
    }

    // ============================================================================
    // [3단계] 번들 파일 전수 Zero-Byte 시그니처 스캔
    // ============================================================================
    const bundleFiles = walkFiles(BUILD_DIR)
    let scannedCount = 0

    for (const file of bundleFiles) {
      const rel = path.relative(BUILD_DIR, file).replace(/\\/g, "/")

      if (/major-main|major-battle/i.test(rel)) {
        errors.push(`[번들 청크 잔류] 금지된 Major 전용 번들 파일이 존재합니다: ${rel}`)
      }

      if (!/\.(js|mjs|cjs|html|css|json|map)$/.test(rel)) continue
      scannedCount++

      const content = fs.readFileSync(file, "utf8")
      const contentLower = content.toLowerCase()

      for (const sig of FORBIDDEN_SIGNATURES) {
        const plainFound = content.includes(sig.pattern)
        const escapedPattern = toUnicodeEscaped(sig.pattern)
        const escapedFound =
          escapedPattern !== sig.pattern &&
          contentLower.includes(escapedPattern.toLowerCase())

        if (plainFound || escapedFound) {
          errors.push(
            `[코드 유출 감지] '${rel}' 내부에서 금지된 시그니처 "${sig.pattern}" 발견 (${sig.reason})`
          )
        }
      }
    }

    if (scannedCount === 0) {
      errors.push(`[검증 실패] ${BUILD_DIR} 내부에 검사할 번들 파일이 없습니다.`)
    }
  }
}

// ============================================================================
// 결과 리포트 출력
// ============================================================================
if (errors.length > 0) {
  console.error("\n❌ [Zero-Byte Verification FAILED] Public 격리 검증에 실패했습니다!")
  for (const err of errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
} else {
  if (sourceOnly) {
    console.log(
      "✅ [Zero-Byte Source Audit PASSED] 공용 코드 내 major-battle 의존성이 0건임을 확인했습니다."
    )
  } else {
    console.log(
      `✅ [Zero-Byte Bundle Audit PASSED] '${path.relative(ROOT_DIR, BUILD_DIR)}' 내 Major Battle 코드/문자열 포함 0건 확인 완료!`
    )
  }
}

// set-icon-major.js — Major 빌드/개발 환경 사전 준비 (아이콘 + MAIN 월드 엔트리 브릿지 생성)
const fs = require("fs")
const path = require("path")

const sourcePath = path.resolve(__dirname, "assets/icon-majorbattle.png")
const targetPath = path.resolve(__dirname, "assets/icon.png")
const majorMainBridgePath = path.resolve(__dirname, "contents/major-main.ts")

try {
  if (fs.existsSync(sourcePath)) {
    fs.copyFileSync(sourcePath, targetPath)
    console.log(
      "🎨 [Target: MAJOR] 확장 프로그램 아이콘이 'icon-majorbattle.png'(으)로 설정되었습니다."
    )
  } else {
    console.warn(
      `⚠️ [Target: MAJOR] 원본 아이콘을 찾을 수 없습니다: ${sourcePath}`
    )
  }
} catch (error) {
  console.error("❌ 아이콘 복사 중 에러 발생:", error)
}

try {
  const bridgeCode = [
    "// ⚠️ 자동 생성 파일 (set-icon-major.js에 의해 생성됨 — 직접 수정 금지)",
    'import type { PlasmoCSConfig } from "plasmo"',
    "",
    'import "~major-battle/contents/main"',
    "",
    "export const config: PlasmoCSConfig = {",
    '  matches: ["https://ccfolia.com/rooms/*"],',
    '  world: "MAIN",',
    '  run_at: "document_idle"',
    "}",
    ""
  ].join("\n")

  fs.writeFileSync(majorMainBridgePath, bridgeCode, "utf8")
  console.log(
    "⚔️ [Target: MAJOR] MAIN 월드 브릿지 엔트리(contents/major-main.ts)가 활성화되었습니다."
  )
} catch (error) {
  console.error("❌ MAIN 월드 브릿지 생성 중 에러 발생:", error)
  process.exit(1)
}

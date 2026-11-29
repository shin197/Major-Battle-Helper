// set-icon.js — Public 빌드 사전 준비 (아이콘 + MAIN 월드 엔트리 브릿지 물리 제거)
const fs = require("fs")
const path = require("path")

const sourcePath = path.resolve(__dirname, "assets/icon-default.png")
const targetPath = path.resolve(__dirname, "assets/icon.png")
const majorMainBridgePath = path.resolve(__dirname, "contents/major-main.ts")

try {
  if (fs.existsSync(sourcePath)) {
    fs.copyFileSync(sourcePath, targetPath)
    console.log(
      "🎨 [Target: PUBLIC] 확장 프로그램 아이콘이 'icon-default.png'(으)로 설정되었습니다."
    )
  } else {
    console.warn(
      `⚠️ [Target: PUBLIC] 원본 아이콘을 찾을 수 없습니다: ${sourcePath}`
    )
  }
} catch (error) {
  console.error("❌ 아이콘 복사 중 에러 발생:", error)
}

try {
  if (fs.existsSync(majorMainBridgePath)) {
    fs.unlinkSync(majorMainBridgePath)
    console.log(
      "🔒 [Target: PUBLIC] MAIN 월드 브릿지 엔트리(contents/major-main.ts)가 물리적으로 제거되었습니다."
    )
  } else {
    console.log(
      "🔒 [Target: PUBLIC] MAIN 월드 브릿지 엔트리가 비활성 상태입니다."
    )
  }
} catch (error) {
  console.error("❌ MAIN 월드 브릿지 제거 중 에러 발생:", error)
  process.exit(1)
}

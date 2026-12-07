import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"
import { getGridCoordinateFromMouse, lastMousePos } from "~utils/mouse-tracker"

export function initCustomClipboard() {
  document.addEventListener(
    "paste",
    async (e: ClipboardEvent) => {
      if (!e.isTrusted) return

      const clipboardText = e.clipboardData?.getData("text")
      if (!clipboardText) return

      try {
        const parsed = JSON.parse(clipboardText)

        // 1. 확장 오브젝트 메타데이터를 포함하는 다중/방 간 토큰 번들(ccfTokenBundle) 붙여넣기
        if (
          parsed &&
          parsed.kind === "ccfTokenBundle" &&
          Array.isArray(parsed.items)
        ) {
          e.preventDefault()
          e.stopImmediatePropagation()

          const pasteOrigin = getGridCoordinateFromMouse(
            lastMousePos.x,
            lastMousePos.y
          )

          try {
            const res = await ccf.structs.spawnCloneBundle(parsed, pasteOrigin)
            if (res.createdStructCount > 0) {
              showToast(
                `\u{1F4CB} ${res.createdTokenCount}개 토큰 · ${res.createdStructCount}개 확장 오브젝트를 붙여넣었습니다.`
              )
            } else {
              showToast(`\u{1F4CB} ${res.createdTokenCount}개의 토큰을 붙여넣었습니다.`)
            }
          } catch (err) {
            console.error("[Clipboard] 번들 붙여넣기 실패:", err)
            showToast(`❌ 번들 붙여넣기 실패`)
          }
          return
        }

        // 2. 코코포리아 단일 클립보드 규격 폴백
        if (parsed && typeof parsed === "object" && parsed.kind) {
          if (parsed.kind === "character") return

          const supportedTypes = [
            "roomItem",
            "roomMarker",
            "roomDice",
            "roomDeck"
          ]
          if (supportedTypes.includes(parsed.kind)) {
            e.preventDefault()
            e.stopImmediatePropagation()

            const payload = parsed.data || {}
            parsed.x = 0
            parsed.y = 0
            parsed.locked = false

            try {
              if (parsed.kind === "roomDice") {
                await ccf.diceTokens.create(payload)
              } else {
                await ccf.tokens.create(parsed.kind as any, payload)
              }
              showToast(`✅ 토큰 붙여넣기 완료!`)
            } catch {
              showToast(`❌ 토큰 생성 실패`)
            }
          }
        }
      } catch {
        // 일반 텍스트 붙여넣기(채팅 등)는 무시
        return
      }
    },
    {
      capture: true
    }
  )
}

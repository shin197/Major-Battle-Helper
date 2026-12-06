import { ccf } from "~core/isolated/ccfolia-api"
import { sanitizeFloatingTextSingleLine } from "~utils/extension-objects"

const EDITOR_ID = "mb-item-label-editor"

/**
 * 다이얼로그 내부에서 실제 필드 스택 컨테이너와 '고급 설정' 바로 앞 삽입 위치를 찾습니다.
 * (Emotion 래퍼 div 전체를 고급 설정으로 오인해 맨 위에 삽입되는 문제를 방지합니다.)
 */
function findInsertionContainerAndAnchor(dlg: HTMLElement): {
  container: HTMLElement
  beforeEl: HTMLElement | null
} {
  const form = dlg.querySelector<HTMLElement>("form")
  const scope =
    form?.querySelector<HTMLElement>(".MuiDialogContent-root") ||
    dlg.querySelector<HTMLElement>(".MuiDialogContent-root") ||
    form ||
    dlg

  const memoField = scope.querySelector<HTMLElement>("textarea, .MuiFilledInput-root")

  // 1) '고급 설정' 텍스트를 가진 말단(leaf) 요소부터 거슬러 올라가며,
  //    다른 필드(memoField)와 같은 부모를 공유하는 직계 아코디언 블록을 찾습니다.
  const allEls = Array.from(scope.querySelectorAll<HTMLElement>("*"))
  const leafAdv = allEls.find(
    (el) => el.children.length === 0 && el.textContent?.trim() === "고급 설정"
  )
  if (leafAdv) {
    let cur: HTMLElement | null = leafAdv
    while (cur && cur.parentElement && cur.parentElement !== scope) {
      if (memoField && cur.parentElement.contains(memoField)) {
        return { container: cur.parentElement, beforeEl: cur }
      }
      cur = cur.parentElement
    }
    if (cur && cur.parentElement === scope) {
      return { container: scope, beforeEl: cur }
    }
  }

  // 2) 폴백: '뒷면 이미지 선택' 또는 '이미지 선택' 버튼 블록 바로 다음
  const buttons = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
  const imgBtn =
    buttons.find((b) => b.textContent?.trim() === "뒷면 이미지 선택") ||
    buttons.find((b) => b.textContent?.trim() === "이미지 선택")
  if (imgBtn) {
    let cur: HTMLElement | null = imgBtn
    while (cur && cur.parentElement && cur.parentElement !== scope) {
      if (memoField && cur.parentElement.contains(memoField)) {
        return {
          container: cur.parentElement,
          beforeEl: cur.nextElementSibling as HTMLElement | null
        }
      }
      cur = cur.parentElement
    }
  }

  // 3) 최종 폴백: 메모 필드 블록 바로 다음
  if (memoField) {
    let cur: HTMLElement | null = memoField
    while (cur && cur.parentElement && cur.parentElement !== scope) {
      if (cur.parentElement.children.length >= 3) {
        return {
          container: cur.parentElement,
          beforeEl: cur.nextElementSibling as HTMLElement | null
        }
      }
      cur = cur.parentElement
    }
  }

  const actionsEl =
    Array.from(scope.children).find((el) => el.classList.contains("MuiDialogActions-root")) ||
    null
  return { container: scope, beforeEl: actionsEl as HTMLElement | null }
}

function resolveThemeColors(dlg: HTMLElement) {
  const filledRoot = dlg.querySelector<HTMLElement>(".MuiFilledInput-root")
  const filledBg = filledRoot
    ? window.getComputedStyle(filledRoot).backgroundColor
    : "rgba(255, 255, 255, 0.09)"

  const sampleLabel = dlg.querySelector<HTMLElement>(".MuiInputLabel-root")
  const labelColor = sampleLabel
    ? window.getComputedStyle(sampleLabel).color
    : "rgba(255, 255, 255, 0.7)"

  const outlinedBtn = dlg.querySelector<HTMLButtonElement>("button.MuiButton-outlined")
  const outlinedStyle = outlinedBtn ? window.getComputedStyle(outlinedBtn) : null
  const btnBorder = outlinedStyle?.borderColor || "rgba(255, 255, 255, 0.23)"
  const btnColor = outlinedStyle?.color || "#ffffff"

  return { filledBg, labelColor, btnBorder, btnColor }
}

export async function injectItemLabelEditor(dlg: HTMLElement, itemId: string) {
  if (!itemId || dlg.querySelector(`#${EDITOR_ID}`)) return

  const raw = await ccf.tokens.getById(itemId).catch(() => null)
  if (!raw || raw._type !== "roomItem") return
  if (!document.body.contains(dlg) || dlg.querySelector(`#${EDITOR_ID}`)) return

  const initialClean = sanitizeFloatingTextSingleLine(
    typeof raw.ownerName === "string" ? raw.ownerName : ""
  )

  const { container, beforeEl } = findInsertionContainerAndAnchor(dlg)
  const { filledBg, labelColor, btnBorder, btnColor } = resolveThemeColors(dlg)

  const root = document.createElement("div")
  root.id = EDITOR_ID
  Object.assign(root.style, {
    display: "flex",
    alignItems: "stretch",
    gap: "8px",
    marginTop: "12px",
    marginBottom: "8px",
    width: "100%",
    boxSizing: "border-box"
  })

  // MUI FilledInput 외관을 따르되 Emotion 레이아웃 클래스(css-*) 충돌 없이 직접 스타일 구성
  const fieldBox = document.createElement("div")
  Object.assign(fieldBox.style, {
    flex: "1 1 auto",
    minWidth: "0",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    backgroundColor: filledBg,
    borderRadius: "4px 4px 0 0",
    padding: "7px 12px 6px",
    borderBottom: "1px solid rgba(255, 255, 255, 0.42)",
    transition: "border-color 0.15s, background-color 0.15s",
    boxSizing: "border-box"
  })

  const fieldLabel = document.createElement("label")
  fieldLabel.textContent = "라벨"
  Object.assign(fieldLabel.style, {
    display: "block",
    fontSize: "12px",
    lineHeight: "1.2",
    color: labelColor,
    marginBottom: "3px",
    userSelect: "none",
    transition: "color 0.15s"
  })

  const input = document.createElement("input")
  input.type = "text"
  input.value = initialClean
  input.placeholder = "패널 중앙에 표시할 문구"
  Object.assign(input.style, {
    width: "100%",
    padding: "2px 0 1px",
    border: "none",
    outline: "none",
    background: "transparent",
    color: "inherit",
    fontSize: "15px",
    fontFamily: "inherit",
    lineHeight: "1.4",
    boxSizing: "border-box"
  })

  let isFocused = false
  fieldBox.addEventListener("mouseenter", () => {
    if (!isFocused) {
      fieldBox.style.borderBottom = "1px solid rgba(255, 255, 255, 0.87)"
    }
  })
  fieldBox.addEventListener("mouseleave", () => {
    if (!isFocused) {
      fieldBox.style.borderBottom = "1px solid rgba(255, 255, 255, 0.42)"
    }
  })
  input.addEventListener("focus", () => {
    isFocused = true
    fieldLabel.style.color = "rgb(33, 150, 243)"
    fieldBox.style.borderBottom = "2px solid rgb(33, 150, 243)"
    fieldBox.style.paddingBottom = "5px"
  })
  input.addEventListener("blur", () => {
    isFocused = false
    fieldLabel.style.color = labelColor
    fieldBox.style.borderBottom = "1px solid rgba(255, 255, 255, 0.42)"
    fieldBox.style.paddingBottom = "6px"
  })
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault()
      input.blur()
    }
  })

  fieldBox.appendChild(fieldLabel)
  fieldBox.appendChild(input)

  // Outlined Button 스타일 (width: 100% Emotion 클래스 복사 없이 독립 구성)
  const clearBtn = document.createElement("button")
  clearBtn.type = "button"
  clearBtn.textContent = "비우기"
  Object.assign(clearBtn.style, {
    flex: "0 0 auto",
    width: "auto",
    minWidth: "68px",
    margin: "0",
    padding: "0 14px",
    borderRadius: "4px",
    border: `1px solid ${btnBorder}`,
    backgroundColor: "transparent",
    color: btnColor,
    fontSize: "13px",
    fontWeight: "500",
    fontFamily: "inherit",
    whiteSpace: "nowrap",
    cursor: "pointer",
    transition: "background-color 0.15s, border-color 0.15s, opacity 0.15s",
    boxSizing: "border-box"
  })

  clearBtn.addEventListener("mouseenter", () => {
    if (!clearBtn.disabled) {
      clearBtn.style.backgroundColor = "rgba(255, 255, 255, 0.08)"
      clearBtn.style.borderColor = "rgba(255, 255, 255, 0.55)"
    }
  })
  clearBtn.addEventListener("mouseleave", () => {
    clearBtn.style.backgroundColor = "transparent"
    clearBtn.style.borderColor = btnBorder
  })

  let deleteClicked = false

  const syncClearDisabled = () => {
    const empty = sanitizeFloatingTextSingleLine(input.value).length === 0
    clearBtn.disabled = empty
    clearBtn.style.opacity = empty ? "0.38" : "1"
    clearBtn.style.cursor = empty ? "default" : "pointer"
    if (empty) {
      clearBtn.style.backgroundColor = "transparent"
      clearBtn.style.borderColor = btnBorder
    }
  }
  syncClearDisabled()

  input.addEventListener("input", () => {
    deleteClicked = false
    syncClearDisabled()
  })
  clearBtn.addEventListener("click", () => {
    deleteClicked = false
    input.value = ""
    syncClearDisabled()
    input.focus()
  })

  root.appendChild(fieldBox)
  root.appendChild(clearBtn)

  if (beforeEl && beforeEl.parentElement === container) {
    container.insertBefore(root, beforeEl)
  } else {
    container.appendChild(root)
  }

  // 삭제 버튼 클릭 여부 추적 (토큰 삭제 시 불필요한 라벨 패치 방지)
  dlg.addEventListener(
    "click",
    (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest("button")
      if (btn && btn.textContent?.trim() === "삭제") {
        deleteClicked = true
      }
    },
    true
  )

  let lastCommitted = initialClean
  let savedOnClose = false

  const flushOnClose = async () => {
    if (savedOnClose || deleteClicked) return
    savedOnClose = true

    const nextClean = sanitizeFloatingTextSingleLine(input.value)
    if (nextClean === lastCommitted) return

    await new Promise((resolve) => setTimeout(resolve, 60))
    const latest = await ccf.tokens.getById(itemId).catch(() => null)
    if (!latest || latest._type !== "roomItem") return

    try {
      if (nextClean.length === 0) {
        // 빈 값일 때는 ownerName: null만 적용하고 clickAction은 건드리지 않음
        await ccf.tokens.patch(itemId, { ownerName: null })
      } else {
        const patchData: Record<string, any> = {
          owner: null,
          ownerName: nextClean
        }
        if (latest.closed === true) {
          patchData.closed = false
        }
        await ccf.tokens.patch(itemId, patchData)
      }
      lastCommitted = nextClean
    } catch (err) {
      console.warn("[BattleHelper] 스크린 패널 라벨 자동 저장 실패:", err)
    }
  }

  const removalObserver = new MutationObserver(() => {
    if (!document.body.contains(dlg)) {
      removalObserver.disconnect()
      void flushOnClose()
    }
  })
  removalObserver.observe(document.body, { childList: true })
}

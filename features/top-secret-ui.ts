import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"

const CONTROLS_CLASS = "mb-ts-controls"
const STYLE_ID = "mb-top-secret-ui-style"

const localPeekCache = new Map<
  string,
  { charName?: string; command?: string; roll: any }
>()
const localPeekExpanded = new Set<string>()
const busyMessageIds = new Set<string>()

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = `
    .${CONTROLS_CLASS} {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 6px;
      pointer-events: auto;
    }
    .mb-ts-btn-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .mb-ts-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 9px;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.4;
      border-radius: 4px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(255, 255, 255, 0.08);
      color: #f3f4f6;
      cursor: pointer;
      transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
    }
    .mb-ts-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.16);
      border-color: rgba(255, 255, 255, 0.4);
    }
    .mb-ts-btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .mb-ts-btn--peek {
      border-color: rgba(167, 139, 250, 0.45);
      background: rgba(139, 92, 246, 0.16);
      color: #ddd6fe;
    }
    .mb-ts-btn--peek:hover:not(:disabled) {
      background: rgba(139, 92, 246, 0.28);
      border-color: rgba(167, 139, 250, 0.75);
    }
    .mb-ts-btn--reveal {
      border-color: rgba(56, 189, 248, 0.45);
      background: rgba(14, 165, 233, 0.16);
      color: #bae6fd;
    }
    .mb-ts-btn--reveal:hover:not(:disabled) {
      background: rgba(14, 165, 233, 0.28);
      border-color: rgba(56, 189, 248, 0.75);
    }
    .mb-ts-peek-box {
      padding: 5px 8px;
      border-radius: 4px;
      border-left: 3px solid #a78bfa;
      background: rgba(17, 24, 39, 0.65);
      color: #e5e7eb;
      font-size: 12px;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .mb-ts-peek-box[data-tone="success"] {
      border-left-color: #22c55e;
      color: #bbf7d0;
    }
    .mb-ts-peek-box[data-tone="failure"] {
      border-left-color: #ef4444;
      color: #fecaca;
    }
    .mb-ts-peek-box[data-tone="critical"] {
      border-left-color: #38bdf8;
      color: #bae6fd;
    }
    .mb-ts-peek-box[data-tone="fumble"] {
      border-left-color: #f97316;
      color: #fed7aa;
    }
  `
  document.head.appendChild(style)
}

function getRollTone(roll: any): string {
  if (!roll) return "normal"
  if (roll.critical) return "critical"
  if (roll.fumble) return "fumble"
  if (roll.success) return "success"
  if (roll.failure) return "failure"
  return "normal"
}

function renderControlsContent(container: HTMLElement, msgId: string) {
  container.innerHTML = ""

  const isBusy = busyMessageIds.has(msgId)
  const cached = localPeekCache.get(msgId)
  const isExpanded = !!cached && localPeekExpanded.has(msgId)

  const btnRow = document.createElement("div")
  btnRow.className = "mb-ts-btn-row"

  const peekBtn = document.createElement("button")
  peekBtn.type = "button"
  peekBtn.className = "mb-ts-btn mb-ts-btn--peek"
  peekBtn.disabled = isBusy
  peekBtn.textContent = isExpanded
    ? "숨기기"
    : cached
      ? "판정"
      : "확인"

  peekBtn.addEventListener("click", async (e) => {
    e.stopPropagation()
    e.preventDefault()

    if (localPeekCache.has(msgId)) {
      if (localPeekExpanded.has(msgId)) {
        localPeekExpanded.delete(msgId)
      } else {
        localPeekExpanded.add(msgId)
      }
      renderControlsContent(container, msgId)
      return
    }

    if (busyMessageIds.has(msgId)) return
    busyMessageIds.add(msgId)
    peekBtn.disabled = true
    revealBtn.disabled = true
    peekBtn.textContent = "판정 중..."

    try {
      const res = await ccf.topSecret.peek(msgId)
      if (!res.ok || !res.roll) {
        showToast(res.error || "GM 확인에 실패했습니다.")
      } else {
        localPeekCache.set(msgId, {
          charName: res.charName,
          command: res.command,
          roll: res.roll
        })
        localPeekExpanded.add(msgId)
      }
    } catch (err: any) {
      showToast(err?.message || "GM 확인 중 오류가 발생했습니다.")
    } finally {
      busyMessageIds.delete(msgId)
      renderControlsContent(container, msgId)
    }
  })

  const revealBtn = document.createElement("button")
  revealBtn.type = "button"
  revealBtn.className = "mb-ts-btn mb-ts-btn--reveal"
  revealBtn.disabled = isBusy
  revealBtn.textContent = isBusy ? "공개 중..." : "전체 공개"

  revealBtn.addEventListener("click", async (e) => {
    e.stopPropagation()
    e.preventDefault()

    if (busyMessageIds.has(msgId)) return
    busyMessageIds.add(msgId)
    peekBtn.disabled = true
    revealBtn.disabled = true
    revealBtn.textContent = "공개 중..."

    try {
      const res = await ccf.topSecret.reveal(msgId)
      if (!res.ok) {
        showToast(res.error || "결과 공개에 실패했습니다.")
        busyMessageIds.delete(msgId)
        renderControlsContent(container, msgId)
        return
      }
      localPeekCache.delete(msgId)
      localPeekExpanded.delete(msgId)
      busyMessageIds.delete(msgId)
      container.remove()
    } catch (err: any) {
      showToast(err?.message || "결과 공개 중 오류가 발생했습니다.")
      busyMessageIds.delete(msgId)
      renderControlsContent(container, msgId)
    }
  })

  btnRow.appendChild(peekBtn)
  btnRow.appendChild(revealBtn)
  container.appendChild(btnRow)

  if (isExpanded && cached) {
    const peekBox = document.createElement("div")
    peekBox.className = "mb-ts-peek-box"
    peekBox.setAttribute("data-tone", getRollTone(cached.roll))
    const who = cached.charName || "익명"
    const cmd = cached.command ? ` (${cached.command})` : ""
    const resultText = cached.roll?.result || JSON.stringify(cached.roll)
    peekBox.textContent = `${who}${cmd}\n${resultText}`
    container.appendChild(peekBox)
  }
}

function syncSealedMessageControls() {
  const isGm = document.documentElement.getAttribute("data-mb-is-gm") === "true"
  const listItems = document.querySelectorAll("ul.MuiList-root .MuiListItem-root")

  listItems.forEach((node) => {
    const item = node as HTMLElement
    const msgId = item.getAttribute("data-msg-id") || ""
    const tsState = item.getAttribute("data-msg-top-secret")
    const existingControls = item.querySelector(`.${CONTROLS_CLASS}`) as HTMLElement | null

    if (!isGm || tsState !== "sealed" || !msgId) {
      if (existingControls) existingControls.remove()
      return
    }

    injectStyles()

    if (existingControls) {
      if (existingControls.getAttribute("data-ts-msg-id") !== msgId) {
        existingControls.setAttribute("data-ts-msg-id", msgId)
        renderControlsContent(existingControls, msgId)
      }
      return
    }

    const controls = document.createElement("div")
    controls.className = CONTROLS_CLASS
    controls.setAttribute("data-ts-msg-id", msgId)
    renderControlsContent(controls, msgId)

    const textRoot = item.querySelector(".MuiListItemText-root")
    if (textRoot) {
      textRoot.appendChild(controls)
    } else {
      item.appendChild(controls)
    }
  })
}

let isUiInitialized = false

export function initTopSecretUi() {
  if (isUiInitialized) return
  isUiInitialized = true

  document.addEventListener("mb-tags-applied", syncSealedMessageControls)
  setTimeout(syncSealedMessageControls, 2200)
}

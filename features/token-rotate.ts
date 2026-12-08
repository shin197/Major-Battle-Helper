import { getServices } from "~core/main/hijack"
import { structs } from "~core/main/api/structs"
import { tokens } from "~core/main/api/tokens"
import { resolveDialExtConfig, resolveStructKind } from "~utils/extension-objects"
import { getPanelRoot } from "~utils/elements"
import { showToast } from "~utils/isolated/toast"
import { findItemIdFromDom } from "~utils/main/token"

const ROTATE_STEPS = [45, 30, 15, 90] as const
const DEFAULT_ROTATE_STEP = 45
const STEP_STORAGE_KEY = "mbh:rotateStepDeg"
const BTN_ID = "mbh-rotate-step-btn"
const MENU_ID = "mbh-rotate-step-menu"
const DIALOG_BACKDROP_ID = "mbh-angle-dialog-backdrop"
const STYLE_ID = "mbh-token-rotate-style"

const ROTATABLE_TYPES = new Set(["roomItem", "roomMarker", "roomCharacter"])

let currentStepDeg: number = loadSavedStep()
let lastHoveredTokenId: string | null = null
let activeAngleDialogClose: (() => void) | null = null
let observedAnchorParent: Element | null = null
let anchorResizeObserver: ResizeObserver | null = null
let pulseTimer: ReturnType<typeof setTimeout> | null = null

// 연속 R/Shift+R 연타 시 Redux 반영 전 덮어쓰기를 방지하기 위한 단기 각도 캐시
const pendingAngleCache = new Map<
  string,
  { angle: number; sawInRedux: boolean; expiresAt: number }
>()

function loadSavedStep(): number {
  try {
    const raw = window.localStorage.getItem(STEP_STORAGE_KEY)
    const parsed = raw ? Number(raw) : DEFAULT_ROTATE_STEP
    if (ROTATE_STEPS.includes(parsed as any)) return parsed
  } catch {
    // ignore
  }
  return DEFAULT_ROTATE_STEP
}

function saveStep(step: number) {
  currentStepDeg = step
  try {
    window.localStorage.setItem(STEP_STORAGE_KEY, String(step))
  } catch {
    // ignore
  }
  updateStepButtonAppearance()
  triggerStepButtonPulse()
}

function normalizeAngle(deg: number): number {
  const rounded = Math.round(deg * 100) / 100
  const mod = ((rounded % 360) + 360) % 360
  return Object.is(mod, -0) ? 0 : mod
}

function ensureRotateStyle() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = `
    #${BTN_ID} {
      position: absolute;
      z-index: 103;
      min-width: 34px;
      height: 28px;
      padding: 0 6px;
      border: none;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      cursor: pointer;
      user-select: none;
      font-family: "Roboto", "Noto Sans KR", sans-serif;
      font-size: 11px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      line-height: 1;
      letter-spacing: -0.2px;
      background: rgba(255, 255, 255, 0.94);
      color: #262626;
      box-shadow: 0 2px 5px rgba(0, 0, 0, 0.28);
      transition: background-color 0.15s, color 0.15s, transform 0.12s, box-shadow 0.18s;
    }
    #${BTN_ID}:hover {
      background: #ffffff;
      box-shadow: 0 4px 10px rgba(0, 0, 0, 0.34);
    }
    #${BTN_ID}:active {
      transform: scale(0.93);
    }
    #${BTN_ID}[data-pulse="true"] {
      background: #ffffff;
      box-shadow: 0 0 0 3px rgba(33, 150, 243, 0.38), 0 4px 10px rgba(0, 0, 0, 0.28);
    }
    #${MENU_ID} {
      position: fixed;
      z-index: 1500;
      min-width: 152px;
      background: rgba(33, 33, 33, 0.96);
      color: #f8fafc;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 8px;
      padding: 4px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      font-family: "Roboto", "Noto Sans KR", sans-serif;
      font-size: 12px;
      backdrop-filter: blur(8px);
    }
    #${MENU_ID} .mbh-rot-menu-item {
      width: 100%;
      border: none;
      background: transparent;
      color: inherit;
      padding: 6px 10px;
      border-radius: 5px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      cursor: pointer;
      font-size: 12px;
      text-align: left;
    }
    #${MENU_ID} .mbh-rot-menu-item:hover {
      background: rgba(255, 255, 255, 0.1);
    }
    #${MENU_ID} .mbh-rot-menu-item[data-active="true"] {
      color: #60a5fa;
      font-weight: 700;
    }
    #${MENU_ID} .mbh-rot-menu-sep {
      height: 1px;
      margin: 4px 2px;
      background: rgba(255, 255, 255, 0.12);
    }
  `
  document.head.appendChild(style)
}

function getDialConfigForToken(tokenId: string): { baseAngle: number } | null {
  try {
    const storeData = structs.loadStore()
    for (const st of storeData.structs || []) {
      const schema = (storeData.schemas || []).find((sc) => sc.id === st.schemaId) || null
      if (resolveStructKind(st, schema) !== "dial") continue
      const ref = Array.isArray(st.parts?.panel) ? st.parts.panel[0] : st.parts?.panel
      if (ref?.tokenId === tokenId) {
        const cfg = resolveDialExtConfig(st.extConfig)
        return { baseAngle: normalizeAngle(cfg.baseAngle) }
      }
    }
  } catch {
    // ignore
  }
  return null
}

function getEffectiveTokenAngle(token: any): number {
  const tid = token?.id || token?._id
  const reduxAngle =
    typeof token?.angle === "number" && Number.isFinite(token.angle)
      ? normalizeAngle(token.angle)
      : 0
  if (tid) {
    const cached = pendingAngleCache.get(tid)
    if (cached) {
      const now = Date.now()
      if (now >= cached.expiresAt) {
        pendingAngleCache.delete(tid)
      } else if (Math.abs(reduxAngle - cached.angle) < 0.01) {
        cached.sawInRedux = true
        return cached.angle
      } else if (cached.sawInRedux) {
        // 외부(예: 다이얼 스냅백)에 의해 Redux 각도가 갱신된 경우 캐시 즉시 폐기
        pendingAngleCache.delete(tid)
        return reduxAngle
      } else {
        return cached.angle
      }
    }
  }
  return reduxAngle
}

function collectTargetTokenIds(includeHoveredFallback = true): string[] {
  const ids: string[] = []
  const seen = new Set<string>()

  // 1. 확장 프로그램 선택(점선 테두리) 우선
  const bulkEls = document.querySelectorAll<HTMLElement>('[data-bulk-selected="true"]')
  for (const el of bulkEls) {
    if (!el.isConnected) continue
    const id = findItemIdFromDom(el)
    if (id && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }

  // 2. Redux selectedObjects 확인
  if (ids.length === 0) {
    try {
      const { store } = getServices()
      const selectedObjects = store.getState()?.app?.state?.selectedObjects
      if (Array.isArray(selectedObjects)) {
        for (const obj of selectedObjects) {
          const id = typeof obj?.id === "string" ? obj.id : ""
          if (id && !seen.has(id)) {
            seen.add(id)
            ids.push(id)
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. 선택된 것이 없으면 마지막 호버 토큰 폴백
  if (ids.length === 0 && includeHoveredFallback && lastHoveredTokenId) {
    ids.push(lastHoveredTokenId)
  }

  return ids
}

function resolveRotatableTargets(includeHoveredFallback = true): {
  targets: Array<{ id: string; _type: string; angle: number; name?: string }>
  lockedCount: number
} {
  const candidateIds = collectTargetTokenIds(includeHoveredFallback)
  if (candidateIds.length === 0) return { targets: [], lockedCount: 0 }

  const targets: Array<{ id: string; _type: string; angle: number; name?: string }> = []
  let lockedCount = 0

  for (const id of candidateIds) {
    const raw = tokens.getById(id)
    if (!raw || !ROTATABLE_TYPES.has(raw._type)) continue
    if (raw.locked === true) {
      lockedCount++
      continue
    }
    const tid = raw.id || raw._id || id
    targets.push({
      id: tid,
      _type: raw._type,
      angle: getEffectiveTokenAngle(raw),
      name: raw.name || raw.memo || raw.text || undefined
    })
  }

  return { targets, lockedCount }
}

async function applyAngleUpdates(
  items: Array<{ id: string; _type: string; nextAngle: number; deltaDeg?: number }>
): Promise<void> {
  if (items.length === 0) return
  const now = Date.now()
  const updates = items.map((item) => {
    let normalized = normalizeAngle(item.nextAngle)
    const dialCfg = getDialConfigForToken(item.id)
    if (dialCfg) {
      // 다이얼 토큰은 정반대(±180°) 위치에 멈추면 회전 방향이 모호해지므로 180° 경계를 살짝 회피
      const rel = normalizeAngle(normalized - dialCfg.baseAngle)
      if (Math.abs(rel - 180) < 0.5) {
        const dir = item.deltaDeg && item.deltaDeg < 0 ? -1 : 1
        normalized = normalizeAngle(normalized - dir * 45)
      }
    }
    const raw = tokens.getById(item.id)
    const curReduxAngle =
      typeof raw?.angle === "number" && Number.isFinite(raw.angle)
        ? normalizeAngle(raw.angle)
        : 0
    pendingAngleCache.set(item.id, {
      angle: normalized,
      sawInRedux: Math.abs(curReduxAngle - normalized) < 0.01,
      expiresAt: now + 1500
    })
    return {
      id: item.id,
      _type: item._type,
      data: { angle: normalized }
    }
  })
  await tokens.patchBulk(updates)
}

async function rotateByDelta(deltaDeg: number) {
  const { targets, lockedCount } = resolveRotatableTargets(true)
  if (targets.length === 0) {
    if (lockedCount > 0) {
      showToast("🔒 위치 고정된 토큰은 회전할 수 없습니다.")
    }
    return
  }

  try {
    await applyAngleUpdates(
      targets.map((t) => ({
        id: t.id,
        _type: t._type,
        nextAngle: t.angle + deltaDeg,
        deltaDeg
      }))
    )
  } catch (err) {
    console.error("[BattleHelper] 토큰 회전 실패:", err)
    showToast("❗ 토큰 회전 중 오류가 발생했습니다.")
  }
}

function closeStepMenu() {
  const existing = document.getElementById(MENU_ID)
  if (existing) existing.remove()
}

function openStepMenu(anchorBtn: HTMLElement) {
  if (document.getElementById(MENU_ID)) {
    closeStepMenu()
    return
  }

  const menu = document.createElement("div")
  menu.id = MENU_ID

  for (const step of ROTATE_STEPS) {
    const item = document.createElement("button")
    item.type = "button"
    item.className = "mbh-rot-menu-item"
    item.dataset.active = String(currentStepDeg === step)

    const left = document.createElement("span")
    left.textContent = `${step}° 단위`
    const right = document.createElement("span")
    right.textContent = currentStepDeg === step ? "✓" : ""

    item.append(left, right)
    item.addEventListener("click", (e) => {
      e.stopPropagation()
      saveStep(step)
      closeStepMenu()
      showToast(`\u{1F4D0} 회전 단위를 ${step}°로 변경했습니다.`)
    })
    menu.appendChild(item)
  }

  const sep = document.createElement("div")
  sep.className = "mbh-rot-menu-sep"
  menu.appendChild(sep)

  const directBtn = document.createElement("button")
  directBtn.type = "button"
  directBtn.className = "mbh-rot-menu-item"
  const dl = document.createElement("span")
  dl.textContent = "각도 직접 입력..."
  const dr = document.createElement("span")
  dr.textContent = "Alt+R"
  dr.style.opacity = "0.65"
  dr.style.fontSize = "11px"
  directBtn.append(dl, dr)
  directBtn.addEventListener("click", (e) => {
    e.stopPropagation()
    closeStepMenu()
    openAngleDialog()
  })
  menu.appendChild(directBtn)

  document.body.appendChild(menu)

  const btnRect = anchorBtn.getBoundingClientRect()
  const menuRect = menu.getBoundingClientRect()
  const leftPos = Math.max(8, btnRect.left - menuRect.width - 8)
  const topPos = Math.max(
    8,
    Math.min(window.innerHeight - menuRect.height - 8, btnRect.top - 4)
  )
  menu.style.left = `${Math.round(leftPos)}px`
  menu.style.top = `${Math.round(topPos)}px`

  const onOutside = (ev: MouseEvent) => {
    const target = ev.target as Node | null
    if (menu.contains(target) || anchorBtn.contains(target)) return
    closeStepMenu()
    window.removeEventListener("mousedown", onOutside, true)
  }
  setTimeout(() => {
    window.addEventListener("mousedown", onOutside, true)
  }, 0)
}

function triggerStepButtonPulse() {
  const btn = document.getElementById(BTN_ID)
  if (!btn) return
  btn.dataset.pulse = "true"
  if (pulseTimer) clearTimeout(pulseTimer)
  pulseTimer = setTimeout(() => {
    pulseTimer = null
    const cur = document.getElementById(BTN_ID)
    if (cur) delete cur.dataset.pulse
  }, 220)
}

function updateStepButtonAppearance() {
  const btn = document.getElementById(BTN_ID)
  if (!btn) return
  btn.title = `회전 단위: ${currentStepDeg}° (클릭: 단위 순환 · 우클릭: 목록 / Alt+R: 직접 입력)`
  const labelEl = btn.querySelector<HTMLElement>("[data-mbh-rot-label='true']")
  if (labelEl) {
    labelEl.textContent = `${currentStepDeg}°`
  }
}

/**
 * 보드 우측 하단의 점선 사각형 버튼(HighlightAltIcon / Ctrl + ドラッグ)을 찾습니다.
 * 찾지 못하면 세로 줌 슬라이더 상단 버튼을 폴백으로 사용합니다.
 */
function findBottomRightTopAnchorButton(): HTMLButtonElement | null {
  const highlightIconBtn = document
    .querySelector<SVGElement>('svg[data-testid="HighlightAltIcon"]')
    ?.closest("button") as HTMLButtonElement | null
  if (highlightIconBtn) {
    const r = highlightIconBtn.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) return highlightIconBtn
  }

  const ariaBtn = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Ctrl + ドラッグ"], button[aria-label*="Ctrl +"]'
  )
  if (ariaBtn) {
    const r = ariaBtn.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) return ariaBtn
  }

  const sliders = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.MuiSlider-vertical, .MuiSlider-root[aria-orientation="vertical"], .MuiSlider-root'
    )
  )

  let zoomSlider: HTMLElement | null = null
  let sliderRect: DOMRect | null = null

  for (const s of sliders) {
    const r = s.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    if (r.height > r.width && r.right > window.innerWidth * 0.35 && r.bottom > window.innerHeight * 0.4) {
      zoomSlider = s
      sliderRect = r
      break
    }
  }

  if (!zoomSlider || !sliderRect) return null

  const sliderCenterX = sliderRect.left + sliderRect.width / 2
  const scope = zoomSlider.parentElement?.parentElement || document.body

  let bestBtn: HTMLButtonElement | null = null
  let bestTop = Infinity

  for (const btn of Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))) {
    if (btn.id === BTN_ID) continue
    if (btn.closest(".MuiDrawer-root, .MuiDialog-root, .MuiPopover-root, header")) continue
    const r = btn.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0 || r.width > 72 || r.height > 72) continue
    if (r.bottom > sliderRect.top + 4) continue

    const btnCenterX = r.left + r.width / 2
    if (Math.abs(btnCenterX - sliderCenterX) > 26) continue

    if (r.top < bestTop) {
      bestTop = r.top
      bestBtn = btn
    }
  }

  return bestBtn
}

function syncRotateButtonPosition() {
  ensureRotateStyle()

  const anchorBtn = findBottomRightTopAnchorButton()
  let btn = document.getElementById(BTN_ID) as HTMLButtonElement | null

  if (!anchorBtn) {
    if (btn) btn.style.display = "none"
    return
  }

  // anchorWrapper = <div class="sc-obpKB fCzTuh"> (position: absolute; right: 29px; bottom: 230px; ...)
  const anchorWrapper = anchorBtn.parentElement
  const rawHost = anchorWrapper?.parentElement || null
  const useHostRelative =
    !!rawHost &&
    rawHost !== document.body &&
    window.getComputedStyle(rawHost).position !== "static"
  const mountHost: HTMLElement = useHostRelative ? rawHost! : document.body

  if (!btn) {
    btn = document.createElement("button")
    btn.id = BTN_ID
    btn.type = "button"
    btn.innerHTML = `
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;pointer-events:none;">
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <polyline points="21 3 21 9 15 9" />
      </svg>
      <span data-mbh-rot-label="true"></span>
    `

    btn.addEventListener("click", (e) => {
      e.preventDefault()
      e.stopPropagation()
      closeStepMenu()
      const idx = ROTATE_STEPS.indexOf(currentStepDeg as any)
      const nextStep = ROTATE_STEPS[(idx + 1) % ROTATE_STEPS.length]
      saveStep(nextStep)
      showToast(`\u{1F4D0} 회전 단위: ${nextStep}°`)
    })

    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault()
      e.stopPropagation()
      openStepMenu(btn!)
    })

    mountHost.appendChild(btn)
    updateStepButtonAppearance()
  } else if (btn.parentElement !== mountHost) {
    mountHost.appendChild(btn)
  }

  btn.style.display = "inline-flex"
  btn.style.position = useHostRelative ? "absolute" : "fixed"
  btn.style.left = "auto"
  btn.style.top = "auto"

  const anchorRect = anchorBtn.getBoundingClientRect()
  const btnRect = btn.getBoundingClientRect()

  if (useHostRelative) {
    const hostRect = mountHost.getBoundingClientRect()
    const anchorCenterFromRight = hostRect.right - (anchorRect.left + anchorRect.width / 2)
    const rightPx = Math.round(anchorCenterFromRight - btnRect.width / 2)
    const bottomPx = Math.round(hostRect.bottom - anchorRect.top + 10)

    btn.style.right = `${Math.max(8, rightPx)}px`
    btn.style.bottom = `${Math.max(8, bottomPx)}px`
  } else {
    const anchorCenterFromRight = window.innerWidth - (anchorRect.left + anchorRect.width / 2)
    const rightPx = Math.round(anchorCenterFromRight - btnRect.width / 2)
    const bottomPx = Math.round(window.innerHeight - anchorRect.top + 10)

    btn.style.right = `${Math.max(8, rightPx)}px`
    btn.style.bottom = `${Math.max(8, bottomPx)}px`
  }

  const anchorHost = anchorWrapper || anchorBtn
  if (anchorResizeObserver && anchorHost !== observedAnchorParent) {
    anchorResizeObserver.disconnect()
    observedAnchorParent = anchorHost
    anchorResizeObserver.observe(anchorHost)
    if (useHostRelative) anchorResizeObserver.observe(mountHost)
    const drawer = document.querySelector(".MuiDrawer-docked")
    if (drawer) anchorResizeObserver.observe(drawer)
  }
}

function openAngleDialog() {
  if (activeAngleDialogClose) {
    activeAngleDialogClose()
    return
  }

  const { targets, lockedCount } = resolveRotatableTargets(true)
  if (targets.length === 0) {
    if (lockedCount > 0) {
      showToast("🔒 위치 고정된 토큰의 각도는 변경할 수 없습니다.")
    } else {
      showToast("❗ 각도를 조절할 토큰을 먼저 선택하거나 마우스를 올려주세요.")
    }
    return
  }

  const existing = document.getElementById(DIALOG_BACKDROP_ID)
  if (existing) existing.remove()

  const isSingle = targets.length === 1
  const initialAngle = normalizeAngle(targets[0].angle)

  const backdrop = document.createElement("div")
  backdrop.id = DIALOG_BACKDROP_ID
  Object.assign(backdrop.style, {
    position: "fixed",
    inset: "0",
    zIndex: "21000",
    background: "rgba(0, 0, 0, 0.56)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif'
  })

  const modal = document.createElement("div")
  Object.assign(modal.style, {
    width: "min(360px, calc(100vw - 32px))",
    background: "#181b23",
    border: "1px solid rgba(255, 255, 255, 0.14)",
    borderRadius: "11px",
    padding: "16px 18px",
    boxShadow: "0 18px 48px rgba(0, 0, 0, 0.65)",
    color: "#f8fafc",
    display: "flex",
    flexDirection: "column",
    gap: "10px"
  })

  const header = document.createElement("div")
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px"
  })

  const titleEl = document.createElement("div")
  titleEl.textContent = "🔄 토큰 각도 세부 조정"
  Object.assign(titleEl.style, {
    fontSize: "14px",
    fontWeight: "700",
    color: "#60a5fa"
  })

  const badgeEl = document.createElement("div")
  badgeEl.textContent = isSingle ? `현재 ${initialAngle}°` : `${targets.length}개 선택됨`
  Object.assign(badgeEl.style, {
    fontSize: "11.5px",
    fontWeight: "600",
    color: "#cbd5e1",
    background: "rgba(255, 255, 255, 0.08)",
    padding: "2px 8px",
    borderRadius: "999px"
  })

  header.append(titleEl, badgeEl)
  modal.appendChild(header)

  const descEl = document.createElement("div")
  descEl.textContent =
    "숫자만 입력하면 해당 각도로 설정되며, +15 또는 -15처럼 부호를 붙이면 현재 각도에서 증감합니다."
  Object.assign(descEl.style, {
    fontSize: "11.5px",
    color: "#94a3b8",
    lineHeight: "1.45"
  })
  modal.appendChild(descEl)

  const input = document.createElement("input")
  input.type = "text"
  input.value = isSingle ? String(initialAngle) : ""
  input.placeholder = isSingle ? "예: 30, +15, -15" : "예: 0, 45, +15, -30"
  Object.assign(input.style, {
    width: "100%",
    boxSizing: "border-box",
    padding: "8px 10px",
    borderRadius: "7px",
    border: "1px solid rgba(255, 255, 255, 0.18)",
    background: "#0f172a",
    color: "#f8fafc",
    fontSize: "14px",
    fontWeight: "600",
    outline: "none"
  })
  modal.appendChild(input)

  // 빠른 각도 설정/증감 칩
  const quickRow = document.createElement("div")
  Object.assign(quickRow.style, {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px"
  })

  const makeQuickChip = (label: string, onClick: () => void) => {
    const chip = document.createElement("button")
    chip.type = "button"
    chip.textContent = label
    Object.assign(chip.style, {
      padding: "4px 8px",
      borderRadius: "6px",
      border: "1px solid rgba(255, 255, 255, 0.14)",
      background: "rgba(255, 255, 255, 0.06)",
      color: "#e2e8f0",
      fontSize: "11.5px",
      fontWeight: "600",
      cursor: "pointer"
    })
    chip.addEventListener("click", onClick)
    return chip
  }

  let settled = false
  const finish = () => {
    if (settled) return
    settled = true
    activeAngleDialogClose = null
    window.removeEventListener("keydown", onKey, true)
    backdrop.remove()
  }
  activeAngleDialogClose = finish

  const submitValue = async (rawStr: string) => {
    const trimmed = rawStr.trim()
    if (!trimmed) {
      finish()
      return
    }

    const isRelative = trimmed.startsWith("+") || trimmed.startsWith("-")
    const num = Number(trimmed)
    if (!Number.isFinite(num)) {
      showToast("❗ 올바른 각도 숫자를 입력해주세요.")
      input.focus()
      input.select()
      return
    }

    try {
      await applyAngleUpdates(
        targets.map((t) => ({
          id: t.id,
          _type: t._type,
          nextAngle: isRelative ? t.angle + num : num
        }))
      )
      if (isSingle) {
        const finalDeg = normalizeAngle(isRelative ? targets[0].angle + num : num)
        showToast(`\u{1F4D0} 각도를 ${finalDeg}°로 설정했습니다.`)
      } else {
        showToast(
          isRelative
            ? `\u{1F4D0} ${targets.length}개 토큰을 ${num > 0 ? `+${num}` : num}° 회전했습니다.`
            : `\u{1F4D0} ${targets.length}개 토큰의 각도를 ${normalizeAngle(num)}°로 설정했습니다.`
        )
      }
      finish()
    } catch (err) {
      console.error("[BattleHelper] 각도 직접 설정 실패:", err)
      showToast("❗ 각도 변경 중 오류가 발생했습니다.")
    }
  }

  for (const preset of [0, 45, 90, 180]) {
    quickRow.appendChild(
      makeQuickChip(`${preset}°`, () => {
        void submitValue(String(preset))
      })
    )
  }
  for (const delta of [-15, 15]) {
    quickRow.appendChild(
      makeQuickChip(delta > 0 ? `+${delta}°` : `${delta}°`, () => {
        void submitValue(delta > 0 ? `+${delta}` : `${delta}`)
      })
    )
  }
  modal.appendChild(quickRow)

  const footer = document.createElement("div")
  Object.assign(footer.style, {
    display: "flex",
    justifyContent: "flex-end",
    gap: "6px",
    marginTop: "4px"
  })

  const makeFooterBtn = (label: string, primary: boolean) => {
    const b = document.createElement("button")
    b.type = "button"
    b.textContent = label
    Object.assign(b.style, {
      padding: "6px 12px",
      borderRadius: "6px",
      fontSize: "12px",
      fontWeight: "600",
      cursor: "pointer",
      border: primary ? "1px solid #2563eb" : "1px solid rgba(255, 255, 255, 0.14)",
      background: primary ? "#2563eb" : "rgba(255, 255, 255, 0.06)",
      color: "#f8fafc"
    })
    return b
  }

  const cancelBtn = makeFooterBtn("취소", false)
  cancelBtn.addEventListener("click", finish)

  const applyBtn = makeFooterBtn("적용", true)
  applyBtn.addEventListener("click", () => {
    void submitValue(input.value)
  })

  footer.append(cancelBtn, applyBtn)
  modal.appendChild(footer)

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.preventDefault()
      ev.stopPropagation()
      finish()
    }
  }
  window.addEventListener("keydown", onKey, true)

  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation()
    if (ev.key === "Enter") {
      ev.preventDefault()
      void submitValue(input.value)
    } else if (ev.key === "Escape") {
      ev.preventDefault()
      finish()
    }
  })

  modal.addEventListener("click", (ev) => ev.stopPropagation())
  backdrop.addEventListener("click", finish)

  backdrop.appendChild(modal)
  document.body.appendChild(backdrop)
  setTimeout(() => {
    input.focus()
    input.select()
  }, 0)
}

function isEditableFocused(target: EventTarget | null): boolean {
  const el = (target as HTMLElement | null) || (document.activeElement as HTMLElement | null)
  if (!el) return false
  const tag = el.tagName?.toLowerCase()
  return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable
}

function onPointerMoveTrackHover(e: PointerEvent) {
  const target = e.target as HTMLElement | null
  const root = getPanelRoot(target)
  lastHoveredTokenId = findItemIdFromDom(target) || (root ? findItemIdFromDom(root) : null)
}

function onRotateKeyDown(e: KeyboardEvent) {
  if (!e.isTrusted) return
  if (isEditableFocused(e.target)) return
  if (document.getElementById(DIALOG_BACKDROP_ID)) return
  if (document.querySelector(".MuiDialog-root, .MuiModal-root")) return

  // 1. Alt + R -> 각도 직접 입력 다이얼로그
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyR") {
    e.preventDefault()
    e.stopImmediatePropagation()
    e.stopPropagation()
    openAngleDialog()
    return
  }

  // 2. R / Shift + R -> 현재 선택된 회전 단위로 회전
  if (!e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyR") {
    const { targets, lockedCount } = resolveRotatableTargets(true)
    if (targets.length === 0 && lockedCount === 0) return

    // 바닐라 45° + 단일 호버(미선택)인 경우는 코코포리아 기본 처리와 동일하게 직접 또는 위임
    const hasBulkSelection = document.querySelectorAll('[data-bulk-selected="true"]').length > 0
    if (currentStepDeg !== DEFAULT_ROTATE_STEP || hasBulkSelection || targets.length > 0) {
      e.preventDefault()
      e.stopImmediatePropagation()
      e.stopPropagation()
      const delta = e.shiftKey ? -currentStepDeg : currentStepDeg
      void rotateByDelta(delta)
    }
  }
}

export function initTokenRotate() {
  let positionRaf: number | null = null
  const schedulePositionSync = () => {
    if (positionRaf !== null) return
    positionRaf = requestAnimationFrame(() => {
      positionRaf = null
      syncRotateButtonPosition()
    })
  }

  if (typeof ResizeObserver !== "undefined") {
    anchorResizeObserver = new ResizeObserver(() => {
      schedulePositionSync()
    })
  }

  syncRotateButtonPosition()

  const domObserver = new MutationObserver(() => {
    schedulePositionSync()
  })
  domObserver.observe(document.body, { childList: true, subtree: true })

  window.addEventListener("resize", schedulePositionSync, { passive: true })
  document.addEventListener("transitionend", schedulePositionSync, { passive: true, capture: true })
  document.addEventListener("pointermove", onPointerMoveTrackHover, { passive: true, capture: true })
  window.addEventListener("keydown", onRotateKeyDown, true)

  // 다이얼 스냅백 등 외부 각도 변경 시 pendingAngleCache를 즉시 동기화/초기화
  window.addEventListener("mbh:dial-snapped-back", (ev: Event) => {
    const tid = (ev as CustomEvent<{ id?: string }>).detail?.id
    if (tid) pendingAngleCache.delete(tid)
  })

  const attachReduxAngleSync = () => {
    const store = window.__MY_REDUX
    if (!store?.subscribe) {
      setTimeout(attachReduxAngleSync, 200)
      return
    }
    store.subscribe(() => {
      if (pendingAngleCache.size === 0) return
      const now = Date.now()
      for (const [tid, cached] of Array.from(pendingAngleCache.entries())) {
        if (now >= cached.expiresAt) {
          pendingAngleCache.delete(tid)
          continue
        }
        const raw = tokens.getById(tid)
        if (!raw) {
          pendingAngleCache.delete(tid)
          continue
        }
        const reduxAngle =
          typeof raw.angle === "number" && Number.isFinite(raw.angle)
            ? normalizeAngle(raw.angle)
            : 0
        if (Math.abs(reduxAngle - cached.angle) < 0.01) {
          cached.sawInRedux = true
        } else if (cached.sawInRedux) {
          pendingAngleCache.delete(tid)
        }
      }
    })
  }
  attachReduxAngleSync()
}

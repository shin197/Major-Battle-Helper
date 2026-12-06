import { getPanelRoot } from "~utils/elements"
import { findItemIdFromDom } from "~utils/main/token"

const DRAG_THRESHOLD_PX = 3
const SETTLE_WAIT_FOR_QUEUE_MS = 150
const SETTLE_MAX_WAIT_MS = 450

const HIDDEN_ATTR = "data-mbh-co-drag-hidden"
const SELECTED_ATTR = "data-bulk-selected"
const STYLE_ID = "mbh-co-drag-ghost-style"

export interface CoMoveGhostTarget {
  id: string
  z: number
}

export interface CoMoveGhostPlan {
  ghostTargets: CoMoveGhostTarget[]
  leaderLocked: boolean
}

export interface CoMoveGhostControllerDeps {
  getCoMoveGhostPlan: (
    leaderId: string,
    bulkSelectedDomIds: Set<string>
  ) => CoMoveGhostPlan
  resolveTokenIdFromDom: (domId: string) => string | null
  canWriteNow: () => boolean
}

export interface CoMoveGhostController {
  notifyCoMoveQueued: () => void
  notifyCoMoveFlushed: () => void
  reset: () => void
  destroy: () => void
}

interface GhostEntry {
  tokenId: string
  ghostEl: HTMLDivElement
  scale: number
}

type DragPhase = "idle" | "armed" | "dragging" | "settling"

function ensureGlobalGhostStyle() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = `
  [${HIDDEN_ATTR}="true"] {
    opacity: 0 !important;
    visibility: hidden !important;
    pointer-events: none !important;
    transition: none !important;
  }
  [${HIDDEN_ATTR}="true"] * {
    visibility: hidden !important;
    pointer-events: none !important;
  }
  .mbh-co-drag-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 2147483646;
    overflow: hidden;
  }
  .mbh-co-drag-ghost {
    position: fixed;
    pointer-events: none;
    will-change: transform;
    transform-origin: center center;
    opacity: 0.88;
    filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.28));
  }
  .mbh-co-drag-ghost * {
    transition: none !important;
    animation: none !important;
    pointer-events: none !important;
  }
  .mbh-co-drag-ghost__img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    user-select: none;
    pointer-events: none;
    display: block;
  }
  .mbh-co-drag-ghost__fallback {
    width: 100%;
    height: 100%;
    border-radius: 6px;
    border: 1px dashed rgba(255, 255, 255, 0.6);
    background: rgba(56, 189, 248, 0.14);
    box-sizing: border-box;
  }
`
  document.head.appendChild(style)
}

function isPanelLocked(panel: HTMLElement): boolean {
  return (
    panel.getAttribute("aria-disabled") === "true" ||
    !!panel.querySelector('[aria-disabled="true"]')
  )
}

function isEventInsideInteractiveUi(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true
  if (document.getElementById("mb-struct-picker-banner")) return true
  return !!target.closest(
    ".MuiDialog-root, .MuiPopover-root, .MuiMenu-root, .MuiDrawer-root, " +
      "#mb-struct-root, #mb-struct-overlay, #mb-struct-picker-banner, #mbh-major-hud-root, " +
      "input, textarea, select, button, a"
  )
}

function resolveBoardScale(panel: HTMLElement): number {
  const zoomEl = panel.closest<HTMLElement>('div[style*="scale"]')
  if (!zoomEl) return 1
  const match = zoomEl.style.transform.match(/scale\(\s*([0-9.]+)\s*\)/)
  if (match) {
    const parsed = parseFloat(match[1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  try {
    const m = new DOMMatrix(window.getComputedStyle(zoomEl).transform)
    const s = Math.hypot(m.a, m.b)
    if (Number.isFinite(s) && s > 0) return s
  } catch {
    // ignore invalid transform
  }
  return 1
}

function extractLinearTransform(cs: CSSStyleDeclaration): string {
  if (!cs.transform || cs.transform === "none") return "none"
  try {
    const m = new DOMMatrix(cs.transform)
    if (
      Math.abs(m.a - 1) > 1e-4 ||
      Math.abs(m.b) > 1e-4 ||
      Math.abs(m.c) > 1e-4 ||
      Math.abs(m.d - 1) > 1e-4
    ) {
      return `matrix(${m.a}, ${m.b}, ${m.c}, ${m.d}, 0, 0)`
    }
  } catch {
    // ignore parse failure
  }
  return "none"
}

function sanitizeClonedPanel(clone: HTMLElement) {
  const stripAttrs = (el: Element) => {
    el.removeAttribute("aria-roledescription")
    el.removeAttribute("id")
    el.removeAttribute(SELECTED_ATTR)
    el.removeAttribute(HIDDEN_ATTR)
  }
  stripAttrs(clone)
  clone
    .querySelectorAll(
      `[aria-roledescription], [id], [${SELECTED_ATTR}], [${HIDDEN_ATTR}]`
    )
    .forEach(stripAttrs)

  clone.querySelectorAll("img").forEach((img) => {
    img.draggable = false
  })
}

function syncClonedCanvases(source: HTMLElement, clone: HTMLElement) {
  const srcCanvases = source.querySelectorAll("canvas")
  if (srcCanvases.length === 0) return
  const dstCanvases = clone.querySelectorAll("canvas")
  srcCanvases.forEach((src, i) => {
    const dst = dstCanvases[i]
    if (!dst) return
    try {
      dst.width = src.width
      dst.height = src.height
      const ctx = dst.getContext("2d")
      ctx?.drawImage(src, 0, 0)
    } catch {
      // ignore tainted canvas
    }
  })
}

function createGhostFromPanel(
  tokenId: string,
  panel: HTMLElement
): GhostEntry | null {
  const r = panel.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return null

  const ghost = document.createElement("div")
  ghost.className = "mbh-co-drag-ghost"

  const ow = panel.offsetWidth
  const oh = panel.offsetHeight
  const boardScale = resolveBoardScale(panel)

  if (ow > 0 && oh > 0) {
    const cs = window.getComputedStyle(panel)
    const linearTransform = extractLinearTransform(cs)
    const clone = panel.cloneNode(true) as HTMLElement
    sanitizeClonedPanel(clone)
    syncClonedCanvases(panel, clone)

    clone.style.position = "relative"
    clone.style.left = "0px"
    clone.style.top = "0px"
    clone.style.right = "auto"
    clone.style.bottom = "auto"
    clone.style.margin = "0px"
    clone.style.width = `${ow}px`
    clone.style.height = `${oh}px`
    clone.style.transform = linearTransform
    clone.style.transformOrigin = "center center"
    clone.style.pointerEvents = "none"
    clone.style.outline = "none"
    clone.style.transition = "none"
    clone.style.animation = "none"

    const baseLeft = r.left + r.width / 2 - ow / 2
    const baseTop = r.top + r.height / 2 - oh / 2
    ghost.style.left = `${baseLeft}px`
    ghost.style.top = `${baseTop}px`
    ghost.style.width = `${ow}px`
    ghost.style.height = `${oh}px`
    ghost.style.transform = `translate3d(0px, 0px, 0) scale(${boardScale})`
    ghost.appendChild(clone)
    return { tokenId, ghostEl: ghost, scale: boardScale }
  }

  // Fallback: unscaled bounding box + first image or dashed box
  ghost.style.left = `${r.left}px`
  ghost.style.top = `${r.top}px`
  ghost.style.width = `${r.width}px`
  ghost.style.height = `${r.height}px`
  ghost.style.transform = "translate3d(0px, 0px, 0)"

  const imgEl = panel.querySelector<HTMLImageElement>("img[src]")
  if (imgEl && (imgEl.currentSrc || imgEl.src)) {
    const img = document.createElement("img")
    img.className = "mbh-co-drag-ghost__img"
    img.src = imgEl.currentSrc || imgEl.src
    img.alt = ""
    img.draggable = false
    ghost.appendChild(img)
  } else {
    const fb = document.createElement("div")
    fb.className = "mbh-co-drag-ghost__fallback"
    ghost.appendChild(fb)
  }

  return { tokenId, ghostEl: ghost, scale: 1 }
}

export function createCoMoveDragGhostController(
  deps: CoMoveGhostControllerDeps
): CoMoveGhostController {
  ensureGlobalGhostStyle()

  let phase: DragPhase = "idle"
  let armedLeaderId: string | null = null
  let armedPointerId: number | null = null
  let startX = 0
  let startY = 0
  let lastDx = 0
  let lastDy = 0
  let isSpaceDown = false
  let sawMoveQueuedDuringOrAfterDrag = false

  let dragLayer: HTMLDivElement | null = null
  let ghostEntries: GhostEntry[] = []
  const hiddenPanels = new Set<HTMLElement>()
  let settleWaitTimer: ReturnType<typeof setTimeout> | null = null
  let settleMaxTimer: ReturnType<typeof setTimeout> | null = null
  let settleRafId: number | null = null

  const clearSettleTimers = () => {
    if (settleWaitTimer) {
      clearTimeout(settleWaitTimer)
      settleWaitTimer = null
    }
    if (settleMaxTimer) {
      clearTimeout(settleMaxTimer)
      settleMaxTimer = null
    }
    if (settleRafId !== null) {
      cancelAnimationFrame(settleRafId)
      settleRafId = null
    }
  }

  const cleanupVisuals = () => {
    clearSettleTimers()
    for (const entry of ghostEntries) {
      entry.ghostEl.remove()
    }
    ghostEntries = []
    if (dragLayer) {
      dragLayer.remove()
      dragLayer = null
    }
    for (const panel of hiddenPanels) {
      panel.removeAttribute(HIDDEN_ATTR)
    }
    hiddenPanels.clear()
    document.querySelectorAll(`[${HIDDEN_ATTR}="true"]`).forEach((el) => {
      el.removeAttribute(HIDDEN_ATTR)
    })
  }

  const resetAll = () => {
    cleanupVisuals()
    phase = "idle"
    armedLeaderId = null
    armedPointerId = null
    startX = 0
    startY = 0
    lastDx = 0
    lastDy = 0
    sawMoveQueuedDuringOrAfterDrag = false
  }

  const collectBulkSelectedDomIds = (): Set<string> => {
    const ids = new Set<string>()
    const selectedEls = document.querySelectorAll<HTMLElement>(
      `[aria-roledescription="draggable"][${SELECTED_ATTR}="true"]`
    )
    selectedEls.forEach((el) => {
      if (isPanelLocked(el)) return
      const domId = findItemIdFromDom(el)
      if (!domId) return
      const resolved = deps.resolveTokenIdFromDom(domId)
      if (resolved) ids.add(resolved)
    })
    return ids
  }

  const buildDomPanelMap = (): Map<string, HTMLElement> => {
    const map = new Map<string, HTMLElement>()
    const panels = document.querySelectorAll<HTMLElement>(
      '[aria-roledescription="draggable"]'
    )
    panels.forEach((panel) => {
      const domId = findItemIdFromDom(panel)
      if (!domId) return
      const resolved = deps.resolveTokenIdFromDom(domId)
      if (resolved && !map.has(resolved)) {
        map.set(resolved, panel)
      }
    })
    return map
  }

  const updateGhostTransforms = (dx: number, dy: number) => {
    for (const entry of ghostEntries) {
      entry.ghostEl.style.transform =
        entry.scale === 1
          ? `translate3d(${dx}px, ${dy}px, 0)`
          : `translate3d(${dx}px, ${dy}px, 0) scale(${entry.scale})`
    }
  }

  const activateDragging = (dx: number, dy: number) => {
    if (!armedLeaderId) {
      resetAll()
      return
    }
    const plan = deps.getCoMoveGhostPlan(
      armedLeaderId,
      collectBulkSelectedDomIds()
    )
    if (plan.leaderLocked || plan.ghostTargets.length === 0) {
      resetAll()
      return
    }

    const panelMap = buildDomPanelMap()
    const layer = document.createElement("div")
    layer.className = "mbh-co-drag-layer"

    const created: GhostEntry[] = []
    const toHide: HTMLElement[] = []

    for (const target of plan.ghostTargets) {
      const panel = panelMap.get(target.id)
      if (!panel) continue
      const entry = createGhostFromPanel(target.id, panel)
      if (!entry) continue
      created.push(entry)
      toHide.push(panel)
      layer.appendChild(entry.ghostEl)
    }

    if (created.length === 0) {
      resetAll()
      return
    }

    dragLayer = layer
    document.body.appendChild(layer)
    ghostEntries = created
    for (const panel of toHide) {
      panel.setAttribute(HIDDEN_ATTR, "true")
      hiddenPanels.add(panel)
    }

    phase = "dragging"
    lastDx = dx
    lastDy = dy
    sawMoveQueuedDuringOrAfterDrag = false
    updateGhostTransforms(dx, dy)
  }

  const beginSettling = () => {
    if (phase !== "dragging") {
      resetAll()
      return
    }
    const movedEnough =
      Math.abs(lastDx) >= DRAG_THRESHOLD_PX ||
      Math.abs(lastDy) >= DRAG_THRESHOLD_PX
    if (!movedEnough || !deps.canWriteNow()) {
      resetAll()
      return
    }

    phase = "settling"
    clearSettleTimers()

    settleMaxTimer = setTimeout(() => {
      if (phase === "settling") resetAll()
    }, SETTLE_MAX_WAIT_MS)

    if (!sawMoveQueuedDuringOrAfterDrag) {
      settleWaitTimer = setTimeout(() => {
        if (phase === "settling" && !sawMoveQueuedDuringOrAfterDrag) {
          resetAll()
        }
      }, SETTLE_WAIT_FOR_QUEUE_MS)
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isTrusted) return
    if (e.button !== 0) return
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (isSpaceDown) return
    if (isEventInsideInteractiveUi(e.target)) return

    if (phase !== "idle") {
      resetAll()
    }

    const root = getPanelRoot(e.target)
    if (!root || isPanelLocked(root)) return

    const rawId =
      findItemIdFromDom(e.target as HTMLElement) || findItemIdFromDom(root)
    if (!rawId) return

    const leaderId = deps.resolveTokenIdFromDom(rawId)
    if (!leaderId) return

    const plan = deps.getCoMoveGhostPlan(leaderId, collectBulkSelectedDomIds())
    if (plan.leaderLocked || plan.ghostTargets.length === 0) return

    phase = "armed"
    armedLeaderId = leaderId
    armedPointerId = e.pointerId
    startX = e.clientX
    startY = e.clientY
    lastDx = 0
    lastDy = 0
  }

  const onPointerMove = (e: PointerEvent) => {
    if (!e.isTrusted) return
    if (phase !== "armed" && phase !== "dragging") return
    if (armedPointerId !== null && e.pointerId !== armedPointerId) return

    const dx = e.clientX - startX
    const dy = e.clientY - startY

    if (phase === "armed") {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
      if ((e.buttons & 1) === 0) {
        resetAll()
        return
      }
      activateDragging(dx, dy)
      return
    }

    if ((e.buttons & 1) === 0) {
      beginSettling()
      return
    }

    lastDx = dx
    lastDy = dy
    updateGhostTransforms(dx, dy)
  }

  const onPointerUp = (e: PointerEvent) => {
    if (!e.isTrusted) return
    if (armedPointerId !== null && e.pointerId !== armedPointerId) return
    if (phase === "armed") {
      resetAll()
      return
    }
    if (phase === "dragging" && e.button === 0) {
      beginSettling()
    }
  }

  const onPointerCancel = () => {
    if (phase !== "idle") resetAll()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code === "Space") {
      const active = document.activeElement as HTMLElement | null
      const tag = active?.tagName?.toLowerCase()
      if (tag !== "input" && tag !== "textarea" && !active?.isContentEditable) {
        isSpaceDown = true
      }
    }
    if (e.key === "Escape" && phase !== "idle") {
      resetAll()
    }
  }

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code === "Space") {
      isSpaceDown = false
    }
  }

  const onWindowBlur = () => {
    isSpaceDown = false
    if (phase !== "idle") resetAll()
  }

  window.addEventListener("pointerdown", onPointerDown, true)
  window.addEventListener("pointermove", onPointerMove, true)
  window.addEventListener("pointerup", onPointerUp, true)
  window.addEventListener("pointercancel", onPointerCancel, true)
  window.addEventListener("keydown", onKeyDown, true)
  window.addEventListener("keyup", onKeyUp, true)
  window.addEventListener("blur", onWindowBlur)

  return {
    notifyCoMoveQueued: () => {
      if (phase === "dragging" || phase === "settling") {
        sawMoveQueuedDuringOrAfterDrag = true
        if (settleWaitTimer) {
          clearTimeout(settleWaitTimer)
          settleWaitTimer = null
        }
      }
    },
    notifyCoMoveFlushed: () => {
      if (phase !== "settling") return
      if (settleRafId !== null) cancelAnimationFrame(settleRafId)
      settleRafId = requestAnimationFrame(() => {
        settleRafId = requestAnimationFrame(() => {
          settleRafId = null
          if (phase === "settling") resetAll()
        })
      })
    },
    reset: resetAll,
    destroy: () => {
      resetAll()
      window.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("pointermove", onPointerMove, true)
      window.removeEventListener("pointerup", onPointerUp, true)
      window.removeEventListener("pointercancel", onPointerCancel, true)
      window.removeEventListener("keydown", onKeyDown, true)
      window.removeEventListener("keyup", onKeyUp, true)
      window.removeEventListener("blur", onWindowBlur)
    }
  }
}

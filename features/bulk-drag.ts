import { getPanelRoot, getPanels } from "~utils/elements"
import { showToast } from "~utils/isolated/toast"

import { ccf } from "../core/isolated/ccfolia-api"
import { findItemIdFromDom } from "../utils/main/token"
import { sleep } from "../utils/utils"

const DRAG_THRESHOLD = 2
const GRID_SIZE = 24

const SELECTED_ATTR = "data-bulk-selected"
const DRAGGING_ATTR = "data-bulk-dragging"
const STYLE_ID = "plasmo-bulk-select-drag-style-v33"

/** =========================
 * 강력한 ID 교차 검증 유틸
 * ========================= */
const fetchTokenData = async (domId: string) => {
  const allTokens = await ccf.tokens.getAll()
  return allTokens.find((t: any) => {
    const tid = t.id || t._id
    if (!tid) return false
    return domId.includes(tid) || tid.includes(domId)
  })
}

/** =========================
 * DOM 유틸 (roledescription 기반)
 * ========================= */
type SelectMode = "replace" | "add" | "subtract"

const selectPanel = (p: HTMLElement) => {
  selected.add(p)
  p.setAttribute(SELECTED_ATTR, "true")
}

const deselectPanel = (p: HTMLElement) => {
  selected.delete(p)
  p.setAttribute(SELECTED_ATTR, "false")
}

const isEventInsideSelectionArea = (e: Event): boolean => {
  if (!(e.target instanceof Element)) return false
  if (document.getElementById("mb-struct-picker-banner")) return false
  const isUI = e.target.closest(
    ".MuiDialog-root, .MuiPopover-root, .MuiMenu-root, .MuiDrawer-root, .MuiAppBar-root, header, #mb-struct-root, #mb-struct-overlay, #mb-struct-picker-banner, #mb-struct-header-btn, #mbh-screen-label-dialog-backdrop, #mbh-rotate-step-btn, #mbh-rotate-step-menu, #mbh-angle-dialog-backdrop, input, textarea, button"
  )
  if (isUI) return false
  return true
}

const addGlobalStyle = () => {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = `
  [${SELECTED_ATTR}="true"]{ outline:2px dashed #4da3ff !important; outline-offset:2px; }
  .bulk-select-rect{ position:fixed; pointer-events:none; border:1px dashed #4da3ff; background:rgba(77,163,255,.12); z-index:2147483647; }
  .bulk-drag-layer{ position:fixed; inset:0; pointer-events:none; z-index:2147483647; }
  .bulk-select-rect.mod-subtract{ border-color:#ef4444; background:rgba(239,68,68,.12); }
  .bulk-drag-ghost{
    position: fixed; pointer-events:none; will-change: transform;
    box-shadow: 0 6px 16px rgba(0,0,0,0.18); border-radius: 6px; overflow: hidden;
  }
  .bulk-drag-ghost__img, .bulk-drag-ghost__bg {
    position:absolute; left:0; top:0; width:100%; height:100%;
    object-fit: cover; user-select:none; pointer-events:none; transform: translateZ(0);
  }
  .bulk-drag-ghost.is-fallback{
    border:1px dashed rgba(0,0,0,0.35); background: rgba(0,0,0,0.06); box-shadow: 0 4px 12px rgba(0,0,0,0.15);
  }
  [${SELECTED_ATTR}="true"][aria-disabled="true"],
  [${SELECTED_ATTR}="true"]:has([aria-disabled="true"]) { outline: 2px dashed #ff6a6a !important; outline-offset: 2px; }
  /* 코코포리아 네이티브 선택 아웃라인(.movable img) 색상 오버라이드 (제거 시 outline: none !important;) */
  #root .movable img { outline: none !important; }
`
  document.head.appendChild(style)
}

const intersects = (a: DOMRect, b: DOMRect) =>
  !(
    a.right < b.left ||
    a.left > b.right ||
    a.bottom < b.top ||
    a.top > b.bottom
  )

/** =========================
 * 선택(휠 드래그 / 클릭) 상태
 * ========================= */
let selecting = false
let rectSelectPending = false
let rectSelectMoved = false
let rectPendingRoot: HTMLElement | null = null
let rectPointerId: number | null = null
let selectStart = { x: 0, y: 0 }
let selectRectEl: HTMLDivElement | null = null
let selectMode: SelectMode = "replace"
const selected = new Set<HTMLElement>()

let leftClickPending = false
let leftClickMoved = false
let leftClickRoot: HTMLElement | null = null
let leftClickWasAlreadySelected = false
let leftPointerId: number | null = null
let isSpaceDown = false

let blockingCtrlDrag = false
let blockingCtrlTokenDragPending = false
let ctrlPointerId: number | null = null
let ctrlStart = { x: 0, y: 0 }

const pruneDisconnectedSelected = () => {
  for (const el of Array.from(selected)) {
    if (!el.isConnected) selected.delete(el)
  }
}

const matchesTargetId = (domId: string, targetIds: Set<string>): boolean => {
  if (targetIds.has(domId)) return true
  for (const tid of targetIds) {
    if (domId.includes(tid) || tid.includes(domId)) return true
  }
  return false
}

const applyExternalSelection = (objects: Array<{ selectType?: string; id?: string }>) => {
  pruneDisconnectedSelected()
  const targetIds = new Set(
    (Array.isArray(objects) ? objects : [])
      .map((o) => (typeof o?.id === "string" ? o.id : ""))
      .filter(Boolean)
  )

  for (const el of Array.from(selected)) {
    const domId = findItemIdFromDom(el)
    if (!domId || !matchesTargetId(domId, targetIds)) {
      deselectPanel(el)
    }
  }

  if (targetIds.size === 0) return

  for (const panel of getPanels()) {
    const domId = findItemIdFromDom(panel)
    if (!domId) continue
    if (matchesTargetId(domId, targetIds) && !selected.has(panel)) {
      selectPanel(panel)
    }
  }
}

const ensureSelectRect = () => {
  if (!selectRectEl) {
    selectRectEl = document.createElement("div")
    selectRectEl.className = "bulk-select-rect"
    document.body.appendChild(selectRectEl)
  }
  return selectRectEl
}
const showSelectRect = (x: number, y: number, w: number, h: number) => {
  const el = ensureSelectRect()
  el.style.display = "block"
  el.style.left = `${x}px`
  el.style.top = `${y}px`
  el.style.width = `${w}px`
  el.style.height = `${h}px`
}
const hideSelectRect = () => {
  if (selectRectEl) selectRectEl.style.display = "none"
}

let lockedTokensExcluded = false

const syncReduxSelection = async (excludeLocked = false) => {
  try {
    const objects: Array<{ selectType: string; id: string }> = []
    lockedTokensExcluded = excludeLocked

    if (selected.size > 0) {
      const allTokens = await ccf.tokens.getAll()
      for (const el of selected) {
        if (excludeLocked && isPanelLocked(el)) continue
        const domId = findItemIdFromDom(el)
        if (!domId) continue
        const tokenData = allTokens.find((t: any) => {
          const tid = t.id || t._id
          if (!tid) return false
          return domId.includes(tid) || tid.includes(domId)
        })
        if (tokenData) {
          const selectType = tokenData._type === "roomItem" ? "item" :
            tokenData._type === "roomCharacter" ? "character" :
              tokenData._type === "roomMarker" ? "marker" :
                tokenData._type === "roomDeck" ? "deck" :
                  tokenData._type === "roomDice" ? "diceItem" : ""
          if (selectType) {
            objects.push({ selectType, id: tokenData.id || tokenData._id })
          }
        }
      }
    }

    await ccf.setSelectedObjects(objects, true)
  } catch (err) {
    console.warn("[BattleHelper] Redux 선택 동기화 실패:", err)
  }
}

const updateSelectionByRect = (rect: DOMRect, mode: SelectMode = "replace") => {
  getPanels().forEach((p) => {
    const hit = intersects(rect, p.getBoundingClientRect())

    if (mode === "replace") {
      if (hit) {
        if (!selected.has(p)) selectPanel(p)
      } else {
        if (selected.has(p)) deselectPanel(p)
      }
    } else if (mode === "add") {
      if (hit && !selected.has(p)) selectPanel(p)
    } else {
      if (hit && selected.has(p)) deselectPanel(p)
    }
  })
}

const clearSelection = (sync = true) => {
  selected.forEach((el) => {
    el.setAttribute(SELECTED_ATTR, "false")
  })
  selected.clear()
  if (sync) void syncReduxSelection()
}

const startRectSelection = (
  e: MouseEvent | PointerEvent,
  mode: SelectMode = "replace"
) => {
  selecting = true
  selectMode = mode
  selectStart = { x: e.clientX, y: e.clientY }
  const el = ensureSelectRect()
  el.classList.toggle("mod-add", mode === "add")
  el.classList.toggle("mod-subtract", mode === "subtract")
  showSelectRect(selectStart.x, selectStart.y, 0, 0)
}

const updateRectSelection = (e: MouseEvent | PointerEvent) => {
  const left = Math.min(selectStart.x, e.clientX)
  const top = Math.min(selectStart.y, e.clientY)
  const width = Math.abs(selectStart.x - e.clientX)
  const height = Math.abs(selectStart.y - e.clientY)
  showSelectRect(left, top, width, height)
  updateSelectionByRect(new DOMRect(left, top, width, height), selectMode)
}

const endRectSelection = () => {
  selecting = false
  hideSelectRect()
  selectMode = "replace"
  void syncReduxSelection()
}

/** =========================
 * 그룹 드래그 (Batch API 방식)
 * ========================= */
let groupDragging = false
let dragLeader: HTMLElement | null = null
let dragStart = { x: 0, y: 0 }
let dragLayer: HTMLDivElement | null = null
const followerGhosts = new Map<HTMLElement, HTMLDivElement>()

let leaderStartDataPromise: Promise<any> | null = null
let currentLeaderId: string | null = null
let activeFollowerIds: string[] = []

let suppressNextClick = false

const ensureDragLayer = () => {
  if (!dragLayer) {
    dragLayer = document.createElement("div")
    dragLayer.className = "bulk-drag-layer"
    document.body.appendChild(dragLayer)
  }
  return dragLayer
}

const findPreviewSource = (
  panel: HTMLElement
): { type: "img"; src: string } | null => {
  const imgs = Array.from(
    panel.querySelectorAll("img[src]")
  ) as HTMLImageElement[]
  if (imgs.length)
    return { type: "img", src: imgs[0].currentSrc || imgs[0].src }
  return null
}

const createGhost = (panel: HTMLElement) => {
  const r = panel.getBoundingClientRect()
  const ghost = document.createElement("div")
  ghost.className = "bulk-drag-ghost"
  ghost.style.left = `${r.left}px`
  ghost.style.top = `${r.top}px`
  ghost.style.width = `${r.width}px`
  ghost.style.height = `${r.height}px`

  const preview = findPreviewSource(panel)
  if (preview) {
    const img = document.createElement("img")
    img.className = "bulk-drag-ghost__img"
    img.src = preview.src
    ghost.appendChild(img)
  } else {
    ghost.classList.add("is-fallback")
  }

  ensureDragLayer().appendChild(ghost)
  return ghost
}

const createFollowerGhosts = () => {
  followerGhosts.clear()
  getFollowers().forEach((f) => followerGhosts.set(f, createGhost(f)))
}

const clearGhosts = () => {
  followerGhosts.forEach((g) => g.remove())
  followerGhosts.clear()
  if (dragLayer) {
    dragLayer.remove()
    dragLayer = null
  }
}

const updateGhostPositions = (dx: number, dy: number) => {
  followerGhosts.forEach((ghost) => {
    ghost.style.transform = `translate(${dx}px, ${dy}px)`
  })
}

function isPanelLocked(panel: HTMLElement): boolean {
  return (
    panel.getAttribute("aria-disabled") === "true" ||
    !!panel.querySelector('[aria-disabled="true"]')
  )
}

const getFollowers = () => {
  if (!dragLeader) return []
  return Array.from(selected).filter(
    (p) => p !== dragLeader && !isPanelLocked(p)
  )
}

const beginGroupDrag = (
  leader: HTMLElement,
  leaderId: string,
  startX: number,
  startY: number
) => {
  if (!selected.has(leader) || selected.size <= 1) return
  if (isPanelLocked(leader)) return
  if (groupDragging) return

  console.log(`[API Drag] 🚀 그룹 드래그 시작! 리더 DOM ID: ${leaderId}`)

  groupDragging = true
  dragLeader = leader
  dragStart = { x: startX, y: startY }
  currentLeaderId = leaderId

  // activeFollowerIds = getFollowers()
  //   .map((f) => findItemIdFromDom(f))
  //   .filter(Boolean) as string[]

  // createFollowerGhosts()
  // document.body.setAttribute(DRAGGING_ATTR, "true")

  leaderStartDataPromise = fetchTokenData(leaderId)
}

const moveGroupDrag = (x: number, y: number) => {
  updateGhostPositions(x - dragStart.x, y - dragStart.y)
}

const finishGroupDrag = async () => {
  // console.log("[API Drag] 🛑 마우스 뗌 감지, API 처리 시작")
  groupDragging = false
  clearGhosts()
  document.body.removeAttribute(DRAGGING_ATTR)

  if (!currentLeaderId || !leaderStartDataPromise) {
    // console.warn("[API Drag] 리더 정보가 누락되어 중단합니다.")
    return
  }

  try {
    // const leaderStartData = await leaderStartDataPromise
    // if (!leaderStartData) {
    //   console.warn(
    //     `[API Drag] 리더(${currentLeaderId})의 초기 데이터를 가져오지 못했습니다.`
    //   )
    //   return
    // }

    // let leaderEndData = await fetchTokenData(currentLeaderId)
    // let dx = (leaderEndData?.x || 0) - leaderStartData.x
    // let dy = (leaderEndData?.y || 0) - leaderStartData.y

    // let attempts = 0
    // while (dx === 0 && dy === 0 && attempts < 20) {
    //   await sleep(50)
    //   leaderEndData = await fetchTokenData(currentLeaderId)
    //   if (!leaderEndData) break
    //   dx = leaderEndData.x - leaderStartData.x
    //   dy = leaderEndData.y - leaderStartData.y
    //   attempts++
    // }

    // if (dx === 0 && dy === 0) {
    //   console.log("[API Drag] 토큰이 이동하지 않아 단체 이동을 취소합니다.")
    //   return
    // }

    // const isPixelUnit = (type: string) => type === "roomCharacter"
    // const leaderType = leaderStartData._type

    // let pixelDx = 0,
    //   pixelDy = 0
    // if (isPixelUnit(leaderType)) {
    //   pixelDx = dx
    //   pixelDy = dy
    // } else {
    //   pixelDx = dx * GRID_SIZE
    //   pixelDy = dy * GRID_SIZE
    // }

    // console.log(
    //   `[API Drag] 📍 리더 실제 이동량 - Grid 변위: ${dx},${dy} / Pixel 변위: ${pixelDx},${pixelDy}`
    // )

    // const bulkUpdates: Array<{
    //   id: string
    //   _type: string
    //   data: Record<string, any>
    // }> = []

    // for (const fid of activeFollowerIds) {
    //   const fData = await fetchTokenData(fid)
    //   if (!fData) continue

    //   const fType = fData._type
    //   let applyDx = pixelDx
    //   let applyDy = pixelDy

    //   if (!isPixelUnit(fType)) {
    //     applyDx = Math.round(pixelDx / GRID_SIZE)
    //     applyDy = Math.round(pixelDy / GRID_SIZE)
    //   }

    //   const targetId = fData.id || fData._id
    //   bulkUpdates.push({
    //     id: targetId,
    //     _type: fType,
    //     data: { x: fData.x + applyDx, y: fData.y + applyDy }
    //   })
    // }

    // [주석 처리] Redux 동기화(Strategy 1)로 인해 코코포리아 내부 로직이 이미 토큰들을 옮기게 되므로,
    // 커스텀 API를 통한 추가 이동 로직을 주석 처리하여 2배로 이동하는 부작용을 방지합니다.
    /*
    if (bulkUpdates.length > 0) {
      await ccf.tokens.patchBulk(bulkUpdates)
      console.log(
        `[API Drag] ✅ ${bulkUpdates.length}개 토큰 단체 이동(Batch) 완료!`
      )
    }
    */
  } catch (error) {
    console.error("[API Drag] 단체 드래그 API 적용 중 오류:", error)
  } finally {
    dragLeader = null
    currentLeaderId = null
    activeFollowerIds = []
    leaderStartDataPromise = null
  }
}

/** =========================
 * 핸들러
 * ========================= */
const resetPointerStates = () => {
  rectSelectPending = false
  rectSelectMoved = false
  rectPendingRoot = null
  rectPointerId = null
  selecting = false
  hideSelectRect()
  selectMode = "replace"

  leftClickPending = false
  leftClickMoved = false
  leftClickRoot = null
  leftClickWasAlreadySelected = false
  leftPointerId = null

  blockingCtrlDrag = false
  blockingCtrlTokenDragPending = false
  ctrlPointerId = null
}

const onPointerDown = (e: PointerEvent) => {
  if (!e.isTrusted) return

  // ==================================================
  // 1. 휠클릭 (가운데 버튼) 로직: 클릭 선택 & 사각형 드래그 선택
  // ==================================================
  if (e.button === 1) {
    // if (!isEventInsideSelectionArea(e)) return
    e.preventDefault()
    pruneDisconnectedSelected()

    const root = getPanelRoot(e.target)
    const mode: SelectMode = e.shiftKey ? "subtract" : e.ctrlKey ? "add" : "replace"

    rectSelectPending = true
    rectSelectMoved = false
    rectPendingRoot = root
    rectPointerId = e.pointerId
    selectMode = mode
    selectStart = { x: e.clientX, y: e.clientY }
    return
  }

  // ==================================================
  // 2. Ctrl + 좌클릭/드래그 차단 (토큰 위 Ctrl+클릭은 alt-click.ts에 양보, 빈 공간 및 드래그는 원천 차단)
  // ==================================================
  if (e.button === 0 && (e.ctrlKey || e.metaKey) && !e.altKey) {
    if (!isEventInsideSelectionArea(e)) return
    const root = getPanelRoot(e.target)
    ctrlPointerId = e.pointerId
    ctrlStart = { x: e.clientX, y: e.clientY }

    if (!root) {
      blockingCtrlDrag = true
      blockingCtrlTokenDragPending = false
      suppressNextClick = true
      e.preventDefault()
      e.stopImmediatePropagation()
      e.stopPropagation()
    } else {
      blockingCtrlDrag = false
      blockingCtrlTokenDragPending = true
    }
    return
  }

  // ==================================================
  // 3. 일반 좌클릭 로직 (수정키 없음): 단일 선택 / 그룹 드래그 / 빈 공간 해제
  // ==================================================
  if (e.button === 0 && !e.altKey && !e.shiftKey && !e.metaKey && !isSpaceDown) {
    if (!isEventInsideSelectionArea(e)) return
    pruneDisconnectedSelected()

    const root = getPanelRoot(e.target)
    if (root) {
      const wasAlreadySelected = selected.has(root)
      leftClickPending = true
      leftClickMoved = false
      leftClickRoot = root
      leftClickWasAlreadySelected = wasAlreadySelected
      leftPointerId = e.pointerId
      dragStart = { x: e.clientX, y: e.clientY }

      if (wasAlreadySelected && selected.size > 1) {
        // 이미 다중 선택된 그룹의 일원을 잡은 경우 -> 그룹 드래그 준비 (잠긴 토큰 임시 제외)
        void syncReduxSelection(true)

        const leaderId =
          findItemIdFromDom(e.target as HTMLElement) || findItemIdFromDom(root)
        if (leaderId) {
          beginGroupDrag(root, leaderId, e.clientX, e.clientY)
        } else {
          console.warn(
            "[API Drag] ❌ 클릭한 요소에서 ID를 찾지 못했습니다.",
            e.target
          )
        }
      } else {
        // 미선택 토큰이거나 단독 선택 토큰 -> 즉시 이 토큰만 점선 테두리 선택
        if (!wasAlreadySelected) {
          selected.forEach((el) => {
            el.setAttribute(SELECTED_ATTR, "false")
          })
          selected.clear()
          selectPanel(root)
        }
        lockedTokensExcluded = isPanelLocked(root)
      }
    } else if (!selecting) {
      if (selected.size > 0) clearSelection(true)
    }
  }
}

const onPointerMove = (e: PointerEvent) => {
  if (!e.isTrusted) return

  if (
    (blockingCtrlDrag || blockingCtrlTokenDragPending) &&
    (ctrlPointerId === null || e.pointerId === ctrlPointerId)
  ) {
    if (!blockingCtrlDrag) {
      if (Math.hypot(e.clientX - ctrlStart.x, e.clientY - ctrlStart.y) >= DRAG_THRESHOLD) {
        blockingCtrlDrag = true
        blockingCtrlTokenDragPending = false
        suppressNextClick = true
      }
    }
    if (blockingCtrlDrag) {
      e.preventDefault()
      e.stopImmediatePropagation()
      e.stopPropagation()
      return
    }
  }

  if (rectSelectPending && (rectPointerId === null || e.pointerId === rectPointerId)) {
    if (!rectSelectMoved) {
      if (Math.hypot(e.clientX - selectStart.x, e.clientY - selectStart.y) < DRAG_THRESHOLD) {
        return
      }
      rectSelectMoved = true
      startRectSelection({ clientX: selectStart.x, clientY: selectStart.y } as PointerEvent, selectMode)
    }
    updateRectSelection(e)
    return
  }

  if (selecting) {
    updateRectSelection(e)
    return
  }

  if (leftClickPending && (leftPointerId === null || e.pointerId === leftPointerId)) {
    if (!leftClickMoved && Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) >= DRAG_THRESHOLD) {
      leftClickMoved = true
    }
  }

  if (groupDragging) {
    if (
      Math.abs(e.clientX - dragStart.x) < DRAG_THRESHOLD &&
      Math.abs(e.clientY - dragStart.y) < DRAG_THRESHOLD
    )
      return
    moveGroupDrag(e.clientX, e.clientY)
  }
}

const onPointerUp = (e: PointerEvent) => {
  if (!e.isTrusted) return

  if (
    e.button === 0 &&
    (blockingCtrlDrag || blockingCtrlTokenDragPending) &&
    (ctrlPointerId === null || e.pointerId === ctrlPointerId)
  ) {
    const wasBlocked = blockingCtrlDrag
    blockingCtrlDrag = false
    blockingCtrlTokenDragPending = false
    ctrlPointerId = null
    if (wasBlocked) {
      e.preventDefault()
      e.stopImmediatePropagation()
      e.stopPropagation()
      return
    }
  }

  if (e.button === 1 && (rectSelectPending || selecting)) {
    const moved = rectSelectMoved
    const root = rectPendingRoot
    const mode = selectMode

    rectSelectPending = false
    rectSelectMoved = false
    rectPendingRoot = null
    rectPointerId = null

    if (moved) {
      endRectSelection()
    } else {
      selecting = false
      hideSelectRect()
      selectMode = "replace"

      if (root) {
        if (mode === "subtract") {
          if (selected.has(root)) deselectPanel(root)
        } else if (mode === "add") {
          if (selected.has(root)) deselectPanel(root)
          else selectPanel(root)
        } else {
          selected.forEach((el) => {
            if (el !== root) el.setAttribute(SELECTED_ATTR, "false")
          })
          selected.clear()
          selectPanel(root)
        }
        suppressNextClick = true
        void syncReduxSelection()
      } else if (mode === "replace" && selected.size > 0) {
        clearSelection(true)
      }
    }
    return
  }

  if (e.button === 0 && leftClickPending) {
    const moved = leftClickMoved
    const root = leftClickRoot
    const wasAlreadySelected = leftClickWasAlreadySelected

    leftClickPending = false
    leftClickMoved = false
    leftClickRoot = null
    leftClickWasAlreadySelected = false
    leftPointerId = null

    if (!moved && root && wasAlreadySelected && selected.size > 1) {
      // 다중 선택 중 하나를 드래그 없이 단순 좌클릭 -> 해당 토큰만 단독 선택으로 전환
      selected.forEach((el) => {
        if (el !== root) el.setAttribute(SELECTED_ATTR, "false")
      })
      selected.clear()
      selectPanel(root)
      void syncReduxSelection(false)
    } else if (lockedTokensExcluded || root) {
      // 잠긴 토큰 포함 해제 복원 또는 좌클릭/드래그 완료 후 Redux 동기화
      void syncReduxSelection(false)
    }
  } else if (lockedTokensExcluded) {
    // 마우스에서 손을 떼면 잠시 제외했던 잠긴 토큰들을 다시 Redux에 동기화
    void syncReduxSelection(false)
  }

  if (groupDragging && e.button === 0) void finishGroupDrag()
}

const onMouseDown = (e: MouseEvent) => {
  if (!e.isTrusted) return
  if (!isEventInsideSelectionArea(e)) return
  if (e.button === 1) {
    e.preventDefault()
    return
  }
  if (e.button === 0 && (e.ctrlKey || e.metaKey) && !e.altKey) {
    e.preventDefault()
    e.stopImmediatePropagation()
    e.stopPropagation()
  }
}

const onClickCapture = (e: MouseEvent) => {
  if (suppressNextClick) {
    e.preventDefault()
    e.stopImmediatePropagation()
    e.stopPropagation()
    suppressNextClick = false
  }
}

const onKeyDown = (e: KeyboardEvent) => {
  if (!e.isTrusted) return

  if (e.code === "Space") {
    const active = document.activeElement as HTMLElement | null
    const tag = active?.tagName?.toLowerCase()
    if (tag !== "input" && tag !== "textarea" && !active?.isContentEditable) {
      isSpaceDown = true
    }
  }

  // 1. ESC 키: 선택 취소 및 드래그 취소 (기존 로직 유지)
  if (e.key === "Escape") {
    resetPointerStates()
    if (groupDragging) {
      clearGhosts()
      groupDragging = false
      dragLeader = null
    }
    clearSelection(true)
    return
  }

  // 💡 2. Delete 키: 선택된 토큰 다중 삭제
  if (e.key === "Delete") {
    // [중요] 사용자가 텍스트 입력창(채팅창, 캐릭터 시트 등)에 타이핑 중인지 확인
    const activeEl = document.activeElement as HTMLElement
    if (activeEl) {
      const tag = activeEl.tagName.toLowerCase()
      const isInput =
        tag === "input" || tag === "textarea" || activeEl.isContentEditable
      // 타이핑 중이라면 토큰 삭제 로직을 무시하고 브라우저 기본 동작(글자 지우기)을 하도록 둡니다.
      if (isInput) return
    }

    // 선택된 토큰이 없다면 무시
    if (selected.size === 0) return

    // 기본 '뒤로가기' 동작 등 방지
    e.preventDefault()

      // 비동기 삭제 처리 IIFE
      ; (async () => {
        if (selected.size === 0) return

        // 1. 코코포리아 내부 로직(Undo 포함)을 사용하여 삭제 시도
        const nativeDeleteSuccess = await ccf.deleteSelectedObjectsWithUndo()

        if (nativeDeleteSuccess) {
          showToast(`❎ ${selected.size}개 토큰을 삭제했습니다.`)
          clearSelection(true)
          return
        }

        // 2. 만약 내부 로직 호출에 실패했다면 폴백(Fallback)으로 기존 개별 삭제 로직 사용

        const elementsToDelete = Array.from(selected)
        let deletedCount = 0

        for (const el of elementsToDelete) {
          const domId = findItemIdFromDom(el)
          if (!domId) continue

          const tokenData = await fetchTokenData(domId)
          if (!tokenData) continue

          const targetId = domId || tokenData.id
          const targetType = tokenData._type

          try {
            if (targetType === "roomCharacter") continue

            if (targetType === "roomDice") {
              if (ccf.diceTokens && ccf.diceTokens.delete) {
                await ccf.diceTokens.delete(targetId)
                deletedCount++
              }
            } else if (ccf.tokens.delete) {
              await ccf.tokens.delete(targetId)
              deletedCount++
            } else {
              console.warn("[API Drag] ccf.tokens.delete 메서드가 구현되지 않았습니다.")
            }
          } catch (err) {
            console.error(`[API Drag] 토큰(${targetId}) 삭제 실패:`, err)
          }
        }

        if (deletedCount > 0) {
          showToast(`❎ ${deletedCount}개 토큰을 삭제했습니다. (폴백 로직)`)
          clearSelection(true)
        }

      })()
  }

  // 💡 L 키: 다중 위치 고정/해제 토글
  if (e.key === "l" || e.key === "L") {
    const activeEl = document.activeElement as HTMLElement
    if (activeEl) {
      const tag = activeEl.tagName.toLowerCase()
      const isInput = tag === "input" || tag === "textarea" || activeEl.isContentEditable
      if (isInput) return
    }

    if (selected.size === 0) return
    e.preventDefault()

      ; (async () => {
        const tokensToLock = Array.from(selected)
        const validTokensInfo = []

        for (const el of tokensToLock) {
          const domId = findItemIdFromDom(el)
          if (!domId) continue

          const tokenData = await fetchTokenData(domId)
          if (!tokenData) continue

          const targetType = tokenData._type
          if (targetType === "roomItem" || targetType === "roomMarker" || targetType === "roomDeck") {
            validTokensInfo.push({ id: tokenData.id || tokenData._id || domId, _type: targetType, locked: tokenData.locked })
          }
        }

        if (validTokensInfo.length === 0) return

        const isAllLocked = validTokensInfo.every(t => t.locked === true)
        const newState = !isAllLocked
        const labelText = newState ? "위치 고정" : "위치 고정 해제"

        const updates = validTokensInfo.map(obj => ({
          id: obj.id,
          _type: obj._type,
          data: { locked: newState }
        }))

        if (updates.length > 0) {
          await ccf.tokens.patchBulk(updates)
          showToast(`✅ ${updates.length}개의 토큰을 ${labelText}했습니다.`)

          // DOM 테두리 색상 즉각 토글
          tokensToLock.forEach(el => {
            if (newState) el.setAttribute("data-bulk-locked", "")
            else el.removeAttribute("data-bulk-locked")
          })

          // 잠금 설정(true)시 코코포리아가 선택을 해제하는 것을 방지하기 위해 재선택
          if (newState) {
            const objectsToSelect = validTokensInfo.map(obj => {
              const selectType = obj._type === "roomItem" ? "item" :
                obj._type === "roomMarker" ? "marker" :
                  obj._type === "roomDeck" ? "deck" : ""
              return { selectType, id: obj.id }
            }).filter(o => o.selectType)

            if (objectsToSelect.length > 0) {
              setTimeout(() => {
                ccf.setSelectedObjects(objectsToSelect).catch(() => { })
              }, 50)
            }
          }
        }
      })()
    return
  }

  // 💡 F 키: 다중 크기 고정/해제 토글
  if (e.key === "f" || e.key === "F") {
    const activeEl = document.activeElement as HTMLElement
    if (activeEl) {
      const tag = activeEl.tagName.toLowerCase()
      const isInput = tag === "input" || tag === "textarea" || activeEl.isContentEditable
      if (isInput) return
    }

    if (selected.size === 0) return
    e.preventDefault()

      ; (async () => {
        const tokensToToggle = Array.from(selected)
        const validTokensInfo = []

        for (const el of tokensToToggle) {
          const domId = findItemIdFromDom(el)
          if (!domId) continue

          const tokenData = await fetchTokenData(domId)
          if (!tokenData) continue

          const targetType = tokenData._type
          if (targetType === "roomItem" || targetType === "roomMarker" || targetType === "roomDeck") {
            validTokensInfo.push({ id: tokenData.id || tokenData._id || domId, _type: targetType, freezed: tokenData.freezed })
          }
        }

        if (validTokensInfo.length === 0) return

        const isAllFreezed = validTokensInfo.every(t => t.freezed === true)
        const newState = !isAllFreezed
        const labelText = newState ? "크기 고정" : "크기 고정 해제"

        const updates = validTokensInfo.map(obj => ({
          id: obj.id,
          _type: obj._type,
          data: { freezed: newState }
        }))

        if (updates.length > 0) {
          await ccf.tokens.patchBulk(updates)
          showToast(`✅ ${updates.length}개의 토큰을 ${labelText}했습니다.`)
        }
      })()
    return
  }

  // 💡 S 키: 다중 집어넣기 (숨기기)
  if (e.key === "s" || e.key === "S") {
    const activeEl = document.activeElement as HTMLElement
    if (activeEl) {
      const tag = activeEl.tagName.toLowerCase()
      const isInput = tag === "input" || tag === "textarea" || activeEl.isContentEditable
      if (isInput) return
    }

    if (selected.size === 0) return
    e.preventDefault()

      ; (async () => {
        const tokensToHide = Array.from(selected)
        const validTokensInfo = []

        for (const el of tokensToHide) {
          const domId = findItemIdFromDom(el)
          if (!domId) continue

          const tokenData = await fetchTokenData(domId)
          if (!tokenData) continue

          const targetType = tokenData._type
          if (targetType === "roomItem" || targetType === "roomCharacter") {
            validTokensInfo.push({ id: tokenData.id || tokenData._id || domId, _type: targetType })
          }
        }

        if (validTokensInfo.length === 0) return

        const updates = validTokensInfo.map(obj => ({
          id: obj.id,
          _type: obj._type,
          data: { active: false }
        }))

        if (updates.length > 0) {
          await ccf.tokens.patchBulk(updates)
          showToast(`✅ ${updates.length}개의 토큰을 숨겼습니다.`)
        }
      })()
    return
  }

  // 💡 3. Ctrl + C : 다중 토큰 및 캐릭터 복사
  if (e.ctrlKey && (e.key === "c" || e.key === "C")) {
    const activeEl = document.activeElement as HTMLElement
    if (activeEl) {
      const tag = activeEl.tagName.toLowerCase()
      if (tag === "input" || tag === "textarea" || activeEl.isContentEditable)
        return
    }

    // 채팅창/화면에서 일반 텍스트를 드래그해 둔 상태라면 기본 텍스트 복사를 유지
    const winSel = window.getSelection()?.toString()
    if (winSel && winSel.length > 0) return

    const tokensToCopy = Array.from(selected)

    const buildAndCopyBundle = async (tokenDatas: any[]) => {
      if (tokenDatas.length === 0) return

      const toGridCoord = (t: any) =>
        t._type === "roomCharacter"
          ? { gx: (t.x || 0) / GRID_SIZE, gy: (t.y || 0) / GRID_SIZE }
          : { gx: t.x || 0, gy: t.y || 0 }

      let minX = Infinity,
        maxX = -Infinity
      let minY = Infinity,
        maxY = -Infinity

      for (const tokenData of tokenDatas) {
        const { gx, gy } = toGridCoord(tokenData)
        if (gx < minX) minX = gx
        if (gx > maxX) maxX = gx
        if (gy < minY) minY = gy
        if (gy > maxY) maxY = gy
      }

      // 🌟 그룹의 '정중앙' 그리드 좌표를 계산하여 영점으로 삼습니다.
      const originX = Math.round((minX + maxX) / 2)
      const originY = Math.round((minY + maxY) / 2)

      const bundleItems = []

      for (const tokenData of tokenDatas) {
        const {
          id,
          _id,
          _type,
          owner,
          createdAt,
          updatedAt,
          speaking,
          ...cleanData
        } = tokenData

        if (
          _type === "roomCharacter" ||
          _type === "roomItem" ||
          _type === "roomMarker" ||
          _type === "roomDeck" ||
          _type === "roomDice"
        ) {
          const { gx, gy } = toGridCoord(tokenData)
          bundleItems.push({
            kind: _type,
            data: cleanData,
            dx: gx - originX, // 중심점으로부터 그리드 단위 상대 오프셋
            dy: gy - originY
          })
        }
      }

      if (bundleItems.length === 0) return

      const clipboardText = JSON.stringify({
        kind: "ccfTokenBundle",
        items: bundleItems
      })

      await navigator.clipboard.writeText(clipboardText)
      showToast(`✅ ${bundleItems.length}개 토큰을 복사했습니다.`)
    }

    if (tokensToCopy.length > 0) {
      e.preventDefault()
        ; (async () => {
          const tokenDatas = []
          for (const el of tokensToCopy) {
            const domId = findItemIdFromDom(el)
            if (!domId) continue

            const tokenData = await fetchTokenData(domId)
            if (!tokenData) continue

            tokenDatas.push(tokenData)
          }
          await buildAndCopyBundle(tokenDatas)
        })()
      return
    }

    // 다중 선택(휠 드래그)이 비어있고, 코코포리아 기본 선택에 캐릭터가 잡혀 있는 경우 단일/기본 선택 캐릭터 복사 지원
    ; (async () => {
      try {
        const state = await ccf.getReduxState()
        const selectedObjects = state?.app?.state?.selectedObjects || []
        if (!Array.isArray(selectedObjects) || selectedObjects.length === 0) return
        if (!selectedObjects.some((o: any) => o.selectType === "character")) return

        const allTokens = await ccf.tokens.getAll()
        const selectedIdSet = new Set(selectedObjects.map((o: any) => o.id))
        const matched = allTokens.filter((t: any) =>
          selectedIdSet.has(t.id || t._id)
        )
        if (matched.length > 0) {
          await buildAndCopyBundle(matched)
        }
      } catch {
        // ignore
      }
    })()
  }
}

const onKeyUp = (e: KeyboardEvent) => {
  if (e.code === "Space") {
    isSpaceDown = false
  }
}

const onPointerCancel = () => {
  resetPointerStates()
  if (groupDragging) {
    clearGhosts()
    groupDragging = false
    dragLeader = null
  }
}

const onWindowBlur = () => {
  isSpaceDown = false
  onPointerCancel()
}

const onSyncBulkSelection = (e: Event) => {
  const detail = (e as CustomEvent<{ objects?: Array<{ selectType?: string; id?: string }> }>).detail
  applyExternalSelection(detail?.objects || [])
}

// 💡 contents/ 껍데기에서 이 함수를 호출하여 기능을 켭니다!
export function initBulkDrag() {
  addGlobalStyle()
  window.addEventListener("mbh:sync-bulk-selection", onSyncBulkSelection)
  window.addEventListener("pointerdown", onPointerDown, true)
  window.addEventListener("pointermove", onPointerMove, true)
  window.addEventListener("pointerup", onPointerUp, true)
  window.addEventListener("pointercancel", onPointerCancel, true)
  window.addEventListener("mousedown", onMouseDown, true)
  window.addEventListener("keydown", onKeyDown, true)
  window.addEventListener("keyup", onKeyUp, true)
  window.addEventListener("blur", onWindowBlur)
  window.addEventListener("click", onClickCapture, true)
  // console.log("[API Drag] 스크립트 연결 완료 (aria-roledescription 모드)")
}

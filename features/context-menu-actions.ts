import { ccf } from "~core/isolated/ccfolia-api"
import {
  openExtensionObjectEditor,
  openStructRegisterFromSelection,
  openTagBatchFromSelection,
  quickCreateObjectFromSingleToken,
  quickGroupFromSelection
} from "~features/struct-manager"
import {
  EXTENSION_OBJECT_META_MAP,
  isBuiltinLockedSchemaId
} from "~utils/extension-objects"
import { isFeatureEnabledSync } from "~utils/feature-manager"
import { showToast } from "~utils/isolated/toast"

const POPOVER_SELECTOR = "div.MuiPopover-root.MuiMenu-root"
const PAPER_SELECTOR = "div.MuiMenu-paper"
const MENU_LIST = "ul[role='menu']"
const ITEM_CLASS = "MuiButtonBase-root MuiMenuItem-root MuiMenuItem-gutters"

export function initContextMenuActions() {
  const bodyObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (
          node.nodeType === 1 &&
          (node as HTMLElement).matches?.(POPOVER_SELECTOR)
        ) {
          const paper = (node as HTMLElement).querySelector(PAPER_SELECTOR)
          if (paper) injectContextMenuItems(paper as HTMLElement)
          else {
            new MutationObserver((muts, obs) => {
              const p = (node as HTMLElement).querySelector(PAPER_SELECTOR)
              if (p) {
                injectContextMenuItems(p as HTMLElement)
                obs.disconnect()
              }
            }).observe(node, { childList: true, subtree: true })
          }
        }
      }
    }
  })

  bodyObserver.observe(document.body, { childList: true })

  document.addEventListener("keydown", async (e) => {
    if (e.key.toLowerCase() !== "z") return;

    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) return;

    const state = await ccf.getReduxState();
    const selectedObjects = state?.app?.state?.selectedObjects || [];

    if (selectedObjects.length === 0) return;

    const validTokensInfo = selectedObjects.map((obj: any) => {
      let _type = "";
      if (obj.selectType === "item") _type = "roomItem";
      else if (obj.selectType === "marker") _type = "roomMarker";
      else if (obj.selectType === "deck") _type = "roomDeck";
      return { ...obj, _type };
    }).filter((obj: any) => obj._type);

    if (validTokensInfo.length > 0) {
      e.preventDefault();
      promptOverlapPriority(validTokensInfo);
    }
  });
}

async function injectContextMenuItems(paper: HTMLElement) {
  const ul = paper.querySelector<HTMLUListElement>(MENU_LIST)
  if (!ul) return

  const menuInfo = await ccf.menus.getOpenMenuInfo()
  if (!menuInfo) return

  if (ul.querySelector("[data-helper-injected='true']")) return

  const sampleLi = ul.querySelector("li[role='menuitem']:not(.Mui-disabled):not([aria-disabled='true'])") // li[role='menuitem']


  const liClass = sampleLi?.className ?? ITEM_CLASS

  const createBtn = (
    text: string | { prefix: string; name: string; suffix: string },
    onClick: () => Promise<void>,
    hotkey?: string
  ) => {
    const li = document.createElement("li")
    li.className = liClass
    li.tabIndex = -1
    li.role = "menuitem"
    li.dataset.helperInjected = "true"

    if (typeof text === "object") {
      li.style.width = "100%"
      li.style.maxWidth = "100%"
      li.style.overflow = "hidden"

      const prefixSpan = document.createElement("span")
      prefixSpan.textContent = text.prefix
      prefixSpan.style.flexShrink = "0"
      prefixSpan.style.whiteSpace = "pre"

      const nameSpan = document.createElement("span")
      nameSpan.textContent = text.name
      nameSpan.style.flex = "0 1 auto"
      nameSpan.style.minWidth = "0"
      nameSpan.style.overflow = "hidden"
      nameSpan.style.textOverflow = "ellipsis"
      nameSpan.style.whiteSpace = "nowrap"

      const suffixSpan = document.createElement("span")
      suffixSpan.textContent = text.suffix
      suffixSpan.style.flexShrink = "0"
      suffixSpan.style.whiteSpace = "pre"

      li.append(prefixSpan, nameSpan, suffixSpan)
    } else if (hotkey) {
      li.style.display = "flex"
      li.style.justifyContent = "space-between"

      const textSpan = document.createElement("span")
      textSpan.textContent = text

      const hotkeySpan = document.createElement("span")
      hotkeySpan.textContent = hotkey
      hotkeySpan.style.opacity = "0.7"

      li.appendChild(textSpan)
      li.appendChild(hotkeySpan)
    } else {
      li.textContent = text
    }

    li.addEventListener("click", async (e) => {
      e.stopPropagation()
      closeActiveSubmenus()
      const backdrop = document.querySelector(".MuiBackdrop-root") as HTMLElement
      if (backdrop) backdrop.click()
      await onClick()
    })
    return li
  }

  let activeSubmenuEl: HTMLElement | null = null
  let activeSubmenuOwner: HTMLElement | null = null
  let hideSubmenuTimer: ReturnType<typeof setTimeout> | null = null

  const closeActiveSubmenus = () => {
    if (hideSubmenuTimer) {
      clearTimeout(hideSubmenuTimer)
      hideSubmenuTimer = null
    }
    if (activeSubmenuEl) {
      activeSubmenuEl.remove()
      activeSubmenuEl = null
    }
    activeSubmenuOwner = null
  }

  // 부모 컨텍스트 메뉴가 닫히면 서브메뉴도 즉시 제거
  const menuDisconnectObserver = new MutationObserver(() => {
    if (!paper.isConnected) {
      closeActiveSubmenus()
      menuDisconnectObserver.disconnect()
    }
  })
  menuDisconnectObserver.observe(document.body, { childList: true, subtree: true })

  // 다른 일반 메뉴 항목에 마우스를 올리면 열린 서브메뉴 닫기
  ul.addEventListener("mouseover", (ev) => {
    const hoveredLi = (ev.target as HTMLElement | null)?.closest("li[role='menuitem']") as HTMLElement | null
    if (hoveredLi && hoveredLi !== activeSubmenuOwner && hoveredLi.getAttribute("data-mbh-has-submenu") !== "true") {
      if (hideSubmenuTimer) clearTimeout(hideSubmenuTimer)
      hideSubmenuTimer = setTimeout(closeActiveSubmenus, 90)
    }
  })

  type SubmenuEntry =
    | {
      kind: "item"
      label: string
      hotkey?: string
      closeBeforeClick?: boolean
      onClick: () => Promise<void> | void
    }
    | { kind: "divider" }

  const createSubmenuBtn = (text: string, subEntries: SubmenuEntry[]) => {
    const li = document.createElement("li")
    li.className = liClass
    li.tabIndex = -1
    li.role = "menuitem"
    li.dataset.helperInjected = "true"
    li.setAttribute("data-mbh-has-submenu", "true")
    li.style.display = "flex"
    li.style.justifyContent = "space-between"
    li.style.alignItems = "center"

    const textSpan = document.createElement("span")
    textSpan.textContent = text

    const arrowSpan = document.createElement("span")
    arrowSpan.textContent = "\u{25B8}"
    arrowSpan.style.opacity = "0.8"
    arrowSpan.style.marginLeft = "12px"

    li.appendChild(textSpan)
    li.appendChild(arrowSpan)

    const openSubmenu = () => {
      if (hideSubmenuTimer) {
        clearTimeout(hideSubmenuTimer)
        hideSubmenuTimer = null
      }
      if (activeSubmenuEl && activeSubmenuOwner === li) return
      if (activeSubmenuEl) {
        closeActiveSubmenus()
      }

      const computed = window.getComputedStyle(paper)
      const subPaper = document.createElement("div")
      subPaper.dataset.helperSubmenu = "true"
      Object.assign(subPaper.style, {
        position: "fixed",
        zIndex: "1450",
        minWidth: "180px",
        backgroundColor: computed.backgroundColor || "rgba(44, 44, 44, 0.98)",
        color: computed.color || "#ffffff",
        borderRadius: computed.borderRadius || "4px",
        boxShadow:
          computed.boxShadow && computed.boxShadow !== "none"
            ? computed.boxShadow
            : "0px 5px 15px rgba(0,0,0,0.5)",
        fontFamily: computed.fontFamily,
        padding: "6px 0",
        overflow: "hidden"
      })

      const subUl = document.createElement("ul")
      subUl.style.listStyle = "none"
      subUl.style.margin = "0"
      subUl.style.padding = "0"

      for (const entry of subEntries) {
        if (entry.kind === "divider") {
          const hr = document.createElement("hr")
          hr.style.margin = "4px 0"
          hr.style.border = "none"
          hr.style.borderBottom = "1px solid rgba(255,255,255,0.12)"
          subUl.appendChild(hr)
          continue
        }
        const subLi = document.createElement("li")
        subLi.className = liClass
        subLi.tabIndex = -1
        subLi.role = "menuitem"
        if (entry.hotkey) {
          subLi.style.display = "flex"
          subLi.style.justifyContent = "space-between"
          subLi.style.alignItems = "center"
          subLi.style.gap = "14px"

          const labelSpan = document.createElement("span")
          labelSpan.textContent = entry.label

          const hotkeySpan = document.createElement("span")
          hotkeySpan.textContent = entry.hotkey
          hotkeySpan.style.opacity = "0.7"

          subLi.appendChild(labelSpan)
          subLi.appendChild(hotkeySpan)
        } else {
          subLi.textContent = entry.label
        }
        subLi.addEventListener("click", async (e) => {
          e.stopPropagation()
          closeActiveSubmenus()
          if (entry.closeBeforeClick !== false) {
            const backdrop = document.querySelector(".MuiBackdrop-root") as HTMLElement
            if (backdrop) backdrop.click()
            await entry.onClick()
          } else {
            await entry.onClick()
            if (paper.isConnected) {
              const backdrop = document.querySelector(".MuiBackdrop-root") as HTMLElement
              if (backdrop) backdrop.click()
            }
          }
        })
        subUl.appendChild(subLi)
      }

      subPaper.appendChild(subUl)
      document.body.appendChild(subPaper)
      activeSubmenuEl = subPaper
      activeSubmenuOwner = li

      const parentRect = paper.getBoundingClientRect()
      const liRect = li.getBoundingClientRect()
      const subRect = subPaper.getBoundingClientRect()

      let left = parentRect.right + 2
      if (left + subRect.width > window.innerWidth - 8) {
        left = Math.max(8, parentRect.left - subRect.width - 2)
      }
      let top = liRect.top - 6
      if (top + subRect.height > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - subRect.height - 8)
      }
      subPaper.style.left = `${Math.round(left)}px`
      subPaper.style.top = `${Math.round(top)}px`

      subPaper.addEventListener("mouseenter", () => {
        if (hideSubmenuTimer) {
          clearTimeout(hideSubmenuTimer)
          hideSubmenuTimer = null
        }
      })
      subPaper.addEventListener("mouseleave", () => {
        if (hideSubmenuTimer) clearTimeout(hideSubmenuTimer)
        hideSubmenuTimer = setTimeout(closeActiveSubmenus, 140)
      })
    }

    li.addEventListener("mouseenter", openSubmenu)
    li.addEventListener("mouseleave", () => {
      if (hideSubmenuTimer) clearTimeout(hideSubmenuTimer)
      hideSubmenuTimer = setTimeout(closeActiveSubmenus, 140)
    })
    li.addEventListener("click", (e) => {
      e.stopPropagation()
      openSubmenu()
    })

    return li
  }

  const isDisabledMenuItem = (el: Element): boolean =>
    el.getAttribute("aria-disabled") === "true" ||
    el.classList.contains("Mui-disabled") ||
    (el as HTMLButtonElement).disabled === true

  const VISIBILITY_LABELS = [
    "전체 공개하기",
    "비공개로 하기",
    "자신만 보기",
    "자신 외에 공개"
  ] as const

  const parseNativeMenuItemText = (li: HTMLElement): { label: string; hotkey?: string } => {
    const raw = (li.textContent || "").trim()
    const matchedBase = VISIBILITY_LABELS.find((lbl) => raw.includes(lbl))
    if (matchedBase) {
      const rest = raw.replace(matchedBase, "").trim()
      return {
        label: matchedBase,
        ...(rest ? { hotkey: rest } : {})
      }
    }
    return { label: raw }
  }

  const simplifyNativeMenuItems = () => {
    const children = Array.from(ul.children) as HTMLElement[]
    const visibilityMatchedLis: HTMLElement[] = []
    const visibilityEntries: SubmenuEntry[] = []

    for (const child of children) {
      if (child.tagName !== "LI" || child.dataset.helperInjected === "true") continue

      const disabled = isDisabledMenuItem(child)
      const text = (child.textContent || "").trim()
      const isVisibilityItem = VISIBILITY_LABELS.some((lbl) => text.includes(lbl))

      if (isVisibilityItem) {
        visibilityMatchedLis.push(child)
        child.style.display = "none"
        child.dataset.mbhHidden = "true"
        if (!disabled) {
          const parsed = parseNativeMenuItemText(child)
          visibilityEntries.push({
            kind: "item",
            label: parsed.label,
            hotkey: parsed.hotkey,
            closeBeforeClick: false,
            onClick: () => {
              child.click()
            }
          })
        }
        continue
      }

      // 1. 비활성(disabled) 항목 자동 숨김
      if (disabled) {
        child.style.display = "none"
        child.dataset.mbhHidden = "true"
      }
    }

    // 2. 공개 범위 4종 -> '공개 설정 ▸' 1줄로 묶기
    if (visibilityMatchedLis.length > 0 && visibilityEntries.length > 0) {
      const visibilitySubmenu = createSubmenuBtn("공개 설정", visibilityEntries)
      ul.insertBefore(visibilitySubmenu, visibilityMatchedLis[0])
    }
  }

  const cleanupMenuDividers = () => {
    const children = Array.from(ul.children) as HTMLElement[]
    let hasVisibleItemSinceDivider = false
    let lastVisibleHr: HTMLElement | null = null

    for (const child of children) {
      if (child.tagName === "HR") {
        if (!hasVisibleItemSinceDivider) {
          child.style.display = "none"
        } else {
          child.style.display = ""
          hasVisibleItemSinceDivider = false
          lastVisibleHr = child
        }
        continue
      }

      if (child.style.display !== "none") {
        hasVisibleItemSinceDivider = true
        lastVisibleHr = null
      }
    }

    if (lastVisibleHr) {
      lastVisibleHr.style.display = "none"
    }
  }

  simplifyNativeMenuItems()

  const insertItemsBeforeDelete = (items: HTMLElement[], withDivider = true) => {
    if (items.length === 0 || !ul.isConnected) return
    const listItems = Array.from(ul.children)
    const deleteLi = listItems.find((li) => li.textContent?.includes("삭제"))

    const makeDivider = () => {
      const hr = document.createElement("hr")
      hr.dataset.helperInjected = "true"
      hr.style.margin = "4px 0"
      hr.style.border = "none"
      hr.style.borderBottom = "1px solid rgba(255,255,255,0.12)"
      return hr
    }

    if (deleteLi) {
      if (withDivider) ul.insertBefore(makeDivider(), deleteLi)
      for (const el of items) {
        ul.insertBefore(el, deleteLi)
      }
      if (withDivider) ul.insertBefore(makeDivider(), deleteLi)
    } else {
      if (withDivider) ul.appendChild(makeDivider())
      for (const el of items) {
        ul.appendChild(el)
      }
    }
  }

  const buildSingleTokenExtMenuItems = async (
    selectType: string,
    tokenId: string,
    includeTagAction: boolean
  ): Promise<HTMLElement[]> => {
    if (!isFeatureEnabledSync("struct-manager", true)) return []
    const items: HTMLElement[] = []

    try {
      const [owners, stStore] = await Promise.all([
        ccf.structs.findOwnerObjectsOfToken(tokenId),
        ccf.structs.loadStore()
      ])
      const hasCustomSchemas = (stStore.schemas || []).some(
        (sc) => sc && !isBuiltinLockedSchemaId(sc.id)
      )

      if (owners.length > 0) {
        const primary = owners[0]
        const meta = EXTENSION_OBJECT_META_MAP[primary.kind] || EXTENSION_OBJECT_META_MAP.custom
        const stObj = stStore.structs.find((s) => s.id === primary.structId)
        const schemaObj = stStore.schemas.find((sc) => sc.id === primary.schemaId)
        const fieldDef = schemaObj?.fields?.find((f) => f.key === primary.fieldKey)
        const isAutoArrange =
          typeof stObj?.autoArrangeOnDrop === "boolean"
            ? stObj.autoArrangeOnDrop
            : primary.kind === "container"
              ? fieldDef?.autoArrangeOnDrop !== false
              : !!fieldDef?.autoArrangeOnDrop

        const customRawName = (primary.name || "").trim() || meta.shortLabel
        const isCustomKind = primary.kind === "custom"
        const fullTargetLabel = isCustomKind ? `'${customRawName}'` : meta.shortLabel

        if (primary.isContainer && !isAutoArrange) {
          items.push(
            createBtn("\u{1F9F2} 내부 토큰 정렬", async () => {
              try {
                const res = await ccf.structs.arrangeContainer(primary.structId, primary.fieldKey)
                if (res.arrangedCount === 0 && res.overflowCount === 0) {
                  showToast("\u{2139}\u{FE0F} 트레이 내부에 정렬할 토큰이 없습니다.")
                } else {
                  const overflowText = res.overflowCount > 0 ? ` · 초과 ${res.overflowCount}개` : ""
                  showToast(
                    `\u{1F9F2} ${res.arrangedCount}개 토큰 정렬 완료 (${res.quantizedAngle}°)${overflowText}`
                  )
                }
              } catch (err: any) {
                showToast(`\u{2757} 정렬 실패: ${err?.message || "오류"}`)
              }
            })
          )
        }

        if (primary.kind === "floating_text") {
          items.push(
            createBtn("\u{1F4AC} 라벨 문구 수정...", async () => {
              try {
                const raw = await ccf.tokens.getById(tokenId)
                const curText = typeof raw?.ownerName === "string" ? raw.ownerName : ""
                const nextInput = await openLabelInputDialog({
                  title: "공유 라벨 문구 수정",
                  description: "모두가 편집 가능한 라벨 문구를 수정합니다.",
                  initialValue: curText
                })
                if (nextInput === null) return
                const res = await ccf.structs.setFloatingText(primary.structId, nextInput)
                if (!res.ok) {
                  showToast(`\u{2757} ${res.reason || "라벨 변경 실패"}`)
                } else if (res.ownerName) {
                  showToast(`\u{1F4AC} '${res.ownerName}'`)
                } else {
                  showToast("라벨 문구를 비웠습니다.")
                }
              } catch (err: any) {
                showToast(`\u{2757} 라벨 변경 실패: ${err?.message || "오류"}`)
              }
            })
          )
        }

        items.push(
          createBtn(
            isCustomKind
              ? { prefix: `${meta.icon} '`, name: customRawName, suffix: "' 편집" }
              : `${meta.icon} ${meta.shortLabel} 편집`,
            async () => {
              openExtensionObjectEditor(primary.structId)
            }
          )
        )

        if (primary.kind === "overlay") {
          const hasTarget = !!(
            stObj?.parts?.target &&
            (Array.isArray(stObj.parts.target)
              ? stObj.parts.target[0]?.tokenId
              : stObj.parts.target.tokenId)
          )
          if (hasTarget) {
            items.push(
              createBtn("타겟에서 떼어내기", async () => {
                try {
                  await ccf.structs.attachOverlayToTarget(primary.structId, null)
                  showToast("타겟에서 스티커를 떼어냈습니다.")
                } catch (err: any) {
                  showToast(`\u{2757} 부착 해제 실패: ${err?.message || "오류"}`)
                }
              })
            )
          }
        }

        items.push(
          createBtn(
            isCustomKind
              ? { prefix: "\u{26D3}\u{FE0F}\u{200D}\u{1F4A5} '", name: customRawName, suffix: "' 해제" }
              : `\u{26D3}\u{FE0F}\u{200D}\u{1F4A5} ${meta.shortLabel} 해제`,
            async () => {
              if (
                !confirm(
                  `${fullTargetLabel} 등록을 해제하시겠습니까?\n(보드 위의 토큰은 그대로 남습니다.)`
                )
              ) {
                return
              }
              try {
                await ccf.structs.deleteStructWithMode(primary.structId, "unlink_only")
                showToast(`\u{26D3}\u{FE0F}\u{200D}\u{1F4A5} ${fullTargetLabel} 등록을 해제했습니다.`)
              } catch (err: any) {
                showToast(`\u{2757} 해제 실패: ${err?.message || "오류"}`)
              }
            })
        )
      } else if (selectType === "item") {
        // 스크린 패널: 트레이, 라벨, 스티커 (+ 커스텀 스키마 존재 시)
        const subEntries: Array<
          | { kind: "item"; label: string; onClick: () => Promise<void> }
          | { kind: "divider" }
        > = [
            {
              kind: "item",
              label: "\u{1F4E5} 트레이",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "container")
            },
            {
              kind: "item",
              label: "\u{1F4AC} 라벨",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "floating_text")
            },
            {
              kind: "item",
              label: "\u{1F516} 스티커",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "overlay")
            },
            {
              kind: "item",
              label: "\u{1F4E1} 구독자",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "subscriber")
            },
            {
              kind: "item",
              label: "\u{270D}\u{FE0F} 기록자",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "recorder")
            },
            {
              kind: "item",
              label: "\u{1F39B}\u{FE0F} 다이얼",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "dial")
            },
            {
              kind: "item",
              label: "\u{1F392} 무한 가방",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "infinite_bag")
            }
          ]
        if (hasCustomSchemas) {
          subEntries.push(
            { kind: "divider" },
            {
              kind: "item",
              label: "\u{2699}\u{FE0F} 커스텀 구조체 등록...",
              onClick: async () => openStructRegisterFromSelection([{ selectType, id: tokenId }])
            }
          )
        }
        items.push(createSubmenuBtn("확장 오브젝트로...", subEntries))
      } else if (selectType === "marker") {
        // 마커 패널: 트레이, 스티커 (+ 커스텀 스키마 존재 시)
        const subEntries: Array<
          | { kind: "item"; label: string; onClick: () => Promise<void> }
          | { kind: "divider" }
        > = [
            {
              kind: "item",
              label: "\u{1F4E5} 트레이",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "container")
            },
            {
              kind: "item",
              label: "\u{1F516} 스티커",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "overlay")
            },
            {
              kind: "item",
              label: "\u{1F4E1} 구독자",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "subscriber")
            },
            {
              kind: "item",
              label: "\u{1F39B}\u{FE0F} 다이얼",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "dial")
            },
            {
              kind: "item",
              label: "\u{1F392} 무한 가방",
              onClick: () => quickCreateObjectFromSingleToken(tokenId, "infinite_bag")
            }
          ]
        if (hasCustomSchemas) {
          subEntries.push(
            { kind: "divider" },
            {
              kind: "item",
              label: "\u{2699}\u{FE0F} 커스텀 구조체 등록...",
              onClick: async () => openStructRegisterFromSelection([{ selectType, id: tokenId }])
            }
          )
        }
        items.push(createSubmenuBtn("확장 오브젝트로...", subEntries))
      } else if (selectType === "character") {
        const subEntries: Array<
          | { kind: "item"; label: string; onClick: () => Promise<void> }
          | { kind: "divider" }
        > = [
          {
            kind: "item",
            label: "\u{1F4E1} 구독자",
            onClick: () => quickCreateObjectFromSingleToken(tokenId, "subscriber")
          }
        ]
        if (hasCustomSchemas) {
          subEntries.push(
            { kind: "divider" },
            {
              kind: "item",
              label: "\u{2699}\u{FE0F} 커스텀 구조체 등록...",
              onClick: async () => openStructRegisterFromSelection([{ selectType, id: tokenId }])
            }
          )
        }
        items.push(createSubmenuBtn("확장 오브젝트로...", subEntries))
      } else if (hasCustomSchemas) {
        // 캐릭터 / 덱 단일 토큰: 커스텀 스키마가 있을 때만 표시
        items.push(
          createBtn("커스텀 구조체 등록...", async () => {
            openStructRegisterFromSelection([{ selectType, id: tokenId }])
          })
        )
      }
    } catch (err) {
      console.warn("[BattleHelper] 우클릭 확장 오브젝트 조회 실패:", err)
    }

    if (includeTagAction) {
      const singleObj = [{ selectType, id: tokenId }]
      items.push(
        createBtn("태그 추가/제거...", async () => {
          openTagBatchFromSelection(singleObj)
        })
      )
    }

    return items
  }

  // ==========================================
  // [단일 객체 우클릭 메뉴] - 덱
  // ==========================================
  if (menuInfo.type === "deck" && typeof menuInfo.id === "string") {
    const deckId = menuInfo.id

    const cloneBtn = createBtn("복제", async () => {
      const allTokens = await ccf.tokens.getAll()
      const targetDeck = allTokens.find(
        (t) => t._type === "roomDeck" && (t.id === deckId || t._id === deckId)
      )

      if (targetDeck) {
        if (isFeatureEnabledSync("struct-manager", true)) {
          try {
            const bundle = await ccf.structs.prepareCloneBundle([deckId])
            if ((bundle.structs?.length || 0) > 0) {
              await ccf.structs.spawnCloneBundle(bundle, {
                x: targetDeck.x + 1,
                y: targetDeck.y + 1
              })
              showToast("\u{2705} 덱 및 확장 오브젝트가 복제되었습니다.")
              return
            }
          } catch (cloneErr) {
            console.warn("[BattleHelper] 확장 오브젝트 덱 복제 폴백:", cloneErr)
          }
        }
        const items = Object.values(targetDeck.items || {})
        const newDeckPayload = {
          x: targetDeck.x + 1,
          y: targetDeck.y + 1,
          width: targetDeck.width,
          height: targetDeck.height,
          locked: targetDeck.locked,
          freezed: targetDeck.freezed,
          coverImageUrl: targetDeck.coverImageUrl,
          zIndex: targetDeck.zIndex
        }
        await ccf.decks.create(newDeckPayload, items)
        showToast("\u{2705} 덱이 복제되었습니다.")
      } else {
        showToast("\u{2757} 덱 정보를 찾을 수 없습니다.")
      }
    })

    const extItems = await buildSingleTokenExtMenuItems("deck", deckId, false)
    insertItemsBeforeDelete([cloneBtn, ...extItems], true)
    cleanupMenuDividers()
    return
  }

  const convertPanelsWithToast = async (
    tokenIds: string[],
    targetType: "roomItem" | "roomMarker"
  ) => {
    const targetLabel = targetType === "roomMarker" ? "마커 패널" : "스크린 패널"
    try {
      const res = await ccf.tokens.convertPanels(tokenIds, targetType)
      if (res.convertedCount === 0) {
        showToast(`\u{2757} ${targetLabel}로 전환할 수 있는 토큰이 없습니다.`)
        return
      }
      if (res.convertedCount === 1 && tokenIds.length === 1) {
        showToast(`\u{2705} ${targetLabel}로 전환했습니다.`)
      } else {
        showToast(`\u{2705} ${res.convertedCount}개의 토큰을 ${targetLabel}로 전환했습니다.`)
      }
    } catch (err: any) {
      console.error("[BattleHelper] 패널 전환 실패:", err)
      showToast(`\u{2757} ${targetLabel} 전환 중 오류가 발생했습니다.`)
    }
  }

  // ==========================================
  // [단일 객체 우클릭 메뉴] - 스크린 패널(item) / 마커 패널(marker) / 캐릭터(character)
  // ==========================================
  if (
    (menuInfo.type === "item" || menuInfo.type === "marker" || menuInfo.type === "character") &&
    typeof menuInfo.id === "string"
  ) {
    const convertItems: HTMLElement[] = []
    if (menuInfo.type === "item" || menuInfo.type === "marker") {
      try {
        const raw = await ccf.tokens.getById(menuInfo.id)
        if (menuInfo.type === "item" && raw?._type === "roomItem" && raw.closed !== true) {
          convertItems.push(
            createBtn("마커 패널로 전환", async () => {
              await convertPanelsWithToast([menuInfo.id as string], "roomMarker")
            })
          )
        } else if (
          menuInfo.type === "marker" &&
          raw?._type === "roomMarker" &&
          raw.closed !== true
        ) {
          convertItems.push(
            createBtn("스크린 패널로 전환", async () => {
              await convertPanelsWithToast([menuInfo.id as string], "roomItem")
            })
          )
        }
      } catch (err) {
        console.warn("[BattleHelper] 패널 전환 대상 조회 실패:", err)
      }
    }

    const extItems = await buildSingleTokenExtMenuItems(menuInfo.type, menuInfo.id, true)
    insertItemsBeforeDelete([...convertItems, ...extItems], true)
    cleanupMenuDividers()
    return
  }

  // ==========================================
  // [다중 선택 우클릭 메뉴] - objects
  // ==========================================
  if (menuInfo.type !== "objects") {
    cleanupMenuDividers()
    return
  }

  const selectedObjects = menuInfo.id as Array<{ selectType: string, id: string }>
  if (!Array.isArray(selectedObjects) || selectedObjects.length === 0) return

  if (ul.parentElement) {
    ul.parentElement.style.width = "20ch"
  }

  const hasHideable = selectedObjects.some(obj => obj.selectType === "item" || obj.selectType === "character")
  const hasLockable = selectedObjects.some(obj => obj.selectType === "item" || obj.selectType === "marker" || obj.selectType === "deck")

  // ==========================================
  // [1] "집어넣기" 버튼
  // ==========================================
  if (hasHideable) {
    const hideLi = createBtn("집어넣기", async () => {
      try {
        const updates: Array<{ id: string; _type: string; data: Record<string, any> }> = []
        for (const obj of selectedObjects) {
          let _type = ""
          if (obj.selectType === "item") _type = "roomItem"
          else if (obj.selectType === "character") _type = "roomCharacter"

          if (_type) {
            updates.push({ id: obj.id, _type, data: { active: false } })
          }
        }
        if (updates.length > 0) {
          await ccf.tokens.patchBulk(updates)
          showToast(`\u{2705} ${updates.length}개의 토큰을 숨겼습니다.`)
        }
      } catch (err) {
        console.error("[BattleHelper] 다중 객체 숨기기 중 오류:", err)
        showToast("\u{2757} 객체를 숨기는 중 오류가 발생했습니다.")
      }
    }, "S")
    ul.append(hideLi)
  }

  // ==========================================
  // [2] "위치 고정", "크기 고정" 버튼 (일괄 설정/해제)
  // ==========================================
  if (hasLockable) {
    const validTokensInfo = selectedObjects.map(obj => {
      let _type = ""
      if (obj.selectType === "item") _type = "roomItem"
      else if (obj.selectType === "marker") _type = "roomMarker"
      else if (obj.selectType === "deck") _type = "roomDeck"
      return { ...obj, _type }
    }).filter(obj => obj._type)

    const allTokens = await ccf.tokens.getAll()
    const selectedTokensData = validTokensInfo.map(info => allTokens.find(t => t.id === info.id || t._id === info.id)).filter(Boolean)

    // 하나라도 freezed가 false(또는 undefined)라면 "크기 고정" 버튼
    // 모두 freezed가 true라면 "크기 고정 해제" 버튼
    const isAllFreezed = selectedTokensData.length > 0 && selectedTokensData.every(t => t.freezed === true)

    const setProperty = async (propName: "locked" | "freezed", newState: boolean, labelText: string) => {
      try {
        if (validTokensInfo.length === 0) return

        const updates = validTokensInfo.map(obj => ({
          id: obj.id,
          _type: obj._type,
          data: { [propName]: newState }
        }))

        if (updates.length > 0) {
          await ccf.tokens.patchBulk(updates)
          showToast(`\u{2705} ${updates.length}개의 토큰을 ${labelText}했습니다.`)

          // 위치 고정(locked)을 변경했을 때 코코포리아가 선택을 해제하는 것을 방지하기 위해 재선택
          if (propName === "locked") {
            const objectsToSelect = validTokensInfo.map(obj => ({
              selectType: obj.selectType,
              id: obj.id
            }))
            setTimeout(() => {
              ccf.setSelectedObjects(objectsToSelect).catch(() => { })
            }, 50)
          }
        }
      } catch (err) {
        console.error(`[BattleHelper] 다중 객체 ${labelText} 중 오류:`, err)
        showToast(`\u{2757} ${labelText} 중 오류가 발생했습니다.`)
      }
    }

    // 모두 locked가 true라면 "위치 고정 해제" 버튼, 아니면 "위치 고정" 버튼
    const isAllLocked = selectedTokensData.length > 0 && selectedTokensData.every(t => t.locked === true)

    if (isAllLocked) {
      ul.append(createBtn("위치 고정 해제", () => setProperty("locked", false, "위치 고정 해제"), "L"))
    } else {
      ul.append(createBtn("위치 고정", () => setProperty("locked", true, "위치 고정"), "L"))
    }

    if (isAllFreezed) {
      ul.append(createBtn("크기 고정 해제", () => setProperty("freezed", false, "크기 고정 해제"), "F"))
    } else {
      ul.append(createBtn("크기 고정", () => setProperty("freezed", true, "크기 고정"), "F"))
    }

    // ==========================================
    // [3] "겹침 우선도(z) 직접 설정..." 버튼
    // ==========================================
    ul.append(createBtn("겹침 우선도...", async () => {
      await promptOverlapPriority(validTokensInfo)
    }, "Z"))

    // ==========================================
    // [3-1] "마커 패널로 전환" / "스크린 패널로 전환" 버튼 (단일 종류 & 비공개 미포함 시에만)
    // ==========================================
    const isAllItems = selectedObjects.every((obj) => obj.selectType === "item")
    const isAllMarkers = selectedObjects.every((obj) => obj.selectType === "marker")

    if (
      isAllItems &&
      selectedTokensData.length === selectedObjects.length &&
      selectedTokensData.every((t) => t._type === "roomItem" && t.closed !== true)
    ) {
      ul.append(
        createBtn("마커 패널로 전환", async () => {
          await convertPanelsWithToast(
            selectedObjects.map((o) => o.id),
            "roomMarker"
          )
        })
      )
    } else if (
      isAllMarkers &&
      selectedTokensData.length === selectedObjects.length &&
      selectedTokensData.every((t) => t._type === "roomMarker" && t.closed !== true)
    ) {
      ul.append(
        createBtn("스크린 패널로 전환", async () => {
          await convertPanelsWithToast(
            selectedObjects.map((o) => o.id),
            "roomItem"
          )
        })
      )
    }
  }

  // ==========================================
  // [4] "구조체로 등록..." 및 "태그 추가/제거..." 버튼 (다중 선택)
  // ==========================================
  if (isFeatureEnabledSync("struct-manager", true)) {
    const stStore = await ccf.structs.loadStore().catch(() => null)
    const hasCustomSchemas = !!(stStore?.schemas || []).some(
      (sc) => sc && !isBuiltinLockedSchemaId(sc.id)
    )
    const hasTaggable = selectedObjects.some(
      (obj) =>
        obj.selectType === "item" ||
        obj.selectType === "marker" ||
        obj.selectType === "character"
    )
    const canGroup = selectedObjects.length >= 2

    if (canGroup || hasCustomSchemas || hasTaggable) {
      const hrStruct = document.createElement("hr")
      hrStruct.style.margin = "4px 0"
      hrStruct.style.border = "none"
      hrStruct.style.borderBottom = "1px solid rgba(255,255,255,0.12)"
      ul.append(hrStruct)
    }

    if (canGroup) {
      ul.append(
        createBtn("\u{1F6D7} 그룹으로 묶기", async () => {
          await quickGroupFromSelection(selectedObjects)
        })
      )
    }

    if (hasCustomSchemas) {
      ul.append(
        createBtn("커스텀 구조체 등록...", async () => {
          openStructRegisterFromSelection(selectedObjects)
        })
      )
    }

    if (hasTaggable) {
      ul.append(
        createBtn("태그 추가/제거...", async () => {
          openTagBatchFromSelection(selectedObjects)
        })
      )
    }
  }

  cleanupMenuDividers()
}

async function promptOverlapPriority(validTokensInfo: Array<{ id: string; _type: string }>) {
  if (validTokensInfo.length === 0) return;
  const input = window.prompt("새로운 겹침 우선도(z) 값을 입력하세요.\n(숫자만 입력 시 고정, '+5' 또는 '-2' 입력 시 현재 값에서 증감합니다.)")
  if (input === null || input.trim() === "") return

  const isRelative = input.trim().startsWith("+") || input.trim().startsWith("-")
  const parsedValue = parseInt(input, 10)

  if (isNaN(parsedValue)) {
    showToast("\u{2757} 올바른 숫자를 입력해주세요.")
    return
  }

  try {
    const allTokens = await ccf.tokens.getAll()
    const updates = validTokensInfo.map(obj => {
      const isDeck = obj._type === "roomDeck"
      let newZ = parsedValue
      if (isRelative) {
        const currentTokenData = allTokens.find(t => t.id === obj.id || t._id === obj.id)
        const currentZ = isDeck ? (currentTokenData?.zIndex || 0) : (currentTokenData?.z || 0)
        newZ = currentZ + parsedValue
      }
      return {
        id: obj.id,
        _type: obj._type,
        data: isDeck ? { zIndex: newZ } : { z: newZ }
      }
    })

    if (updates.length > 0) {
      await ccf.tokens.patchBulk(updates)
      showToast(`\u{2705} ${updates.length}개의 토큰의 겹침 우선도를 설정했습니다.`)
    }
  } catch (err) {
    console.error("[MajorBattle] 다중 객체 겹침 우선도 설정 중 오류:", err)
    showToast("\u{2757} 겹침 우선도 설정 중 오류가 발생했습니다.")
  }
}

function openLabelInputDialog(opts: {
  title: string
  description?: string
  initialValue: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    const existing = document.getElementById("mbh-screen-label-dialog-backdrop")
    if (existing) existing.remove()

    const backdrop = document.createElement("div")
    backdrop.id = "mbh-screen-label-dialog-backdrop"
    Object.assign(backdrop.style, {
      position: "fixed",
      inset: "0",
      zIndex: "21000",
      background: "rgba(0, 0, 0, 0.58)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif'
    })

    const modal = document.createElement("div")
    Object.assign(modal.style, {
      width: "min(380px, calc(100vw - 32px))",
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

    const titleEl = document.createElement("div")
    titleEl.textContent = `\u{1F4AC} ${opts.title}`
    Object.assign(titleEl.style, {
      fontSize: "14px",
      fontWeight: "700",
      color: "#fde047"
    })
    modal.appendChild(titleEl)

    if (opts.description) {
      const descEl = document.createElement("div")
      descEl.textContent = opts.description
      Object.assign(descEl.style, {
        fontSize: "11.5px",
        color: "#94a3b8",
        lineHeight: "1.4"
      })
      modal.appendChild(descEl)
    }

    const input = document.createElement("input")
    input.type = "text"
    input.value = opts.initialValue
    input.placeholder = "표시할 한 줄 문구 입력 (비우면 라벨 제거)"
    Object.assign(input.style, {
      width: "100%",
      boxSizing: "border-box",
      padding: "8px 10px",
      borderRadius: "7px",
      border: "1px solid rgba(255, 255, 255, 0.18)",
      background: "#0f172a",
      color: "#f8fafc",
      fontSize: "13px",
      outline: "none"
    })
    modal.appendChild(input)

    const footer = document.createElement("div")
    Object.assign(footer.style, {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: "8px",
      marginTop: "2px"
    })

    const makeDialogBtn = (label: string, variant: "ghost" | "secondary" | "primary") => {
      const btn = document.createElement("button")
      btn.type = "button"
      btn.textContent = label
      Object.assign(btn.style, {
        padding: "6px 12px",
        borderRadius: "6px",
        fontSize: "12px",
        fontWeight: "600",
        cursor: "pointer",
        border:
          variant === "primary"
            ? "1px solid #2563eb"
            : "1px solid rgba(255, 255, 255, 0.14)",
        background:
          variant === "primary"
            ? "#2563eb"
            : variant === "secondary"
              ? "rgba(255, 255, 255, 0.06)"
              : "transparent",
        color: variant === "ghost" ? "#fca5a5" : "#f8fafc"
      })
      return btn
    }

    let settled = false
    const finish = (val: string | null) => {
      if (settled) return
      settled = true
      window.removeEventListener("keydown", onKey, true)
      backdrop.remove()
      resolve(val)
    }

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault()
        ev.stopPropagation()
        finish(null)
      }
    }
    window.addEventListener("keydown", onKey, true)

    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation()
      if (ev.key === "Enter") {
        ev.preventDefault()
        finish(input.value)
      }
    })

    const clearBtn = makeDialogBtn("비우기", "ghost")
    clearBtn.addEventListener("click", () => finish(""))

    const rightBtns = document.createElement("div")
    Object.assign(rightBtns.style, { display: "flex", gap: "6px", marginLeft: "auto" })

    const cancelBtn = makeDialogBtn("취소", "secondary")
    cancelBtn.addEventListener("click", () => finish(null))

    const applyBtn = makeDialogBtn("적용", "primary")
    applyBtn.addEventListener("click", () => finish(input.value))

    if (opts.initialValue) {
      footer.appendChild(clearBtn)
    }
    rightBtns.appendChild(cancelBtn)
    rightBtns.appendChild(applyBtn)
    footer.appendChild(rightBtns)
    modal.appendChild(footer)

    modal.addEventListener("click", (ev) => ev.stopPropagation())
    backdrop.addEventListener("click", () => finish(null))

    backdrop.appendChild(modal)
    document.body.appendChild(backdrop)
    setTimeout(() => {
      input.focus()
      input.select()
    }, 0)
  })
}

import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import {
  EXTENSION_OBJECT_META_MAP,
  genInfiniteBagTemplateId,
  INFINITE_BAG_SINGLE_QUOTA,
  resolveInfiniteBagExtConfig,
  switchInfiniteBagMode
} from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import type {
  BoardStructPartRef,
  BoardToken,
  InfiniteBagItemTemplate,
  InfiniteBagMode,
  InfiniteBagOutputType
} from "~utils/types"

import {
  shortTokenOptionLabel,
  SingleTokenHeaderBar,
  type SpecializedObjectEditorProps
} from "./shared-ui"

function extractFirstRef(val: any): BoardStructPartRef | null {
  if (!val) return null
  const arr = Array.isArray(val) ? val : [val]
  return arr.find((r): r is BoardStructPartRef => !!r && !!r.tokenId) || null
}

export function InfiniteBagEditorPanel(props: SpecializedObjectEditorProps) {
  const {
    struct,
    allTokensWithHidden,
    isSaving,
    onUpdateDraft,
    onRequestBoardPick,
    onPickImage,
    onBulkManipulate,
    onSaveAsTemplate,
    onDeleteObject
  } = props

  const meta = EXTENSION_OBJECT_META_MAP.infinite_bag
  const panelRef = useMemo(() => extractFirstRef(struct.parts?.panel), [struct.parts])
  const liveDeck = useMemo(
    () =>
      panelRef?.tokenId
        ? allTokensWithHidden.find((t) => t.id === panelRef.tokenId) || null
        : null,
    [allTokensWithHidden, panelRef?.tokenId]
  )

  const cfg = useMemo(() => resolveInfiniteBagExtConfig(struct.extConfig), [struct.extConfig])
  const bagWidth = liveDeck && liveDeck.width > 0 ? liveDeck.width : cfg.width
  const bagHeight = liveDeck && liveDeck.height > 0 ? liveDeck.height : cfg.height

  const [selectedCandidateId, setSelectedCandidateId] = useState<string>("")
  const [consumeSourceOnAdd, setConsumeSourceOnAdd] = useState<boolean>(false)
  const [deckCoverUrl, setDeckCoverUrl] = useState<string | null>(null)
  const [busyCover, setBusyCover] = useState<boolean>(false)

  useEffect(() => {
    let cancelled = false
    if (!panelRef?.tokenId) {
      setDeckCoverUrl(null)
      return
    }
    ccf.decks
      .getById(panelRef.tokenId)
      .then((rawDeck) => {
        if (cancelled) return
        const cover =
          typeof rawDeck?.coverImageUrl === "string" && rawDeck.coverImageUrl.trim()
            ? rawDeck.coverImageUrl.trim()
            : null
        setDeckCoverUrl(cover)
      })
      .catch(() => {
        if (!cancelled) setDeckCoverUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [panelRef?.tokenId])

  const sameSizeBoardTokens = useMemo(
    () =>
      allTokensWithHidden.filter(
        (tk) =>
          (tk.type === "roomItem" || tk.type === "roomMarker") &&
          tk.width === bagWidth &&
          tk.height === bagHeight &&
          tk.id !== panelRef?.tokenId
      ),
    [allTokensWithHidden, bagWidth, bagHeight, panelRef?.tokenId]
  )

  const updateBagConfig = (
    nextMode: InfiniteBagMode,
    nextTemplates: InfiniteBagItemTemplate[],
    nextOutputType: InfiniteBagOutputType = cfg.outputType
  ) => {
    onUpdateDraft((s) => ({
      ...s,
      extConfig: {
        ...(s.extConfig || {}),
        mode: nextMode,
        outputType: nextOutputType,
        width: bagWidth,
        height: bagHeight,
        templates: nextTemplates
      },
      updatedAt: Date.now()
    }))
  }

  const handleOutputTypeChange = (targetOutput: InfiniteBagOutputType) => {
    if (targetOutput === cfg.outputType) return
    updateBagConfig(cfg.mode, cfg.templates, targetOutput)
  }

  const handleModeChange = (targetMode: InfiniteBagMode) => {
    if (targetMode === cfg.mode) return
    if (targetMode === "single" && cfg.templates.length > 1) {
      const ok = confirm(
        `단일 모드로 전환하면 첫 번째 토큰 외 나머지 등록 토큰(${cfg.templates.length - 1}개)이 모두 제거됩니다.\n전환하시겠습니까?`
      )
      if (!ok) return
    }
    const switched = switchInfiniteBagMode(
      {
        ...(struct.extConfig || {}),
        width: bagWidth,
        height: bagHeight,
        templates: cfg.templates
      },
      targetMode
    )
    updateBagConfig(switched.mode, switched.templates)
  }

  const handleUpdateTemplate = (
    tplId: string,
    patch: Partial<Pick<InfiniteBagItemTemplate, "imageUrl" | "memo">>
  ) => {
    const nextList = cfg.templates.map((t) => (t.id === tplId ? { ...t, ...patch } : t))
    updateBagConfig(cfg.mode, nextList)
  }

  const handleMoveTemplate = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta
    if (targetIdx < 0 || targetIdx >= cfg.templates.length) return
    const copy = [...cfg.templates]
    const [moved] = copy.splice(index, 1)
    copy.splice(targetIdx, 0, moved)
    updateBagConfig(cfg.mode, copy)
  }

  const handleRemoveTemplate = (tplId: string) => {
    if (cfg.templates.length <= 1) {
      showToast("\u{2757} 최소 1개의 기준 토큰은 남겨야 합니다.")
      return
    }
    const nextList = cfg.templates.filter((t) => t.id !== tplId)
    updateBagConfig(cfg.mode, nextList)
  }

  const handlePickTemplateImage = async (tplId: string) => {
    if (!onPickImage) return
    try {
      const url = await onPickImage()
      if (url) {
        handleUpdateTemplate(tplId, { imageUrl: url })
      }
    } catch {
      showToast("\u{2757} 이미지 선택기를 열지 못했습니다.")
    }
  }

  const handleRegisterFromBoardToken = async (tk: BoardToken) => {
    if (tk.type !== "roomItem" && tk.type !== "roomMarker") {
      showToast("\u{2757} 스크린 패널 또는 마커 패널만 무한 가방에 등록할 수 있습니다.")
      return
    }
    if (tk.width !== bagWidth || tk.height !== bagHeight) {
      showToast(
        `\u{2757} 무한 가방과 크기가 같은(${bagWidth}×${bagHeight}칸) 토큰만 등록할 수 있습니다. (선택 토큰: ${tk.width}×${tk.height}칸)`
      )
      return
    }

    const extractedMemo =
      tk.type === "roomMarker"
        ? typeof tk.text === "string"
          ? tk.text
          : tk.label || ""
        : typeof tk.memo === "string"
          ? tk.memo
          : tk.label || ""

    const nextTpl: InfiniteBagItemTemplate = {
      id: genInfiniteBagTemplateId(),
      imageUrl: tk.imageUrl || "",
      memo: extractedMemo
    }
    updateBagConfig("pool", [...cfg.templates, nextTpl])

    if (consumeSourceOnAdd) {
      try {
        await ccf.tokens.delete(tk.id)
      } catch (err) {
        console.warn("[MBH InfiniteBag] 원본 스크린 토큰 제거 실패:", err)
      }
    }
    showToast(`\u{1F392} 풀(Pool)에 토큰을 추가했습니다. (총 ${cfg.templates.length + 1}개)`)
  }

  const handleAddByNewImage = async () => {
    if (!onPickImage) return
    try {
      const url = await onPickImage()
      if (!url) return
      const nextTpl: InfiniteBagItemTemplate = {
        id: genInfiniteBagTemplateId(),
        imageUrl: url,
        memo: ""
      }
      updateBagConfig("pool", [...cfg.templates, nextTpl])
      showToast(`\u{1F392} 새 이미지를 풀(Pool)에 추가했습니다. (총 ${cfg.templates.length + 1}개)`)
    } catch {
      showToast("\u{2757} 이미지 선택기를 열지 못했습니다.")
    }
  }

  const handleChangeDeckCover = async (nextCover: string | null) => {
    if (!panelRef?.tokenId) return
    setBusyCover(true)
    try {
      await ccf.decks.update(panelRef.tokenId, {
        coverImageUrl: nextCover,
        updatedAt: Date.now()
      })
      setDeckCoverUrl(nextCover)
      onUpdateDraft((s) => ({
        ...s,
        parts: {
          ...s.parts,
          panel: {
            ...panelRef,
            lastImageUrl: nextCover || cfg.templates[0]?.imageUrl || undefined
          }
        },
        updatedAt: Date.now()
      }))
      showToast(
        nextCover
          ? "\u{1F392} 무한 가방 표지 이미지를 변경했습니다."
          : "\u{1F392} 무한 가방 표지를 코코포리아 기본 뒷면으로 변경했습니다."
      )
    } catch (err: any) {
      showToast(`\u{2757} 표지 변경 실패: ${err?.message || "오류"}`)
    } finally {
      setBusyCover(false)
    }
  }

  const totalMaintainedCards =
    cfg.mode === "single"
      ? cfg.templates.length > 0
        ? INFINITE_BAG_SINGLE_QUOTA
        : 0
      : cfg.templates.length

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      <SingleTokenHeaderBar
        struct={struct}
        liveToken={liveDeck}
        tokenRef={panelRef}
        fallbackTokenType="roomDeck"
        metaText={
          liveDeck
            ? `크기 ${bagWidth}×${bagHeight}칸 · ${cfg.outputType === "roomMarker" ? "마커 배출" : "스크린 배출"
            } · ${cfg.mode === "single"
              ? `단일 모드 (${INFINITE_BAG_SINGLE_QUOTA}장 고정)`
              : `풀 모드 (${cfg.templates.length}개 각 1장)`
            }`
            : `크기 ${bagWidth}×${bagHeight}칸 · 덱 미확인`
        }
        isSaving={isSaving}
        onRename={(nextName) =>
          onUpdateDraft((s) => ({ ...s, name: nextName, updatedAt: Date.now() }))
        }
        onSelectToken={
          liveDeck ? () => void onBulkManipulate([liveDeck], "select", true) : undefined
        }
        onSaveAsTemplate={() => void onSaveAsTemplate()}
        onUnlink={() => void onDeleteObject("unlink_only")}
      />

      {/* 1. 단일 모드 / 풀 모드 전환 카드 */}
      <div className="mb-st-card" style={{ borderColor: "rgba(245, 158, 11, 0.38)", gap: "8px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap"
          }}
        >
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#fbbf24" }}>
            {"\u{1F392}"} 가방 동작 모드
          </span>
          <span className="mb-st-badge" style={{ color: "#fde68a" }}>
            유지 매수: {totalMaintainedCards}장 · 기준 크기 {bagWidth}×{bagHeight}칸
          </span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => handleModeChange("single")}
            style={{
              textAlign: "left",
              padding: "9px 11px",
              borderRadius: "8px",
              cursor: isSaving ? "not-allowed" : "pointer",
              background:
                cfg.mode === "single" ? "rgba(245, 158, 11, 0.18)" : "rgba(15, 23, 42, 0.5)",
              border:
                cfg.mode === "single"
                  ? "1.5px solid #f59e0b"
                  : "1px solid rgba(255, 255, 255, 0.1)",
              color: "#f8fafc",
              display: "flex",
              flexDirection: "column",
              gap: "3px"
            }}
          >
            <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#fcd34d" }}>
              단일 모드 ({INFINITE_BAG_SINGLE_QUOTA}장 고정)
            </div>
            <div style={{ fontSize: "11px", color: "#cbd5e1", lineHeight: 1.4 }}>
              단일 토큰 {INFINITE_BAG_SINGLE_QUOTA}장을 항상 유지하며 1~10장 뽑을 때마다 즉시 리필합니다.
            </div>
          </button>

          <button
            type="button"
            disabled={isSaving}
            onClick={() => handleModeChange("pool")}
            style={{
              textAlign: "left",
              padding: "9px 11px",
              borderRadius: "8px",
              cursor: isSaving ? "not-allowed" : "pointer",
              background:
                cfg.mode === "pool" ? "rgba(245, 158, 11, 0.18)" : "rgba(15, 23, 42, 0.5)",
              border:
                cfg.mode === "pool"
                  ? "1.5px solid #f59e0b"
                  : "1px solid rgba(255, 255, 255, 0.1)",
              color: "#f8fafc",
              display: "flex",
              flexDirection: "column",
              gap: "3px"
            }}
          >
            <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#fcd34d" }}>
              풀(Pool) 모드 (각 1장 · 동일 비율)
            </div>
            <div style={{ fontSize: "11px", color: "#cbd5e1", lineHeight: 1.4 }}>
              크기가 같은 토큰 n개를 각 1장씩 유지하고 빠진 토큰만 즉시 보충합니다.
            </div>
          </button>
        </div>

        {/* 배출 토큰 종류 (스크린 패널 vs 마커 패널) */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            marginTop: "2px",
            paddingTop: "8px",
            borderTop: "1px solid rgba(255, 255, 255, 0.08)"
          }}
        >
          <span style={{ fontSize: "12px", fontWeight: 700, color: "#e2e8f0" }}>
            배출 토큰 형식 (가방에서 꺼낼 때 생성되는 토큰 종류)
          </span>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleOutputTypeChange("roomItem")}
              style={{
                textAlign: "left",
                padding: "8px 10px",
                borderRadius: "8px",
                cursor: isSaving ? "not-allowed" : "pointer",
                background:
                  cfg.outputType === "roomItem"
                    ? "rgba(167, 139, 250, 0.18)"
                    : "rgba(15, 23, 42, 0.5)",
                border:
                  cfg.outputType === "roomItem"
                    ? "1.5px solid #a78bfa"
                    : "1px solid rgba(255, 255, 255, 0.1)",
                color: "#f8fafc",
                display: "flex",
                flexDirection: "column",
                gap: "2px"
              }}
            >
              <div style={{ fontSize: "12px", fontWeight: 700, color: "#ddd6fe" }}>
                {"\u{1F5BC}\u{FE0F}"} 스크린 패널 (기본 덱)
              </div>
              <div style={{ fontSize: "10.5px", color: "#cbd5e1", lineHeight: 1.35 }}>
                카드를 뽑으면 일반 스크린 패널 상태로 배치됩니다.
              </div>
            </button>

            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleOutputTypeChange("roomMarker")}
              style={{
                textAlign: "left",
                padding: "8px 10px",
                borderRadius: "8px",
                cursor: isSaving ? "not-allowed" : "pointer",
                background:
                  cfg.outputType === "roomMarker"
                    ? "rgba(245, 158, 11, 0.18)"
                    : "rgba(15, 23, 42, 0.5)",
                border:
                  cfg.outputType === "roomMarker"
                    ? "1.5px solid #f59e0b"
                    : "1px solid rgba(255, 255, 255, 0.1)",
                color: "#f8fafc",
                display: "flex",
                flexDirection: "column",
                gap: "2px"
              }}
            >
              <div style={{ fontSize: "12px", fontWeight: 700, color: "#fcd34d" }}>
                {"\u{1F4CD}"} 마커 패널 (자동 변환)
              </div>
              <div style={{ fontSize: "10.5px", color: "#cbd5e1", lineHeight: 1.35 }}>
                뽑기(비공개 포함) 즉시 공개 마커 패널로 자동 변환합니다.
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* 2. 등록 토큰 목록 및 풀 추가 */}
      <div className="mb-st-card" style={{ gap: "8px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap"
          }}
        >
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
            {cfg.mode === "single"
              ? `원본 토큰 설정 (${INFINITE_BAG_SINGLE_QUOTA}장 자동 유지)`
              : `풀(Pool) 등록 토큰 목록 (${cfg.templates.length}종 · 각 1장 동일 비율)`}
          </span>
          {cfg.mode === "pool" && cfg.templates.length > 1 && (
            <span style={{ fontSize: "11px", color: "#94a3b8" }}>
              단일 모드로 돌아가면 #1 토큰만 남고 나머지는 제거됩니다.
            </span>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          {cfg.templates.map((tpl, idx) => (
            <div
              key={tpl.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "7px 9px",
                borderRadius: "7px",
                background:
                  idx === 0 ? "rgba(245, 158, 11, 0.08)" : "rgba(15, 23, 42, 0.48)",
                border:
                  idx === 0
                    ? "1px solid rgba(245, 158, 11, 0.3)"
                    : "1px solid rgba(255, 255, 255, 0.08)",
                minWidth: 0
              }}
            >
              <span
                className="mb-st-badge"
                style={{
                  color: idx === 0 ? "#fcd34d" : "#94a3b8",
                  flexShrink: 0
                }}
                title={idx === 0 ? "단일 모드 전환 시 유지되는 기준 토큰" : undefined}
              >
                #{idx + 1}
              </span>

              {tpl.imageUrl ? (
                <img
                  className="mb-st-thumb"
                  src={tpl.imageUrl}
                  alt=""
                  style={{
                    width: "36px",
                    height: "36px",
                    objectFit: "contain",
                    background: "rgba(15, 23, 42, 0.75)",
                    border: "1px solid rgba(255, 255, 255, 0.16)",
                    flexShrink: 0
                  }}
                />
              ) : (
                <div
                  style={{
                    width: "36px",
                    height: "36px",
                    borderRadius: "6px",
                    background: "rgba(15, 23, 42, 0.75)",
                    border: "1px dashed rgba(255, 255, 255, 0.2)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "10px",
                    color: "#64748b",
                    flexShrink: 0
                  }}
                >
                  없음
                </div>
              )}

              {onPickImage && (
                <button
                  type="button"
                  className="mb-st-btn"
                  style={{ padding: "4px 8px", fontSize: "11.5px", flexShrink: 0 }}
                  disabled={isSaving}
                  onClick={() => void handlePickTemplateImage(tpl.id)}
                >
                  이미지 변경
                </button>
              )}

              <input
                className="mb-st-input"
                style={{ flex: 1, minWidth: 0 }}
                disabled={isSaving}
                value={tpl.memo}
                onChange={(e) => handleUpdateTemplate(tpl.id, { memo: e.target.value })}
                placeholder="토큰 메모 (태그 포함 가능)"
              />

              {cfg.mode === "pool" && (
                <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
                  {cfg.templates.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="mb-st-btn"
                        style={{ padding: "3px 6px", fontSize: "11px" }}
                        disabled={isSaving || idx === 0}
                        title="위로 이동"
                        onClick={() => handleMoveTemplate(idx, -1)}
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        className="mb-st-btn"
                        style={{ padding: "3px 6px", fontSize: "11px" }}
                        disabled={isSaving || idx === cfg.templates.length - 1}
                        title="아래로 이동"
                        onClick={() => handleMoveTemplate(idx, 1)}
                      >
                        ▼
                      </button>
                      <button
                        type="button"
                        className="mb-st-btn mb-st-btn-danger"
                        style={{ padding: "3px 7px", fontSize: "11px" }}
                        disabled={isSaving}
                        onClick={() => handleRemoveTemplate(tpl.id)}
                      >
                        제거
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* 풀 모드 전용: 동일 크기 스크린 토큰 등록 바 */}
        {cfg.mode === "pool" && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "7px",
              marginTop: "4px",
              padding: "9px 10px",
              borderRadius: "8px",
              background: "rgba(15, 23, 42, 0.55)",
              border: "1px dashed rgba(245, 158, 11, 0.35)"
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
                flexWrap: "wrap"
              }}
            >
              <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#fde68a" }}>
                + 풀(Pool)에 토큰 추가 (동일 크기 {bagWidth}×{bagHeight}칸 스크린/마커 패널 전용)
              </span>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "5px",
                  fontSize: "11px",
                  color: "#cbd5e1",
                  cursor: "pointer"
                }}
              >
                <input
                  type="checkbox"
                  checked={consumeSourceOnAdd}
                  disabled={isSaving}
                  onChange={(e) => setConsumeSourceOnAdd(e.target.checked)}
                />
                <span>보드 토큰 등록 시 원본 보드 토큰 제거</span>
              </label>
            </div>

            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
              <select
                className="mb-st-select"
                style={{ flex: "1 1 200px", minWidth: 0 }}
                disabled={isSaving}
                value={selectedCandidateId}
                onChange={(e) => setSelectedCandidateId(e.target.value)}
              >
                <option value="">
                  -- 보드의 {bagWidth}×{bagHeight}칸 스크린/마커 토큰 선택 ({sameSizeBoardTokens.length}개) --
                </option>
                {sameSizeBoardTokens.map((tk) => (
                  <option key={tk.id} value={tk.id}>
                    {shortTokenOptionLabel(tk)}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className="mb-st-btn mb-st-btn-primary"
                disabled={isSaving || !selectedCandidateId}
                onClick={() => {
                  const found = sameSizeBoardTokens.find((t) => t.id === selectedCandidateId)
                  if (!found) return
                  setSelectedCandidateId("")
                  void handleRegisterFromBoardToken(found)
                }}
              >
                + 선택 토큰 등록
              </button>

              <button
                type="button"
                className="mb-st-btn mb-st-btn-pick"
                disabled={isSaving}
                onClick={() =>
                  onRequestBoardPick(
                    `무한 가방 풀에 등록할 ${bagWidth}×${bagHeight}칸 스크린/마커 토큰 클릭`,
                    (picked) => void handleRegisterFromBoardToken(picked)
                  )
                }
              >
                {"\u{1F3AF}"} 보드에서 클릭 등록
              </button>

              {onPickImage && (
                <button
                  type="button"
                  className="mb-st-btn"
                  disabled={isSaving}
                  onClick={() => void handleAddByNewImage()}
                >
                  {"\u{1F5BC}\u{FE0F}"} 이미지로 추가
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 3. 가방(덱) 표지 이미지 & 동작 안내 */}
      <div className="mb-st-card" style={{ gap: "8px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            {deckCoverUrl ? (
              <img
                className="mb-st-thumb"
                src={deckCoverUrl}
                alt=""
                style={{
                  width: "34px",
                  height: "34px",
                  objectFit: "contain",
                  background: "rgba(15, 23, 42, 0.75)",
                  border: "1px solid rgba(255, 255, 255, 0.16)"
                }}
              />
            ) : null}
            <div>
              <div style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1" }}>
                가방 표지 (덱 뒷면 이미지)
              </div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                {deckCoverUrl
                  ? "지정된 표지 이미지가 보드 위의 가방(덱) 외형으로 표시됩니다."
                  : "코코포리아 기본 카드 뒷면이 표시됩니다."}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
            {onPickImage && (
              <button
                type="button"
                className="mb-st-btn"
                disabled={isSaving || busyCover || !panelRef?.tokenId}
                onClick={async () => {
                  const picked = await onPickImage()
                  if (picked) await handleChangeDeckCover(picked)
                }}
              >
                표지 변경
              </button>
            )}
            {deckCoverUrl && (
              <button
                type="button"
                className="mb-st-btn"
                disabled={isSaving || busyCover || !panelRef?.tokenId}
                onClick={() => void handleChangeDeckCover(null)}
              >
                기본 뒷면
              </button>
            )}
          </div>
        </div>

        <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.45 }}>
          바닐라 조작으로 카드를 1~10장 뽑으면 빠진 토큰이 자동 리필되며(마커 배출 형식 선택 시 즉시 마커 패널로 변환), 외부 토큰을 이 덱에 넣으면 원래 매수로 복구하면서 투입된 토큰을 덱 위치로 즉시 배출(reject)합니다. 하단 <b>적용</b>을 누르면 변경된 구성이 덱에 반영됩니다.
        </div>
      </div>
    </div>
  )
}

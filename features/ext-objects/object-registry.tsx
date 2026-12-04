import React from "react"

import { EXTENSION_OBJECT_META_MAP } from "~utils/extension-objects"
import type { ExtensionObjectKind } from "~utils/types"

import { ContainerEditorPanel } from "./ContainerEditorPanel"
import { FloatingTextEditorPanel } from "./FloatingTextEditorPanel"
import { GroupEditorPanel } from "./GroupEditorPanel"
import { OverlayEditorPanel } from "./OverlayEditorPanel"
import { DeleteObjectFooterCard, type SpecializedObjectEditorProps } from "./shared-ui"

function UpcomingObjectPlaceholderPanel(props: SpecializedObjectEditorProps) {
  const meta =
    EXTENSION_OBJECT_META_MAP[props.struct.kind || "custom"] || EXTENSION_OBJECT_META_MAP.custom
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div className="mb-st-card">
        <div style={{ fontSize: "14px", fontWeight: 700, color: meta.color }}>
          {meta.icon} {props.struct.name} ({meta.label})
        </div>
        <div style={{ fontSize: "12px", color: "#94a3b8", lineHeight: 1.5 }}>
          이 확장 오브젝트 종류(<code>{meta.kind}</code>)의 전용 편집 화면 슬롯은 준비되어 있으며, 세부 동작 명세 지시 시 이곳에 연결됩니다.
        </div>
      </div>
      <DeleteObjectFooterCard
        objectLabel={meta.shortLabel}
        tokenCount={0}
        isSaving={props.isSaving}
        onUnlinkOnly={() => props.onDeleteObject("unlink_only")}
        onDeleteWithTokens={() => props.onDeleteObject("delete_tokens")}
      />
    </div>
  )
}

/**
 * 확장 오브젝트 종류(kind)별 전용 편집 패널 매핑 레지스트리.
 * - "custom"은 null을 반환하여 기존 범용 커스텀 스키마 파츠 편집기를 그대로 사용합니다.
 * - 추후 개별 오브젝트(ordered_deck, infinite_bag, subscriber, floating_text, overlay) 구현 시
 *   전용 패널 컴포넌트를 이곳에 한 줄 등록하면 즉시 활성화됩니다.
 */
export const SPECIALIZED_OBJECT_EDITORS: Partial<
  Record<ExtensionObjectKind, React.ComponentType<SpecializedObjectEditorProps>>
> = {
  group: GroupEditorPanel,
  container: ContainerEditorPanel,
  infinite_bag: UpcomingObjectPlaceholderPanel,
  ordered_deck: UpcomingObjectPlaceholderPanel,
  subscriber: UpcomingObjectPlaceholderPanel,
  floating_text: FloatingTextEditorPanel,
  overlay: OverlayEditorPanel
}

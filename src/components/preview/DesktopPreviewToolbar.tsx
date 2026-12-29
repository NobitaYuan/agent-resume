import { useState } from "react";
import { Copy, Eye, LayoutTemplate, PanelLeft, PencilLine, ScanLine } from "lucide-react";
import { toast } from "sonner";
import { DesktopCopyDialog } from "@/app/app/dashboard/resumes/DesktopCopyDialog";
import TemplateSheet from "@/components/shared/TemplateSheet";
import { Button } from "@/components/ui/button";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { flushDesktopResume } from "@/lib/desktopResumes";
import { cn } from "@/lib/utils";
import { useResumeStore } from "@/store/useResumeStore";
import styles from "./DesktopPreviewToolbar.module.css";

interface DesktopPreviewToolbarProps {
  sidePanelCollapsed: boolean;
  editPanelCollapsed: boolean;
  toggleSidePanel: () => void;
  toggleEditPanel: () => void;
  togglePreviewPanel: () => void;
}

export function DesktopPreviewToolbar({
  sidePanelCollapsed, editPanelCollapsed, toggleSidePanel, toggleEditPanel, togglePreviewPanel,
}: DesktopPreviewToolbarProps) {
  const zh = useLocale() === "zh";
  const t = useTranslations("previewDock");
  const id = useResumeStore(state => state.activeResumeId);
  const title = useResumeStore(state => state.activeResume?.title);
  const onePage = useResumeStore(state => !!state.activeResume?.globalSettings?.autoOnePage);
  const updateGlobalSettings = useResumeStore(state => state.updateGlobalSettings);
  const [copyId, setCopyId] = useState<string | null>(null);

  async function copyResume() {
    if (!id) return;
    try {
      await flushDesktopResume(id);
      if (id === useResumeStore.getState().activeResumeId) setCopyId(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("copyResume.error"));
    }
  }

  function toggleOnePage() {
    updateGlobalSettings({ autoOnePage: !onePage });
    toast.success(t(onePage ? "autoOnePage.disabled" : "autoOnePage.enabled"));
  }

  return (
    <>
      <div
        role="toolbar"
        aria-label={zh ? "简历工具栏" : "Resume toolbar"}
        className={cn(
          styles.toolbar,
          "sticky bottom-5 z-10 mb-4 flex shrink-0 items-center gap-0.5 rounded-2xl border bg-white/95 p-1.5 text-foreground shadow-lg backdrop-blur-sm dark:bg-card/95"
        )}
      >
        <TemplateSheet trigger={
          <Button variant="ghost" title={t("switchTemplate")} aria-label={zh ? "模板" : "Template"}>
            <LayoutTemplate /><span>{zh ? "模板" : "Template"}</span>
          </Button>
        } />
        <Button variant="ghost" title={t("autoOnePage.tooltip")} aria-label={zh ? "单页" : "Fit"}
          aria-pressed={onePage} onClick={toggleOnePage}>
          <ScanLine /><span>{zh ? "单页" : "Fit"}</span>
        </Button>
        <Button variant="ghost" title={t("copyResume.tooltip")} aria-label={zh ? "复制" : "Copy"}
          onClick={copyResume}>
          <Copy /><span>{zh ? "复制" : "Copy"}</span>
        </Button>
        <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
        <Button variant="ghost" title={t(sidePanelCollapsed ? "sidePanel.expand" : "sidePanel.collapse")}
          aria-label={zh ? "栏目" : "Sections"} aria-pressed={!sidePanelCollapsed} onClick={toggleSidePanel}>
          <PanelLeft /><span>{zh ? "栏目" : "Sections"}</span>
        </Button>
        <Button variant="ghost" title={t(editPanelCollapsed ? "editPanel.expand" : "editPanel.collapse")}
          aria-label={zh ? "编辑" : "Edit"} aria-pressed={!editPanelCollapsed} onClick={toggleEditPanel}>
          <PencilLine /><span>{zh ? "编辑" : "Edit"}</span>
        </Button>
        <Button variant="ghost" title={t("previewPanel.collapse")} aria-label={zh ? "预览" : "Preview"}
          aria-pressed onClick={togglePreviewPanel}>
          <Eye /><span>{zh ? "预览" : "Preview"}</span>
        </Button>
      </div>
      {copyId && copyId === id && (
        <DesktopCopyDialog
          open
          onOpenChange={open => { if (!open) setCopyId(null); }}
          bindingId={copyId}
          title={title ?? ""}
        />
      )}
    </>
  );
}

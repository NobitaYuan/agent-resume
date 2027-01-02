
import React, { useState, useEffect, useLayoutEffect, useCallback, useRef, memo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Eye, Edit2, Menu, PanelLeft, Minimize2 } from "lucide-react";
import { EditorHeader } from "@/components/editor/EditorHeader";
import { SidePanel } from "@/components/editor/SidePanel";
import { EditPanel } from "@/components/editor/EditPanel";
import { MaterialWorkspace } from "@/components/materials/MaterialWorkspace";
import PreviewPanel from "@/components/preview";
import PreviewDock from "@/components/preview/PreviewDock";
import { MobileWorkbench } from "@/components/mobile/MobileWorkbench";
import { PanelResizeHandle } from "react-resizable-panels";
import {
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import { useLocale } from "@/i18n/compat/client";
import { isDesktopApp } from "@/lib/desktop";
import { wantsAgentPanel, markPanelOpened } from "@/lib/desktopFirstTurn";
import { useResumeStore } from "@/store/useResumeStore";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const AgentPanel = React.lazy(() => import("@/components/agent/AgentPanel"));
const DOCK_AGENT_AT = 1280;

const LAYOUT_CONFIG = {
  DEFAULT: [20, 32, 48],
  SIDE_COLLAPSED: [50, 50],
  EDIT_FOCUSED: [20, 80],
  PREVIEW_FOCUSED: [20, 80],
};

const DragHandle = ({ label, disabled = false }: { label?: string; disabled?: boolean }) => {
  return (
    <PanelResizeHandle
      aria-label={label}
      disabled={disabled}
      className={cn(
        "group relative w-px cursor-col-resize items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-primary",
        disabled ? "hidden" : "flex"
      )}
    >
      {/* 垂直分割线 - 最底层 */}
      <div
        className={cn(
          "absolute inset-y-0 left-1/2 z-0 w-[1px] -translate-x-1/2 bg-border",
          "transition-colors duration-200",
          "group-hover:bg-primary/40 group-active:bg-primary/60 data-[resize-handle-state=drag]:bg-primary/60"
        )}
      />
      {/* 扩大拖拽区域热区 */}
      <div className="absolute inset-y-0 left-1/2 z-10 w-5 -translate-x-1/2 bg-transparent" />
      {/* 小椭圆胶囊 - 适当加宽 (w-2: 8px) 以便更加显眼 */}
      <div
        className={cn(
          "absolute top-1/2 left-1/2 z-20 h-7 w-2 -translate-x-1/2 -translate-y-1/2",
          "rounded-full border border-border/80 bg-white dark:bg-card shadow-sm", // 强制实体背景
          "transition-all duration-200",
          "group-hover:border-primary/50 group-hover:scale-110",
          "group-active:border-primary group-active:scale-105"
        )}
      />
    </PanelResizeHandle>
  );
};

// Keep the editor/preview split independent. Resizing it or hiding a column
// should not reset the Agent width or remount the conversation.
function WorkbenchLayout({ children, agentId, open, onClose }: React.PropsWithChildren<{
  agentId: string | null;
  open: boolean;
  onClose: () => void;
}>) {
  const locale = useLocale();
  const [width, setWidth] = useState(() => typeof window === "undefined" ? 0 : window.innerWidth);
  useEffect(() => {
    if (!agentId) return;
    const measure = () => setWidth(window.innerWidth);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [agentId]);

  const docked = width >= DOCK_AGENT_AT;
  const percent = (pixels: number) => pixels * 100 / (width - 1);
  return (
    <div className="relative hidden min-h-0 w-full flex-1 md:block">
      {agentId ? (
        <ResizablePanelGroup direction="horizontal" autoSaveId="agentresume-workbench" keyboardResizeBy={2}>
          <ResizablePanel id="workspace" order={1}>{children}</ResizablePanel>
          <DragHandle
            label={locale === "zh" ? "调整 Agent 对话宽度" : "Resize Agent chat"}
            disabled={!open || !docked}
          />
          <ResizablePanel
            id="agent-chat"
            order={2}
            defaultSize={docked ? Math.min(percent(448), Math.max(percent(352), 26)) : 26}
            minSize={docked ? percent(320) : 0}
            maxSize={docked ? Math.min(45, 100 - percent(800)) : 100}
            className={cn(
              !open && "hidden",
              !docked && "absolute inset-y-0 right-0 z-20 w-[368px] max-w-full border-l shadow-xl"
            )}
          >
            {open && (
              <React.Suspense fallback={null}>
                <AgentPanel key={agentId} id={agentId} onClose={onClose} />
              </React.Suspense>
            )}
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : children}
    </div>
  );
}

const LayoutControls = memo(
  ({
    sidePanelCollapsed,
    editPanelCollapsed,
    previewPanelCollapsed,
    toggleSidePanel,
    toggleEditPanel,
    togglePreviewPanel,
  }: {
    sidePanelCollapsed: boolean;
    editPanelCollapsed: boolean;
    previewPanelCollapsed: boolean;
    toggleSidePanel: () => void;
    toggleEditPanel: () => void;
    togglePreviewPanel: () => void;
  }) => (
    <div
      className={cn(
        "absolute bottom-6 left-1/2 -translate-x-1/2",
        "flex items-center gap-2 z-10 p-2 rounded-full",
        "flex items-center gap-2 z-10 p-2 rounded-full",
        "bg-background/80 border border-border",
        "backdrop-blur-sm shadow-lg"
      )}
    >
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={sidePanelCollapsed ? "secondary" : "ghost"}
              size="icon"
              className="h-9 w-9 rounded-full"
              onClick={toggleSidePanel}
            >
              <PanelLeft className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p className="text-xs">
              {sidePanelCollapsed ? "展开侧边栏" : "收起侧边栏"}
            </p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <div className={cn("h-5 w-px mx-1", "bg-border")} />

      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={editPanelCollapsed ? "secondary" : "ghost"}
              size="icon"
              className="h-9 w-9 rounded-full"
              onClick={toggleEditPanel}
            >
              {editPanelCollapsed ? (
                <Edit2 className="h-4 w-4" />
              ) : (
                <Minimize2 className="h-4 w-4" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p className="text-xs">
              {editPanelCollapsed ? "展开编辑面板" : "收起编辑面板"}
            </p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={previewPanelCollapsed ? "secondary" : "ghost"}
              size="icon"
              className="h-9 w-9 rounded-full"
              onClick={togglePreviewPanel}
            >
              {previewPanelCollapsed ? (
                <Eye className="h-4 w-4" />
              ) : (
                <Minimize2 className="h-4 w-4" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p className="text-xs">
              {previewPanelCollapsed ? "展开预览面板" : "收起预览面板"}
            </p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  )
);

LayoutControls.displayName = "LayoutControls";

export const runtime = "edge";

export default function Home() {
  const resumeId = useResumeStore(state => state.activeResumeId);
  const agentId = isDesktopApp() ? resumeId : null;
  const [agentOpen, setAgentOpen] = useState(() => !!agentId && (window.innerWidth >= DOCK_AGENT_AT || wantsAgentPanel(agentId)));
  useEffect(() => {
    if (agentId && wantsAgentPanel(agentId)) {
      setAgentOpen(true);
      markPanelOpened(agentId);
    }
  }, [agentId]);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [sidePanelCollapsed, setSidePanelCollapsed] = useState(false);
  const [editPanelCollapsed, setEditPanelCollapsed] = useState(false);
  const [previewPanelCollapsed, setPreviewPanelCollapsed] = useState(false);
  const [panelSizes, setPanelSizes] = useState<number[]>(LAYOUT_CONFIG.DEFAULT);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 768px)").matches
      : true
  );
  const mainRef = useRef<HTMLElement>(null);
  const pendingFocusRef = useRef<{
    kind: "input" | "tiptap";
    index: number;
    selectionStart: number | null;
    selectionEnd: number | null;
  } | null>(null);

  const resumeContentRef = React.useRef<HTMLDivElement>(null);

  const toggleSidePanel = useCallback(() => {
    setSidePanelCollapsed((prev) => !prev);
  }, []);

  const toggleEditPanel = useCallback(() => {
    setEditPanelCollapsed((prev) => !prev);
  }, []);

  const togglePreviewPanel = useCallback(() => {
    // The preview owns the layout controls on desktop. Keep an editor to return to.
    if (agentId && !previewPanelCollapsed) setEditPanelCollapsed(false);
    setPreviewPanelCollapsed((prev) => !prev);
  }, [agentId, previewPanelCollapsed]);

  const updateLayout = useCallback((sizes: number[]) => {
    setPanelSizes(sizes);
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 768px)");
    const syncViewportLayout = () => {
      const nextIsDesktop = mediaQuery.matches;
      setIsDesktop((prevIsDesktop) => {
        if (prevIsDesktop === nextIsDesktop) {
          return prevIsDesktop;
        }
        const mainEl = mainRef.current;
        const activeEl = document.activeElement as HTMLElement | null;
        if (mainEl && activeEl && mainEl.contains(activeEl)) {
          if (
            activeEl instanceof HTMLInputElement ||
            activeEl instanceof HTMLTextAreaElement
          ) {
            const inputs = Array.from(
              mainEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
                "input, textarea"
              )
            );
            const idx = inputs.indexOf(activeEl);
            if (idx >= 0) {
              pendingFocusRef.current = {
                kind: "input",
                index: idx,
                selectionStart: activeEl.selectionStart,
                selectionEnd: activeEl.selectionEnd,
              };
            }
          } else if (activeEl.matches('.tiptap[contenteditable="true"]')) {
            const editors = Array.from(
              mainEl.querySelectorAll<HTMLElement>(
                '.tiptap[contenteditable="true"]'
              )
            );
            const idx = editors.indexOf(activeEl);
            if (idx >= 0) {
              pendingFocusRef.current = {
                kind: "tiptap",
                index: idx,
                selectionStart: null,
                selectionEnd: null,
              };
            }
          }
        }
        return nextIsDesktop;
      });
    };

    syncViewportLayout();
    mediaQuery.addEventListener("change", syncViewportLayout);
    window.addEventListener("resize", syncViewportLayout);
    return () => {
      mediaQuery.removeEventListener("change", syncViewportLayout);
      window.removeEventListener("resize", syncViewportLayout);
    };
  }, []);

  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || !mainRef.current) return;
    pendingFocusRef.current = null;

    if (pending.kind === "input") {
      const inputs = Array.from(
        mainRef.current.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          "input, textarea"
        )
      );
      const target = inputs[pending.index];
      if (target) {
        target.focus({ preventScroll: true });
        if (
          pending.selectionStart !== null &&
          pending.selectionEnd !== null &&
          typeof target.setSelectionRange === "function"
        ) {
          try {
            target.setSelectionRange(
              pending.selectionStart,
              pending.selectionEnd
            );
          } catch {
            // Some input types do not support selection ranges
          }
        }
      }
    } else if (pending.kind === "tiptap") {
      const editors = Array.from(
        mainRef.current.querySelectorAll<HTMLElement>(
          '.tiptap[contenteditable="true"]'
        )
      );
      const target = editors[pending.index] || editors[0];
      target?.focus({ preventScroll: true });
    }
  }, [isDesktop]);

  useEffect(() => {
    // 如果预览面板已经收起，则不需要自动收起侧边栏，因为空间足够
    if (previewPanelCollapsed) return;

    // Respect manual sidebar choices until the workspace crosses its breakpoint.
    const workspace = workspaceRef.current;
    if (agentId && workspace) {
      let previous: boolean | undefined;
      const observer = new ResizeObserver(() => {
        const compact = workspace.clientWidth < 1440;
        if (previous !== compact) setSidePanelCollapsed(compact);
        previous = compact;
      });
      observer.observe(workspace);
      return () => observer.disconnect();
    }

    // 初始化检查屏幕宽度
    if (window.innerWidth < 1440) {
      setSidePanelCollapsed(true);
    }

    // 监听 resize
    const handleResize = () => {
      // 屏幕改变时，如果此时预览面板收起，也可以让侧边栏展开
      if (previewPanelCollapsed) return;

      if (window.innerWidth < 1440) {
        setSidePanelCollapsed(true);
      } else {
        setSidePanelCollapsed(false);
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [previewPanelCollapsed, agentId, isDesktop]);

  useEffect(() => {
    document.body.classList.add("workbench-body-lock");
    return () => {
      document.body.classList.remove("workbench-body-lock");
    };
  }, []);

  useEffect(() => {
    let newSizes = [];

    // 侧边栏尺寸
    newSizes.push(sidePanelCollapsed ? 0 : 20);

    // 编辑区尺寸
    if (editPanelCollapsed) {
      newSizes.push(0);
    } else {
      if (sidePanelCollapsed) {
        newSizes.push(36);
      } else {
        if (previewPanelCollapsed) {
          newSizes.push(80);
        } else {
          newSizes.push(32);
        }
      }
    }

    // 预览区尺寸
    if (previewPanelCollapsed) {
      newSizes.push(0);
    } else {
      if (editPanelCollapsed && sidePanelCollapsed) {
        newSizes.push(100);
      } else {
        if (editPanelCollapsed) {
          newSizes.push(80);
        } else {
          // 如果侧边栏收起且编辑区展开，预览区占64，编辑区占36
          if (sidePanelCollapsed) {
            newSizes.push(64);
          } else {
            newSizes.push(48);
          }
        }
      }
    }

    // 确保总和为 100
    const total = newSizes.reduce((a, b) => a + b, 0);
    if (total < 100) {
      const lastNonZeroIndex = newSizes
        .map((size, index) => ({ size, index }))
        .filter(({ size }) => size > 0)
        .pop()?.index;

      if (lastNonZeroIndex !== undefined) {
        newSizes[lastNonZeroIndex] += 100 - total;
      }
    }
    updateLayout([...newSizes]);
  }, [sidePanelCollapsed, editPanelCollapsed, previewPanelCollapsed]);

  return (
    <main
      ref={mainRef}
      className={cn(
        "flex h-screen h-[100dvh] w-full flex-col overflow-hidden",
        "bg-background text-foreground"
      )}
    >
      <EditorHeader
        agentOpen={agentOpen}
        onExpandPreview={agentId && isDesktop && previewPanelCollapsed ? togglePreviewPanel : undefined}
        onToggleAgent={agentId && isDesktop ? () => setAgentOpen(open => !open) : undefined}
      />
      {isDesktop ? (
        /* 桌面端布局 */
        <WorkbenchLayout agentId={agentId} open={agentOpen} onClose={() => setAgentOpen(false)}>
          <div
            ref={workspaceRef}
            className={agentId
              ? "relative h-full min-w-0"
              : cn("h-full transition-all duration-300", previewPanelCollapsed ? "w-[calc(100%-4rem)]" : "w-full")}
          >
            <ResizablePanelGroup
              key={panelSizes?.join("-")}
              direction="horizontal"
              className={cn(
                "h-full",
                "border border-border bg-background"
              )}
            >
              {/* 侧边栏面板 */}
              {!sidePanelCollapsed && (
                <>
                  <ResizablePanel
                    id="side-panel"
                    order={1}
                    defaultSize={panelSizes?.[0]}
                    className="bg-background"
                  >
                    <div className="h-full overflow-y-auto">
                      <SidePanel />
                    </div>
                  </ResizablePanel>
                  <DragHandle />
                </>
              )}

              {/* 编辑面板 */}
              {!editPanelCollapsed && (
                <>
                  <ResizablePanel
                    id="edit-panel"
                    order={2}
                    defaultSize={panelSizes?.[1]}
                    className="bg-background"
                  >
                    {agentId ? (
                      <MaterialWorkspace key={agentId} id={agentId} openChat={() => setAgentOpen(true)}>
                        <EditPanel />
                      </MaterialWorkspace>
                    ) : <div className="h-full"><EditPanel /></div>}
                  </ResizablePanel>
                  <DragHandle disabled={!!agentId && previewPanelCollapsed} />
                </>
              )}
              {/* 预览面板 - 使用 CSS 隐藏而非条件渲染，确保导出时 #resume-preview 始终在 DOM 中 */}
              <ResizablePanel
                id="preview-panel"
                order={3}
                minSize={agentId && !previewPanelCollapsed ? 32 : 0}
                collapsible={false}
                defaultSize={panelSizes?.[2]}
                className={cn(
                  "bg-gray-100 dark:bg-background",
                  previewPanelCollapsed && "hidden"
                )}
              >
                {/* Reserve the scrollbar before fitting the paper. Otherwise a near-fit
                    page can alternate between needing a scrollbar and fitting without it. */}
                <div
                  className="h-full overflow-y-auto"
                  data-preview-scroll-container="true"
                  style={agentId ? { scrollbarGutter: "stable" } : undefined}
                >
                  <PreviewPanel
                    sidePanelCollapsed={sidePanelCollapsed}
                    editPanelCollapsed={editPanelCollapsed}
                    previewPanelCollapsed={previewPanelCollapsed}
                    toggleSidePanel={toggleSidePanel}
                    toggleEditPanel={toggleEditPanel}
                    togglePreviewPanel={togglePreviewPanel}
                  />
                </div>
              </ResizablePanel>
            </ResizablePanelGroup>
            {!isDesktopApp() && (
              <PreviewDock
                sidePanelCollapsed={sidePanelCollapsed}
                editPanelCollapsed={editPanelCollapsed}
                previewPanelCollapsed={previewPanelCollapsed}
                toggleSidePanel={toggleSidePanel}
                toggleEditPanel={toggleEditPanel}
                togglePreviewPanel={togglePreviewPanel}
                resumeContentRef={resumeContentRef}
              />
            )}
          </div>
        </WorkbenchLayout>
      ) : (
        /* 移动端布局 */
        <div className="min-h-0 flex-1 md:hidden">
          <MobileWorkbench />
        </div>
      )}
    </main>
  );
}

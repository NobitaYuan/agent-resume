import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { History, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { DEFAULT_TEMPLATES } from "@/config";
import { useLocale } from "@/i18n/compat/client";
import {
  flushDesktopResume, getVersion, listVersions, restoreVersion, useDesktopResumes,
  type Binding, type VersionInfo,
} from "@/lib/desktopResumes";
import { cn } from "@/lib/utils";
import { useAutoOnePage } from "@/hooks/useAutoOnePage";
import type { ResumeData } from "@/types/resume";
import { normalizeFontFamily } from "@/utils/fonts";
import { getPageContentHeight, RESUME_LAYOUT_CSS } from "@/utils/resumeLayout";
import ResumeTemplateComponent from "@/components/templates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const sources: Record<VersionInfo["source"], [string, string]> = {
  created: ["创建简历", "Created"], opened: ["首次打开", "Opened"],
  imported: ["导入简历", "Imported"], copied: ["复制简历", "Duplicated"],
  manual: ["手动编辑", "Manual edit"], external: ["外部修改", "External edit"],
  restored: ["恢复历史", "Restored"], recovered: ["重新打开时发现修改", "Changes found on reopen"],
  migrated: ["迁移旧简历", "Migrated"],
  agent: ["Agent 提交", "Agent edit"],
};

const sections: Record<string, [string, string]> = {
  title: ["简历名称", "Title"], basic: ["基本信息", "Personal info"], education: ["教育经历", "Education"],
  experience: ["工作经历", "Experience"], projects: ["项目经历", "Projects"], skillContent: ["专业技能", "Skills"],
  publications: ["论文发表", "Publications"], certificates: ["证书作品", "Certificates"],
  selfEvaluationContent: ["自我评价", "Summary"], customData: ["自定义栏目", "Custom sections"],
  globalSettings: ["样式", "Styling"], templateId: ["模板", "Template"], menuSections: ["栏目设置", "Sections"],
};

// Use the same template, font and layout measurements as the live preview.
// Keep this subtree inert: template sections normally switch the editor tab on click.
function VersionPreview({ data }: { data: ResumeData }) {
  const area = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const pagePadding = data.globalSettings?.pagePadding || 0;
  const { scaleFactor, pageCount } = useAutoOnePage({
    contentRef, pagePadding, enabled: !!data.globalSettings?.autoOnePage,
  });
  const template = DEFAULT_TEMPLATES.find(entry => entry.id === data.templateId) ?? DEFAULT_TEMPLATES[0];

  useLayoutEffect(() => {
    const element = area.current!;
    contentRef.current!.inert = true;
    const observer = new ResizeObserver(([entry]) => {
      setZoom(Math.min(1, entry.contentRect.width / (210 * 96 / 25.4)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={area} tabIndex={0} className="min-w-0 overflow-auto bg-muted/70 p-5" data-history-preview>
      <div ref={contentRef} data-resume-document data-page-count={pageCount}
        className="relative mx-auto min-h-[297mm] w-[210mm] bg-white text-black shadow-md"
        style={{ padding: pagePadding, fontFamily: normalizeFontFamily(data.globalSettings?.fontFamily), zoom }}>
        <style>{RESUME_LAYOUT_CSS}</style>
        <div data-resume-content style={{ width: "100%", display: "flow-root", zoom: scaleFactor }}>
          <ResumeTemplateComponent data={data} template={template} />
        </div>
        {Array.from({ length: Math.min(pageCount - 1, 20) }, (_, index) => (
          <div key={index} className="page-break-line absolute inset-x-0 border-t border-dashed border-red-400"
            style={{ top: pagePadding + (index + 1) * getPageContentHeight(pagePadding) }} />
        ))}
      </div>
    </div>
  );
}

type HistoryProps = {
  id: string;
  status: Binding["status"];
  unsaved: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function ResumeHistoryDialog({ id, status, unsaved, onClose, onCloseAutoFocus }: HistoryProps) {
  const zh = useLocale() === "zh";
  const language = zh ? 0 : 1;
  const revision = useDesktopResumes(state => state.bindings[id]?.revision);
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [selected, setSelected] = useState<number>();
  const [preview, setPreview] = useState<{ version: number; data: ResumeData }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const available = versions.some(item => item.version === selected);
  const snapshot = available && preview?.version === selected ? preview?.data : undefined;
  const current = status === "ok" && !unsaved && selected === versions[0]?.version;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const load = async () => {
      // Include the current edit, but don't retry a failed save merely because
      // the user opened history or an external update arrived.
      if (useDesktopResumes.getState().saves[id]?.state === "saving") {
        await flushDesktopResume(id).catch(() => {});
      }
      const items = await listVersions(id);
      if (!active) return;
      setVersions(items);
      // A newly added version must not switch the preview or restore target.
      setSelected(previous => previous ?? items[0]?.version);
    };
    void load().catch(reason => {
      if (active) setError(reason.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [id, refresh, revision]);

  useEffect(() => {
    if (selected === undefined) return;
    let active = true;
    void getVersion(id, selected).then(value => {
      if (active) setPreview({ version: selected, data: value });
    }).catch(reason => {
      if (active) setError(reason.message);
    });
    return () => { active = false; };
  }, [id, selected]);

  async function restore() {
    if (!snapshot || selected === undefined || restoring) return;
    setRestoring(true);
    try {
      if (await restoreVersion(id, selected)) onClose();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : (zh ? "恢复失败" : "Restore failed"));
    } finally {
      setRestoring(false);
    }
  }

  const date = new Intl.DateTimeFormat(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "medium" });
  return (
    <Dialog open onOpenChange={open => { if (!open && !restoring) onClose(); }}>
      <DialogContent hideClose={restoring} onCloseAutoFocus={onCloseAutoFocus}
        className="h-[88vh] w-[94vw] max-w-6xl grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle className="flex items-center gap-2">
            <History className="size-5" />{zh ? "历史版本" : "Version history"}
          </DialogTitle>
          <DialogDescription>
            {zh ? "保留最近 30 个有效版本。选择版本可预览当时的简历。" : "The latest 30 valid versions are kept. Select a version to preview it."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 grid-cols-[15rem_minmax(0,1fr)]">
          <div className="overflow-auto border-r p-2" data-history-versions>
            {versions.map(item => (
              <button key={item.version} type="button" aria-pressed={selected === item.version}
                disabled={restoring} className={cn(
                  "flex w-full flex-col gap-1 rounded-lg border border-transparent px-3 py-3 text-left text-xs hover:bg-muted",
                  selected === item.version && "border-border bg-muted"
                )}
                onClick={() => {
                  if (selected === item.version) return;
                  setPreview(undefined);
                  setError("");
                  setSelected(item.version);
                }}>
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="text-sm font-medium">{sources[item.source][language]}</span>
                  <span className="font-mono text-muted-foreground">v{item.version}</span>
                </span>
                <time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))}</time>
                <span className="break-all leading-5 text-muted-foreground">
                  {item.changed.length
                    ? item.changed.map(field => sections[field]?.[language] ?? field).join(zh ? "、" : ", ")
                    : zh ? "完整简历" : "Full resume"}
                </span>
              </button>
            ))}
          </div>
          {snapshot ? <VersionPreview key={selected} data={snapshot} /> : (
            <div className="grid place-items-center bg-muted/70 p-8 text-sm text-muted-foreground">
              {error ? <p className="break-words" role="alert">{error}</p>
                : loading || available ? <Loader2 className="size-5 animate-spin" />
                : versions.length > 0 ? (zh ? "此版本已过期，请重新选择。" : "This version has expired. Select another version.")
                : zh ? "暂无历史版本" : "No versions yet"}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 border-t px-5 py-3">
          <Button variant="ghost" size="sm" disabled={restoring || loading} onClick={() => {
            setSelected(undefined);
            setPreview(undefined);
            setRefresh(value => value + 1);
          }}>
            <RefreshCw />{zh ? "刷新" : "Refresh"}
          </Button>
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            {status === "missing" ? (zh ? "请先重新定位文件夹。" : "Locate the folder before restoring.")
              : snapshot && `v${selected} · ${snapshot.title}`}
          </span>
          <Button disabled={!snapshot || restoring || loading || current || status === "missing"} onClick={() => setConfirm(true)}>
            {restoring ? <Loader2 className="animate-spin" /> : <RotateCcw />}
            {zh ? "恢复此版本" : "Restore this version"}
          </Button>
        </div>
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{zh ? `恢复到版本 v${selected}？` : `Restore version v${selected}?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {zh ? "将用此版本替换 resume.json，并记录一个新版本。素材文件保持不变。"
                  : "This replaces resume.json and creates a new version. Other files stay unchanged."}
                {status === "damaged" && (zh ? "当前损坏或缺失的文件会被替换。" : " The damaged or missing file will be replaced.")}
                {unsaved && (zh ? "尚未保存的输入将丢失。" : " Unsaved edits will be lost.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
              <AlertDialogAction disabled={!snapshot || loading || restoring || status === "missing"} onClick={restore}>
                {zh ? "确认恢复" : "Restore"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

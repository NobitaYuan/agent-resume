import { useState } from "react";
import { Check, ChevronDown, History, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useLocale } from "@/i18n/compat/client";
import { cn } from "@/lib/utils";
import {
  discardDesktopChanges,
  relocateDesktopResume,
  retryDesktopResume,
  useDesktopResumes,
} from "@/lib/desktopResumes";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ResumeHistoryDialog } from "./ResumeHistoryDialog";

export function DesktopFileActions({ id }: { id: string }) {
  const zh = useLocale() === "zh";
  const { bindings, saves } = useDesktopResumes();
  const binding = bindings[id];
  const save = saves[id];
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  if (!binding) return null;

  const failed = save?.state === "failed";
  const saving = save?.state === "saving";
  const warning = failed || binding.status !== "ok";
  const status = {
    ok: zh ? "已保存" : "Saved",
    missing: zh ? "找不到文件夹" : "Folder missing",
    damaged: zh ? "简历文件损坏或丢失" : "File damaged or missing",
    unavailable: zh ? "无法读取文件" : "File unavailable",
    "history-error": zh ? "已写入，历史异常" : "Saved, history unavailable",
  };
  const label = failed ? (zh ? "保存失败" : "Save failed")
    : saving ? (zh ? "正在保存" : "Saving") : status[binding.status];
  const Icon = busy || saving ? Loader2 : warning ? TriangleAlert : Check;

  async function run(action: (bindingId: string) => Promise<void>) {
    setBusy(true);
    try {
      await action(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (zh ? "操作失败" : "Operation failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-3 flex min-w-0 flex-1 items-center justify-between gap-2">
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className={cn(
            "h-8 min-w-0 gap-1.5 px-2 text-xs text-muted-foreground",
            warning && "bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-400"
          )}>
            <Icon className={cn((busy || saving) && "animate-spin", !warning && !saving && !busy && "text-emerald-600")} />
            <span role="status" className="truncate">{label}</span>
            <ChevronDown className="opacity-60" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={8} className="w-80 space-y-3">
          <div>
            <p className="text-sm font-medium">{binding.status === "ok" ? label : status[binding.status]}</p>
            <p className="mt-1 break-all text-xs text-muted-foreground">{binding.directory}</p>
          </div>
          {warning && <p className="break-words text-sm" role="alert">
            {save?.error || binding.error || (zh ? "请检查文件后重试。" : "Check the file and retry.")}
          </p>}
          {binding.status === "damaged" && (
            <p className="text-xs text-muted-foreground">
              {zh ? "应用未改写磁盘文件。可修复后重试，或从历史版本恢复。"
                : "No changes were written to disk. Repair the file and retry, or restore a version."}
            </p>
          )}
          {warning && <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || saving} onClick={() => run(retryDesktopResume)}>
              <RefreshCw />{zh ? "重试" : "Retry"}
            </Button>
            {(binding.status === "missing" || binding.status === "unavailable") && (
              <Button variant="outline" size="sm" disabled={busy || saving} onClick={() => run(relocateDesktopResume)}>
                {zh ? "重新定位" : "Locate folder"}
              </Button>
            )}
            {failed && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDiscard(true)}>
                {zh ? "丢弃未保存的修改" : "Discard unsaved edits"}
              </Button>
            )}
          </div>}
        </PopoverContent>
      </Popover>
      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{zh ? "丢弃未保存的修改？" : "Discard unsaved edits?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {zh ? "编辑器将重新载入最近有效的内容。未保存的输入将会丢失，磁盘文件保持不变。"
                : "The editor will reload the last valid content. Unsaved input will be lost. The file on disk will stay unchanged."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
            <AlertDialogAction onClick={() => run(discardDesktopChanges)}>
              {zh ? "确认丢弃" : "Discard"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Button variant="ghost" size="sm" className="h-8" onClick={() => setHistoryOpen(true)}>
        <History />{zh ? "历史版本" : "Version history"}
      </Button>
      {historyOpen && (
        <ResumeHistoryDialog id={id} unsaved={failed} status={binding.status} onClose={() => setHistoryOpen(false)} />
      )}
    </div>
  );
}

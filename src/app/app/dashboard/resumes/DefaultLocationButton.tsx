import { useState } from "react";
import { FolderOpen, RotateCcw, Settings } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { chooseDirectory, saveDefaultLocation, useDesktopResumes, type DirectoryChoice } from "@/lib/desktopResumes";
import { useDesktopAction } from "./useDesktopAction";

export function DefaultLocationButton() {
  const zh = useLocale() === "zh";
  const t = useTranslations("common");
  const current = useDesktopResumes(state => state.defaultLocation);
  const [open, setOpen] = useState(false);
  // undefined keeps the saved setting. Only an explicit reset sends null.
  const [draft, setDraft] = useState<DirectoryChoice | null>();
  const { busy, run } = useDesktopAction();
  if (!current) return null;

  const label = zh ? "默认保存位置" : "Default save location";
  const directory = draft === null ? current.systemDirectory : draft?.directory ?? current.directory;
  const canReset = draft === undefined ? current.custom : draft !== null;

  function choose() {
    void run(async () => {
      const choice = await chooseDirectory("default");
      if (choice) setDraft(choice);
    });
  }

  function save() {
    if (draft === undefined) return;
    void run(async () => {
      await saveDefaultLocation(draft);
      setOpen(false);
      toast.success(zh ? "已更新默认保存位置" : "Default save location updated");
    });
  }

  return (
    <Dialog open={open} onOpenChange={next => {
      if (busy) return;
      if (next) setDraft(undefined);
      setOpen(next);
    }}>
      <DialogTrigger asChild>
        <Button variant="outline" size="icon" title={label} aria-label={label}>
          <Settings className="!size-[18px]" />
        </Button>
      </DialogTrigger>
      <DialogContent hideClose={busy} className="max-w-lg gap-6">
        <DialogHeader className="space-y-3">
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {zh ? "新建、导入或复制简历时，会在此位置创建以简历命名的文件夹。已有简历不会移动。" :
              "New, imported and duplicated resumes get their own named folders here. Existing resumes stay where they are."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-input px-3 py-2.5">
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
            <span className="max-h-28 select-text overflow-y-auto break-all text-sm" dir="ltr">{directory}</span>
          </div>
          <Button variant="outline" disabled={busy} onClick={choose}>
            {zh ? "选择文件夹" : "Choose folder"}
          </Button>
        </div>
        <DialogFooter className="sm:items-center">
          <Button className="mr-auto px-0 text-muted-foreground" variant="link" disabled={busy || !canReset}
            title={current.systemDirectory} onClick={() => setDraft(current.custom ? null : undefined)}>
            <RotateCcw />{zh ? "恢复默认" : "Restore default"}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t("cancel")}</Button>
          <Button disabled={busy || draft === undefined} onClick={save}>{zh ? "保存" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

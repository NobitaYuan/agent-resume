import { useState } from "react";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { duplicateDesktopResume } from "@/lib/desktopResumes";
import { useDesktopAction } from "./useDesktopAction";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bindingId: string;
  title: string;
}

export function DesktopCopyDialog({ open, onOpenChange, bindingId, title }: Props) {
  const zh = useLocale() === "zh";
  const t = useTranslations("common");
  const [materials, setMaterials] = useState(false);
  const { busy, run, edit } = useDesktopAction();

  function close() {
    setMaterials(false);
    onOpenChange(false);
  }

  function copy() {
    void run(async () => {
      const id = await duplicateDesktopResume(bindingId, materials);
      if (!id) return;
      close();
      await edit(id);
    });
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !busy) close(); }}>
      <DialogContent hideClose={busy}>
        <DialogHeader>
          <DialogTitle className="break-words pr-6">{zh ? "复制简历" : "Duplicate resume"}</DialogTitle>
          <DialogDescription className="break-words">
            {zh ? `「${title}」的副本将保存到默认位置的新目录中，独立记录历史，不复制对话。`
              : `A copy of “${title}” will have its own folder and history in the default location. Chats are excluded.`}
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 text-sm">
          <input className="size-4 accent-primary" type="checkbox" checked={materials} disabled={busy}
            onChange={event => setMaterials(event.target.checked)} />
          {zh ? "同时复制目录中的素材" : "Include files from the resume folder"}
        </label>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>{t("cancel")}</Button>
          <Button disabled={busy} onClick={copy}>
            {busy ? (zh ? "正在复制…" : "Copying…") : (zh ? "创建副本" : "Create copy")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

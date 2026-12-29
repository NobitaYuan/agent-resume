import { useState } from "react";
import { Copy, Edit2, FolderOpen, FolderSearch, MoreHorizontal, Pencil, Unlink } from "lucide-react";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  relocateDesktopResume, removeDesktopResume, renameDesktopResume, revealDirectory, type Binding,
} from "@/lib/desktopResumes";
import { DesktopCopyDialog } from "./DesktopCopyDialog";
import { useDesktopAction } from "./useDesktopAction";

type Props = {
  binding: Binding;
  title: string;
  opening: boolean;
  onEdit: () => void;
};

export function DesktopCardActions({ binding, title, opening, onEdit }: Props) {
  const { bindingId, directory, status } = binding;
  const zh = useLocale() === "zh";
  const t = useTranslations("common");
  const [dialog, setDialog] = useState<"rename" | "copy" | "remove" | null>(null);
  const [name, setName] = useState("");
  const { busy, run } = useDesktopAction();
  const disabled = busy || opening;
  const writable = status === "ok" || status === "history-error";
  const missing = status === "missing" || status === "unavailable";
  const remove = zh ? "从列表移除" : "Remove from list";
  const rename = zh ? "重命名" : "Rename";
  const relocate = zh ? "重新定位" : "Relocate";
  const more = zh ? "更多操作" : "More actions";
  const titleLabel = zh ? "简历名称" : "Resume name";
  const renaming = dialog === "rename";

  function confirm() {
    void run(async () => {
      if (renaming) await renameDesktopResume(bindingId, name.trim());
      else if (dialog === "remove") await removeDesktopResume(bindingId);
      setDialog(null);
    });
  }

  return (
    <div className="flex h-11 w-full items-center divide-x divide-border/60">
      <Button variant="ghost" className="h-full min-w-0 flex-1 rounded-none px-2" disabled={disabled} onClick={onEdit}>
        <Edit2 />{writable ? t("edit") : (zh ? "查看" : "View")}
      </Button>
      {missing ? (
        <Button variant="ghost" className="h-full flex-1 rounded-none px-2" disabled={disabled}
          onClick={() => run(() => relocateDesktopResume(bindingId))}>
          <FolderSearch />{relocate}
        </Button>
      ) : (
        <Button variant="ghost" className="h-full flex-1 rounded-none px-2" disabled={disabled || !writable}
          onClick={() => setDialog("copy")}>
          <Copy />{t("copy")}
        </Button>
      )}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" disabled={disabled} className="h-full rounded-none"
            aria-label={more} title={more}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem disabled={!writable} onSelect={() => { setName(title); setDialog("rename"); }}>
            <Pencil className="mr-2 size-4" />{rename}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => run(() => revealDirectory(bindingId))}>
            <FolderOpen className="mr-2 size-4" />{zh ? "查看所在目录" : "Show in folder"}
          </DropdownMenuItem>
          {!missing && !writable && (
            <DropdownMenuItem onSelect={() => run(() => relocateDesktopResume(bindingId))}>
              <FolderSearch className="mr-2 size-4" />{relocate}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialog("remove")} className="text-destructive focus:text-destructive">
            <Unlink className="mr-2 size-4" />{remove}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "copy" && (
        <DesktopCopyDialog open bindingId={bindingId} title={title} onOpenChange={() => setDialog(null)} />
      )}
      <Dialog open={renaming || dialog === "remove"} onOpenChange={open => { if (!open && !busy) setDialog(null); }}>
        <DialogContent hideClose={busy}>
          <DialogHeader>
            <DialogTitle>{renaming ? rename : remove}</DialogTitle>
            <DialogDescription className="break-words">
              {renaming
                ? (zh ? "修改简历名称会保留原文件夹及文件名。" : "The folder and filename will stay the same.")
                : (zh ? `确定移除「${title}」？只解除关联，磁盘上的 resume.json 和所有素材都会保留。`
                  : `Remove “${title}” from this list? The resume.json file and all materials will stay on disk.`)}
            </DialogDescription>
          </DialogHeader>
          <p className="break-all rounded-md bg-muted p-3 text-sm text-muted-foreground">{directory}</p>
          <form className="grid gap-4" onSubmit={event => { event.preventDefault(); confirm(); }}>
            {renaming && (
              <Input aria-label={titleLabel} value={name} onChange={event => setName(event.target.value)}
                disabled={busy} required autoFocus onFocus={event => event.currentTarget.select()} />
            )}
            <DialogFooter>
              <Button type="button" disabled={busy} variant="outline" onClick={() => setDialog(null)}>
                {t("cancel")}
              </Button>
              <Button type="submit" variant={renaming ? "default" : "destructive"}
                disabled={busy || (renaming && (!name.trim() || name.trim() === title))}>
                {renaming ? t("confirm") : remove}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { useState } from "react";
import { ClipboardCopy, Copy, Edit2, FolderOpen, FolderSearch, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  copyDirectoryPath, relocateDesktopResume, removeDesktopResume, renameDesktopResume, revealDirectory, type Binding,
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
  const [trashDirectory, setTrashDirectory] = useState<string>();
  const { busy, run } = useDesktopAction();
  const disabled = busy || opening;
  const writable = status === "ok" || status === "history-error";
  const missing = status === "missing" || status === "unavailable";
  const trash = !missing && trashDirectory === directory;
  const remove = t("delete");
  const rename = zh ? "重命名" : "Rename";
  const relocate = zh ? "重新定位" : "Relocate";
  const more = zh ? "更多操作" : "More actions";
  const titleLabel = zh ? "简历名称" : "Resume name";
  const renaming = dialog === "rename";
  const renameDescription = binding.managed === null
    ? (zh ? "首次改名时，可选择是否同步修改旧版文件夹名。" : "The first time you rename this older resume, you can choose whether to also rename its folder.")
    : binding.managed
      ? (zh ? "保存后，简历所在的文件夹也会同步改名。" : "The resume folder will be renamed to match.")
      : (zh ? "只修改简历名称，原文件夹及文件名保持不变。" : "Only the resume name will change. The folder and filename will stay the same.");
  const deleteDescription = trash
    ? (zh ? `确定删除「${title}」？下方文件夹中的所有文件和子文件夹都会移至回收站，包括与简历无关的文件。`
      : `Delete “${title}”? The entire folder below will move to the trash, including all subfolders and unrelated files.`)
    : (zh ? `确定删除「${title}」？默认只解除关联，磁盘上的 resume.json 和所有素材都会保留。`
      : `Delete “${title}”? By default, this removes the card and keeps resume.json and all materials on disk.`);

  async function copyPath() {
    try {
      await copyDirectoryPath(bindingId);
      toast.success(zh ? "已复制文件夹路径" : "Folder path copied");
    } catch {
      toast.error(zh ? "复制失败，请手动复制路径。" : "Could not copy the path. Copy it manually.", {
        description: <span className="select-text break-all">{directory}</span>,
      });
    }
  }

  function confirm() {
    void run(async () => {
      if (renaming) {
        if (!await renameDesktopResume(bindingId, name.trim())) return;
      } else if (dialog === "remove") {
        await removeDesktopResume(bindingId, trash ? directory : undefined);
      }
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
          <DropdownMenuItem disabled={missing} onSelect={() => run(() => revealDirectory(bindingId))}>
            <FolderOpen className="mr-2 size-4" />{zh ? "查看所在目录" : "Show in folder"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={copyPath}>
            <ClipboardCopy className="mr-2 size-4" />{zh ? "复制路径" : "Copy path"}
          </DropdownMenuItem>
          {!missing && !writable && (
            <DropdownMenuItem onSelect={() => run(() => relocateDesktopResume(bindingId))}>
              <FolderSearch className="mr-2 size-4" />{relocate}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => { setTrashDirectory(undefined); setDialog("remove"); }}
            className="text-destructive focus:text-destructive">
            <Trash2 className="mr-2 size-4" />{remove}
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
            <DialogDescription className="break-words" aria-live="polite">
              {renaming ? renameDescription : deleteDescription}
            </DialogDescription>
          </DialogHeader>
          <p className="max-h-32 select-text overflow-y-auto break-all rounded-md border bg-black/[0.035] p-3 text-sm text-foreground dark:bg-white/10">{directory}</p>
          <form className="grid gap-4" onSubmit={event => { event.preventDefault(); confirm(); }}>
            {renaming && (
              <Input aria-label={titleLabel} value={name} onChange={event => setName(event.target.value)}
                disabled={busy} required autoFocus onFocus={event => event.currentTarget.select()} />
            )}
            {dialog === "remove" && (
              <div className="space-y-1">
                <label className="flex items-start gap-2 text-sm has-[:disabled]:text-muted-foreground">
                  <input className="mt-0.5 size-4 shrink-0 accent-destructive" type="checkbox"
                    checked={trash} disabled={busy || missing}
                    onChange={event => setTrashDirectory(event.target.checked ? directory : undefined)} />
                  {zh ? "同时将整个文件夹及其中的所有素材移至回收站" : "Also move the entire folder and its contents to the trash"}
                </label>
                {missing && (
                  <p className="pl-6 text-xs text-muted-foreground">
                    {zh ? "无法访问此文件夹，目前只能解除关联。" : "The folder is unavailable. Only the card can be removed."}
                  </p>
                )}
              </div>
            )}
            <DialogFooter>
              <Button type="button" disabled={busy} variant="outline" onClick={() => setDialog(null)}>
                {t("cancel")}
              </Button>
              <Button type="submit" variant={renaming ? "default" : "destructive"}
                disabled={busy || (renaming && (!name.trim() || name.trim() === title))}>
                {renaming ? t("confirm") : trash ? (zh ? "移至回收站" : "Move to trash") : remove}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

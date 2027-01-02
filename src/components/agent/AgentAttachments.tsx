import { useState, type DragEvent } from "react";
import { FilePlus2, FolderPlus, Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DesktopChat } from "@/lib/desktopAgent";
import { hasMaterialDrag, readMaterialDrag } from "@/lib/desktopMaterials";

interface Props { zh: boolean; chat: DesktopChat }

export function useAttachmentDrop(id: string, chat: DesktopChat) {
  const [over, setOver] = useState(false);
  const accepts = (event: DragEvent) =>
    hasMaterialDrag(event.dataTransfer) || event.dataTransfer.types.includes("Files");
  const available = !!chat.state && !chat.switching && !chat.adding;
  return {
    over,
    handlers: {
      onDragOverCapture(event: DragEvent) {
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = available ? "copy" : "none";
        setOver(available);
      },
      onDragLeaveCapture(event: DragEvent) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(false);
      },
      onDropCapture(event: DragEvent) {
        setOver(false);
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!available) return;
        const transfer = event.dataTransfer;
        if (hasMaterialDrag(transfer)) {
          const item = readMaterialDrag(transfer, id);
          if (item) chat.attach(item.path);
        } else if (transfer.files.length) void chat.addMaterials(Array.from(transfer.files));
      },
    },
  };
}

export function AgentAttachments({ zh, chat }: Props) {
  if (!chat.attachments.length && !chat.adding) return null;
  return (
    <div className="mb-1 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto px-1 py-1">
      {chat.attachments.map(path => (
        <div key={path} title={path}
          className="flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-lg border bg-background py-0.5 pl-2 pr-0.5 text-xs">
          <Paperclip className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{path}</span>
          <button type="button" aria-label={(zh ? "移除附件 " : "Remove attachment ") + path}
            title={zh ? "取消引用，保留文件" : "Remove reference and keep the file"}
            className="rounded p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            onClick={() => chat.removeAttachment(path)}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
      {chat.adding && (
        <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />{zh ? "正在添加素材…" : "Adding materials…"}
        </span>
      )}
    </div>
  );
}

export function AttachmentPicker({ zh, chat }: Props) {
  const label = zh ? "添加附件" : "Attach materials";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8 shrink-0 rounded-full text-muted-foreground"
          disabled={!chat.state || chat.switching || chat.adding} title={label} aria-label={label}>
          <Paperclip />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        <DropdownMenuItem onSelect={() => void chat.addMaterials("file")}>
          <FilePlus2 />{zh ? "添加文件" : "Add files"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void chat.addMaterials("folder")}>
          <FolderPlus />{zh ? "添加文件夹" : "Add folders"}
        </DropdownMenuItem>
        <p className="px-2 pb-1 pt-2 text-xs text-muted-foreground">{zh ? "外部素材会复制到简历目录" : "External items are copied to the resume folder"}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

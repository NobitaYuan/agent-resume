import { useState, type PropsWithChildren } from "react";
import { FilePenLine, FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { useLocale } from "@/i18n/compat/client";
import { attachToCurrentThread } from "@/lib/desktopAgent";
import { cn } from "@/lib/utils";
import { MaterialTree } from "./MaterialTree";

export function MaterialWorkspace({ id, openChat, children }: PropsWithChildren<{
  id: string;
  openChat: () => void;
}>) {
  const zh = useLocale() === "zh";
  const [files, setFiles] = useState(false);
  const tabs = [
    { label: zh ? "简历编辑" : "Editor", icon: FilePenLine, files: false },
    { label: zh ? "素材文件" : "Materials", icon: FolderOpen, files: true },
  ];
  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="mx-4 mt-3 flex shrink-0 gap-1 rounded-xl bg-foreground/[0.045] p-1">
        {tabs.map(({ label, icon: Icon, files: next }) => (
          <button key={label} type="button" aria-pressed={files === next} onClick={() => setFiles(next)}
            className={cn("flex h-8 min-w-0 flex-1 items-center justify-center gap-2 rounded-lg text-sm",
              files === next ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            <Icon className="size-4 shrink-0" /><span className="truncate">{label}</span>
          </button>
        ))}
      </div>
      <div hidden={files} className="min-h-0 flex-1">{children}</div>
      {files && (
        <div className="min-h-0 flex-1">
          <MaterialTree id={id} zh={zh} onAttach={({ path }) => {
            openChat();
            void attachToCurrentThread(id, path).catch(error => toast.error(error.message));
          }} />
        </div>
      )}
    </div>
  );
}

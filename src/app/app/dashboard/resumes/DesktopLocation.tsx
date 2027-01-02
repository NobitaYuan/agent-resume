import { useRef, useState } from "react";
import { Braces, ChevronDown, FolderOpen, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import {
  chooseDirectory, createDesktopResume, importDesktopResume, openExisting, openResume,
  resumeFolderName, useDesktopResumes, type DirectoryChoice,
} from "@/lib/desktopResumes";
import { useDesktopAction } from "./useDesktopAction";
import { DocumentImport } from "./DocumentImport";

// The selected folder belongs to this operation alone. Paths displayed in the
// renderer are informational; the native picker issues the token used on save.
export function useDesktopLocation(initial?: { choice?: DirectoryChoice; title: string }) {
  const [choice, setChoice] = useState<DirectoryChoice | undefined>(initial?.choice);
  const [title, setTitle] = useState(initial?.title ?? "");
  const action = useDesktopAction();
  const canCreate = !choice || choice.state === "parent";

  const reset = () => {
    setChoice(undefined);
    setTitle("");
  };

  function create(templateId: string | null, color?: string, includeExamples = false) {
    if (!canCreate) return;
    void action.run(async () => {
      const id = await createDesktopResume(templateId, choice, title.trim() || undefined, { color, includeExamples });
      if (id) await action.edit(id);
    });
  }

  return { ...action, title, setTitle, choice, setChoice, canCreate, create, reset };
}

type LocationProps = {
  location: ReturnType<typeof useDesktopLocation>;
  importing?: boolean | "document";
  stacked?: boolean;
  onSelectExisting?: (choice: DirectoryChoice) => void;
};

export function resumeDestination(folder: string, title: string, existing = false) {
  const separator = folder.includes("\\") ? "\\" : "/";
  const parts = [folder.replace(/[\\/]$/, "")];
  if (!existing) parts.push(resumeFolderName(title));
  return [...parts, "resume.json"].join(separator);
}

export function DesktopLocation({ location, importing = false, stacked = false, onSelectExisting }: LocationProps) {
  const zh = useLocale() === "zh";
  const { choice, setChoice, title, setTitle, canCreate, run, edit, busy } = location;
  const { bindings, defaultLocation } = useDesktopResumes();
  const known = choice && Object.values(bindings).find(binding => binding.directory === choice.directory);
  const folder = choice?.directory ?? defaultLocation?.directory ?? "";
  const placeholder = zh ? "未命名简历" : "Untitled resume";
  const destination = resumeDestination(folder, title.trim() || placeholder);
  const choose = () => run(async () => {
    const selected = await chooseDirectory(importing ? "import" : "create");
    if (selected) setChoice(selected);
  });

  return (
    <div className="min-w-0 space-y-3">
      <div className={stacked ? "grid min-w-0 gap-4" : "flex min-w-0 flex-wrap items-end gap-3"}>
        {importing !== true && canCreate && (
          <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium">
            {zh ? "简历名称" : "Resume name"}
            <Input value={title} disabled={busy} onChange={event => setTitle(event.target.value)}
              placeholder={placeholder} />
          </label>
        )}
        <div className="min-w-0 flex-[2_1_16rem] space-y-1.5">
          <span className="text-sm font-medium">{zh ? "保存位置" : "Save location"}</span>
          <div className="flex items-center gap-2">
            <Button variant="outline" disabled={busy} onClick={choose} title={folder}
              aria-label={zh ? "选择文件夹" : "Choose folder"} className="min-w-0 flex-1 justify-start px-3">
              <FolderOpen />
              <span className="truncate text-left text-muted-foreground" dir="rtl">
                <bdi dir="ltr">{folder}</bdi>
              </span>
              <ChevronDown className="ml-auto" />
            </Button>
            {choice && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setChoice(undefined)}>
                <RotateCcw />{zh ? "恢复默认" : "Reset"}
              </Button>
            )}
          </div>
        </div>
      </div>
      {folder && canCreate && importing !== true && (
        <p className="flex min-w-0 gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">{zh ? "将保存到" : "Will save to"}</span>
          <span className="select-text truncate" dir="rtl" title={destination}><bdi dir="ltr">{destination}</bdi></span>
        </p>
      )}
      {choice && !canCreate && (
        <div className="space-y-3 rounded-xl border bg-muted/30 p-4 text-sm">
          {choice.state === "damaged" ? (
            <div role="alert" className="space-y-2">
              <p className="font-medium text-destructive">
                {zh ? "无法读取 resume.json，原文件已保留。" : "Cannot read resume.json. The original file is intact."}
              </p>
              <p className="break-words text-muted-foreground">{choice.error}</p>
            </div>
          ) : (
            <div>
              <p className="break-all font-semibold">{choice.title || "resume.json"}</p>
              <p className="mt-1 text-muted-foreground">
                {zh ? "此位置已有 resume.json。可以打开原件，也可以在子文件夹中另建简历。" :
                  "This location contains resume.json. Open it or create a new resume in a subfolder."}
              </p>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setChoice({ ...choice, state: "parent" })}>
              {zh ? "在此新建子文件夹" : "Create in a new subfolder"}
            </Button>
            {choice.state === "existing" ? (
              <Button disabled={busy} onClick={() => onSelectExisting
                ? onSelectExisting(choice)
                : run(async () => edit(await openExisting(choice)))}>
                {zh ? "打开已有简历" : "Open existing resume"}
              </Button>
            ) : known ? (
              <Button disabled={busy} onClick={() => run(async () => edit(await openResume(known.bindingId)))}>
                {zh ? "查看历史版本" : "View history"}
              </Button>
            ) : (
              <Button disabled={busy} onClick={choose}>
                {zh ? "重新选择文件夹" : "Choose another folder"}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function DesktopImportButton() {
  const zh = useLocale() === "zh";
  const t = useTranslations();
  const input = useRef<HTMLInputElement>(null);
  const [options, setOptions] = useState(false);
  const [format, setFormat] = useState<"json" | "document" | "paste">("json");
  const location = useDesktopLocation();
  const label = t("dashboard.resumes.importDialog.jsonTitle");
  const customize = zh ? "选择导入位置" : "Choose import location";
  const close = () => {
    setOptions(false);
    setFormat("json");
    location.reset();
  };

  function importFile(file: File) {
    if (!location.canCreate) return;
    void location.run(async () => {
      const id = await importDesktopResume(file, location.choice);
      if (!id) return;
      close();
      toast.success(t("dashboard.resumes.importSuccess"));
      await location.edit(id);
    }, t("dashboard.resumes.importError"));
  }

  return (
    <div className="inline-flex">
      <input ref={input} type="file" accept=".json,application/json" className="hidden"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) importFile(file);
        }} />
      <Button variant="outline" className="rounded-r-none" disabled={location.busy}
        title={zh ? "在默认目录导入独立副本" : "Import an independent copy in the default location"}
        onClick={() => input.current?.click()}>
        <Braces />{label}
      </Button>
      <Button variant="outline" className="rounded-l-none border-l-0 px-2" disabled={location.busy}
        aria-label={customize} title={zh ? "导入其他格式或选择保存位置" : "More formats and save location"} onClick={() => setOptions(true)}>
        <span className="hidden text-xs lg:inline">PDF / Markdown</span><ChevronDown />
      </Button>
      <Dialog open={options} onOpenChange={open => { if (!open && !location.busy) close(); }}>
        <DialogContent hideClose={location.busy} className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{zh ? "导入简历" : "Import resume"}</DialogTitle>
            <DialogDescription>
              {zh ? "将在所选位置下新建以简历名称命名的文件夹，保存独立副本。原文件保持不变。" :
                "Save a copy in a new subfolder named after the resume. The original file stays unchanged."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex rounded-xl bg-foreground/[0.05] p-1">
            {(["json", "document", "paste"] as const).map(mode => (
              <button key={mode} type="button" disabled={location.busy} aria-pressed={format === mode}
                className="flex-1 rounded-lg px-1 py-2 text-sm aria-pressed:bg-background aria-pressed:font-medium aria-pressed:shadow-sm"
                onClick={() => setFormat(mode)}>
                {mode === "json" ? "JSON" : mode === "document" ? "PDF / Markdown" : zh ? "粘贴 Markdown" : "Paste Markdown"}
              </button>
            ))}
          </div>
          {format === "json" ? (
            <>
              <DesktopLocation location={location} importing />
              <DialogFooter>
                <Button variant="outline" disabled={location.busy} onClick={close}>{t("common.cancel")}</Button>
                <Button disabled={location.busy || !location.canCreate} onClick={() => input.current?.click()}>
                  {zh ? "选择 JSON 文件" : "Choose JSON file"}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <DocumentImport key={format} paste={format === "paste"} zh={zh} location={location} close={close}>
              <DesktopLocation location={location} importing="document" />
            </DocumentImport>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

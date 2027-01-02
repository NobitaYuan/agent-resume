import { useEffect, useRef, useState, type PropsWithChildren } from "react";
import { FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { FirstTurnPicker } from "@/components/agent/FirstTurnPicker";
import { useTranslations } from "@/i18n/compat/client";
import { DEFAULT_TEMPLATES } from "@/config";
import { createDesktopResume, openResume } from "@/lib/desktopResumes";
import { sendFirstTurn, type FirstTurnPreferences } from "@/lib/desktopFirstTurn";
import type { StagedMaterial } from "../../../../../desktop/bridge.cjs";
import type { useDesktopLocation } from "./DesktopLocation";

type Props = PropsWithChildren<{
  zh: boolean; paste: boolean; close: () => void; location: ReturnType<typeof useDesktopLocation>;
}>;

export function DocumentImport({ zh, paste, location, close, children }: Props) {
  const t = useTranslations();
  const api = window.agentResume!;
  const [file, setFile] = useState<StagedMaterial>();
  const [markdown, setMarkdown] = useState("");
  const [template, setTemplate] = useState(DEFAULT_TEMPLATES[0].id);
  const [prefs, setPrefs] = useState<FirstTurnPreferences>({ provider: "codex" });
  const [created, setCreated] = useState<string>();
  const [configuring, setConfiguring] = useState(false);
  const [error, setError] = useState("");
  const token = useRef<string | undefined>(undefined);
  const edited = useRef(false);
  const { busy, run } = location;
  useEffect(() => {
    let mounted = true;
    void api.agent.discover().then(list => {
      const agent = list.find(info => info.available);
      if (mounted && agent && !edited.current) setPrefs({ provider: agent.provider });
    }).catch(() => {});
    return () => {
      mounted = false;
      if (token.current) void api.materials.release([token.current]);
    };
  }, [api]);

  function choose() {
    void run(async () => {
      const [next] = await api.materials.choose("document");
      if (!next) return;
      if (!/\.(?:pdf|md|markdown)$/i.test(next.name)) {
        await api.materials.release([next.token]);
        throw new Error(zh ? "请选择 PDF 或 Markdown。" : "Select a PDF or Markdown document.");
      }
      if (token.current) await api.materials.release([token.current]);
      token.current = next.token;
      setFile(next);
      setError("");
      if (!created && !location.title.trim()) location.setTitle(next.name.replace(/\.[^.]+$/, ""));
    });
  }

  function submit() {
    void run(async () => {
      setError("");
      try {
        const agent = (await api.agent.discover()).find(info => info.provider === prefs.provider);
        if (!agent?.available) throw new Error(agent?.detail || (zh ? "请先安装或选择可用的 Agent。" : "Select an available Agent."));
        if (paste) {
          if (token.current) await api.materials.release([token.current]);
          token.current = (await api.materials.stageMarkdown(markdown)).token;
        }
        if (!token.current) return;
        const id = created ? await openResume(created) :
          await createDesktopResume(template, location.choice, location.title.trim() || undefined);
        if (!id) return;
        setCreated(id);
        const request = zh
          ? "请完整读取这份附件，按原文导入当前简历。保留模板和主题，忠实保留原语言、日期、数字和链接，不润色、不翻译、不补写。读完全文后使用 import-resume，若有缺页或识别困难请先说明。"
          : "Read the entire attached resume and import it verbatim using import-resume. Preserve the template, language, dates, numbers and links. Do not rewrite, translate or invent content. Report missing or unreadable pages before importing.";
        await sendFirstTurn(id, request, [token.current], prefs);
        token.current = undefined;
        close();
        await location.edit(id);
      } catch (reason) {
        setError((reason as Error).message);
      }
    });
  }

  return (
    <>
      {paste ? (
        <textarea aria-label={zh ? "Markdown 原文" : "Markdown source"} disabled={busy}
          value={markdown} onChange={e => setMarkdown(e.target.value)}
          placeholder={zh ? "粘贴简历原文，发送时保存为简历原文.md" : "Paste the original Markdown here"}
          className="min-h-28 resize-y rounded-xl border bg-transparent p-3 text-sm" />
      ) : (
        <Button variant="outline" disabled={busy} onClick={choose} className="min-w-0 justify-start">
          <FileText /><span className="truncate">{file?.name || (zh ? "选择文档" : "Choose document")}</span>
        </Button>
      )}
      {created ? <p className="text-sm">{zh ? "已创建空白简历。重试时会使用同一目录。" : "Retrying will reuse the new resume."}</p> :
        <>
          {children}
          <label className="flex items-center gap-3 text-sm">
            {zh ? "简历模板" : "Template"}
            <select className="min-w-0 flex-1 rounded-lg border bg-background px-2 py-2" value={template}
              disabled={busy} onChange={e => setTemplate(e.target.value)}>
              {DEFAULT_TEMPLATES.map(item => (
                <option key={item.id} value={item.id}>{t("dashboard.templates." + (item.id === "left-right" ? "leftRight" : item.id) + ".name")}</option>
              ))}
            </select>
          </label>
        </>
      }
      <div className="space-y-2 rounded-xl border p-3">
        <FirstTurnPicker zh={zh} disabled={busy} value={prefs} onBusyChange={setConfiguring}
          onChange={value => { edited.current = true; setPrefs(value); }} />
        <p className="px-2 text-xs leading-5 text-muted-foreground">
          {zh ? "所选 Agent 会按原文导入，模型可能在远端处理资料。你可以在工作台查看进度或停止。"
            : "The Agent will import the original text. Your model may process it remotely. Monitor or stop in the editor."}
        </p>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={close}>{t("common.cancel")}</Button>
        <Button disabled={busy || configuring || !location.canCreate || (paste ? !markdown.trim() : !file)} onClick={submit}>
          {busy && <Loader2 className="animate-spin" />}{zh ? "开始导入" : "Start import"}
        </Button>
      </DialogFooter>
    </>
  );
}

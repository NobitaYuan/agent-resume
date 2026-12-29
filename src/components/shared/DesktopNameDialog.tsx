import { useState } from "react";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { useNameQuestions, type NameQuestion } from "@/lib/desktopNaming";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function DesktopNameDialog() {
  const question = useNameQuestions(state => state.pending[0]);
  if (!question) return null;
  return <Question key={question.prompt.kind + question.prompt.title} question={question} />;
}

function Question({ question }: { question: NameQuestion }) {
  const { prompt, decide } = question;
  const zh = useLocale() === "zh";
  const t = useTranslations("common");
  const [name, setName] = useState(prompt.title);
  const title = name.trim();
  const legacy = prompt.kind === "legacy-folder";
  const canSubmit = !!title && title !== prompt.title;
  const cancel = <Button type="button" variant="outline" onClick={() => decide()}>{t("cancel")}</Button>;

  return (
    <Dialog open onOpenChange={open => { if (!open) decide(); }}>
      <DialogContent data-name-conflict={!legacy || undefined} className="max-w-md">
        {legacy ? <>
          <DialogHeader>
            <DialogTitle>{zh ? "同步修改文件夹名称？" : "Rename the folder too?"}</DialogTitle>
            <DialogDescription className="break-words">
              {zh ? `旧版没有记录这个文件夹的来源。改为「${prompt.title}」时，要让文件夹随简历一起改名吗？以后沿用这次选择。`
                : `Should this older folder follow the resume name “${prompt.title}”? Your choice will be remembered.`}
            </DialogDescription>
          </DialogHeader>
          <p className="max-h-32 select-text overflow-y-auto break-all rounded-md border bg-black/[0.035] p-3 text-sm text-foreground dark:bg-white/10">{prompt.directory}</p>
          <DialogFooter>
            {cancel}
            <Button variant="outline" onClick={() => decide({ manageFolder: false })}>{zh ? "保留文件夹名" : "Keep folder name"}</Button>
            <Button onClick={() => decide({ manageFolder: true })}>{zh ? "同步改名" : "Rename both"}</Button>
          </DialogFooter>
        </> : <>
          <DialogHeader>
            <DialogTitle>{zh ? "名称已被使用" : "Name already in use"}</DialogTitle>
            <DialogDescription className="break-words">
              {prompt.folderTaken
                ? (zh ? "保存位置已有同名文件、文件夹或简历关联。请选择建议名称，或输入其他名称。" : "This location is taken. Choose the suggestion or enter another name.")
                : (zh ? "已有同名简历。保存位置不同，可以保留此名称，也可以换一个方便区分的名称。" : "Another resume has this name. The folders are different, so you may keep it or choose a new one.")}
            </DialogDescription>
          </DialogHeader>
          <form className="grid gap-4" onSubmit={event => {
            event.preventDefault();
            if (canSubmit) decide({ title, keepTitle: false });
          }}>
            <div className="grid min-w-0 gap-2">
              <Input aria-label={zh ? "简历名称" : "Resume name"} value={name} autoFocus
                onFocus={e => e.currentTarget.select()} onChange={e => setName(e.target.value)} />
              <Button type="button" variant="link" className="h-auto min-w-0 justify-start whitespace-normal break-all p-0 text-left"
                onClick={() => decide({ title: prompt.suggestion, keepTitle: false })}>
                {zh ? `使用“${prompt.suggestion}”` : `Use “${prompt.suggestion}”`}
              </Button>
            </div>
            <DialogFooter>
              {cancel}
              {!prompt.folderTaken && (
                <Button type="button" variant="outline" onClick={() => decide({ title: prompt.title, keepTitle: true })}>
                  {zh ? "仍用此名称" : "Keep this name"}
                </Button>
              )}
              <Button type="submit" disabled={!canSubmit}>{t("confirm")}</Button>
            </DialogFooter>
          </form>
        </>}
      </DialogContent>
    </Dialog>
  );
}

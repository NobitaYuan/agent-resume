import type { ReactElement } from "react";
import { Bot, Check, Loader2, RotateCw, ShieldCheck, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { useLocale } from "@/i18n/compat/client";
import providers from "../../../../desktop/main/agent-providers.json";
import { useDashboardAgents } from "./useDashboardAgents";

function AgentSettingsPanel() {
  const zh = useLocale() === "zh";
  const { agents, checking, error, refresh } = useDashboardAgents();

  return (
    <>
      <DialogHeader className="gap-2">
        <DialogTitle className="flex items-center gap-2">
          <Bot className="size-5" />{zh ? "Agent 设置" : "Agent settings"}
        </DialogTitle>
        <DialogDescription className="leading-6">
          {zh ? "使用本机已安装的命令行工具。手动编辑、导入 JSON 和导出 PDF 无需 Agent。" :
            "Use a locally installed CLI. Manual editing, JSON import and PDF export work without an Agent."}
        </DialogDescription>
      </DialogHeader>
      <div aria-live="polite" aria-busy={checking} className="divide-y rounded-xl border px-4">
        {Object.entries(providers).map(([key, provider]) => {
          const info = agents.find(item => item.provider === key);
          return (
            <div key={key} className="space-y-2 py-3">
              <div className="flex items-center justify-between gap-3">
                <strong className="text-sm font-medium">{provider.name}</strong>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {checking ? (zh ? "检测中…" : "Checking…") : error ? (zh ? "检测失败" : "Check failed")
                    : info?.available ? <><Check className="size-4 text-emerald-600" />{zh ? "已检测到" : "Detected"}</>
                    : zh ? "未检测到" : "Not detected"}
                </span>
              </div>
              {!checking && !error && !info?.available && (
                <p className="text-xs text-muted-foreground">
                  {zh ? info?.detail || `请安装 ${provider.name} 命令行工具。` : info?.detail || `Install the ${provider.name} CLI.`}
                </p>
              )}
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Terminal className="size-3.5" />
                {zh ? "终端登录" : "Log in from a terminal"}
                <code className="select-all rounded-md bg-foreground/5 px-2 py-1 text-foreground">{provider.login}</code>
              </div>
            </div>
          );
        })}
      </div>
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      <div className="flex gap-2 text-xs leading-5 text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" />
        <p>{zh ? "沿用本机 Agent 的授权设置和系统权限。连接后在工作台查看登录状态和简历工具是否就绪。" :
          "Your Agent and system permissions still apply. Connect in the editor to check sign-in and resume tool readiness."}</p>
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={checking} onClick={refresh}>
          {checking ? <Loader2 className="animate-spin" /> : <RotateCw />}
          {zh ? "重新检测" : "Check again"}
        </Button>
        <DialogClose asChild><Button>{zh ? "完成" : "Done"}</Button></DialogClose>
      </DialogFooter>
    </>
  );
}

export function AgentSettings({ children }: { children: ReactElement }) {
  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto sm:rounded-2xl">
        <AgentSettingsPanel />
      </DialogContent>
    </Dialog>
  );
}

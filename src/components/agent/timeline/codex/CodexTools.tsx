import { useId, useState } from "react";
import {
  ChevronDown, ChevronRight, CircleAlert, Clover, Command, FileText, Globe, Loader2, Plug, SquareTerminal, Wrench, type LucideIcon,
} from "lucide-react";
import type { AgentMessage, CodexActivity } from "@/lib/desktopAgent";
import { cn } from "@/lib/utils";

type Props = { zh: boolean; onInspect: () => void };
const icons: Partial<Record<CodexActivity["kind"], LucideIcon>> = {
  skill: Clover, command: SquareTerminal, mcp: Plug, files: FileText, search: Globe, other: Wrench,
};
const states = {
  zh: { pending: "等待中", running: "运行中", done: "已完成", failed: "失败", denied: "已拒绝", interrupted: "已中断", unconfirmed: "未确认" },
  en: { pending: "Pending", running: "Running", done: "Completed", failed: "Failed", denied: "Denied", interrupted: "Interrupted", unconfirmed: "Unconfirmed" },
};
const focus = "rounded text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const activityList = "min-w-0 space-y-2.5 text-sm leading-6 text-foreground/[0.56] dark:text-foreground/[0.65]";

export function CodexAgents({ agents, zh }: { agents: NonNullable<CodexActivity["agents"]>; zh: boolean }) {
  return (
    <ul className={activityList}>
      {agents.map(agent => (
        <li key={agent.id} data-agent-role="subagent" className="flex min-h-6 items-center gap-2">
          <Command aria-hidden className="size-3.5 shrink-0 text-rose-400" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {agent.label} <span className="whitespace-nowrap">{states[zh ? "zh" : "en"][agent.status]}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function durationText(ms: number, zh: boolean) {
  if (ms < 1000) return zh ? "不到 1 秒" : "<1s";
  const seconds = Math.floor(ms / 1000);
  const values = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const units = zh ? [" 小时", " 分钟", " 秒"] : ["h", "m", "s"];
  return values.flatMap((n, i) => n ? [n + units[i]] : []).join(" ");
}

function ToolLine({ tool, zh, onInspect, onToggle }: Props & {
  tool: AgentMessage; onToggle?: (open: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const { activity, status = "unconfirmed", toolDetail } = tool;
  const kind = activity?.kind ?? "other";
  const failed = status === "failed" || status === "denied";
  const Icon = status === "running" ? Loader2 : failed ? CircleAlert : icons[kind] ?? Wrench;
  const command = activity?.command;
  const label = activity?.label || tool.text;
  const state = states[zh ? "zh" : "en"][status];
  const action = status === "done" ? (zh ? "已运行" : "Ran")
    : status === "running" ? (zh ? "正在运行" : "Running") : state;
  const content = (
    <>
      <Icon aria-hidden className={cn("size-4 shrink-0", status === "running" && "animate-spin",
        kind === "skill" && status === "done" && "text-rose-400")} />
      {kind === "command" ? (
        <span className="line-clamp-1 min-w-0 break-all">{action} <span>{label}</span></span>
      ) : (
        <span className="min-w-0 [overflow-wrap:anywhere]">{label} <span className="whitespace-nowrap">{state}</span></span>
      )}
    </>
  );
  const line = cn("flex min-h-6 w-full min-w-0 items-center gap-2", failed && "text-amber-800 dark:text-amber-300");
  return (
    <div data-agent-role="tool" className="min-w-0">
      {command ? (
        <button type="button" className={cn(line, focus)} aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          onClick={() => { onInspect(); setExpanded(!expanded); onToggle?.(!expanded); }}>
          {content}
        </button>
      ) : <div className={line}>{content}</div>}
      {expanded && command && (
        <div id={id} className="ml-6 mt-1 min-w-0">
          <pre dir="auto" className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border border-foreground/10 bg-foreground/[0.025] p-2.5 font-mono text-xs leading-5 text-foreground [overflow-wrap:anywhere]">{command}</pre>
          {activity?.durationMs != null && <p className="mt-1 text-xs">{durationText(activity.durationMs, zh)}</p>}
        </div>
      )}
      {toolDetail && <p className="ml-6 mt-1 whitespace-pre-wrap text-xs leading-5 [overflow-wrap:anywhere]">{toolDetail}</p>}
    </div>
  );
}

function CommandGroup({ tools, zh, onInspect }: Props & { tools: AgentMessage[] }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const running = tools.some(tool => tool.status === "running");
  const done = tools.every(tool => tool.status === "done");
  const Icon = running ? Loader2 : SquareTerminal;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const count = tools.length;
  const grouped = count > 1;
  const title = zh
    ? (running ? "正在运行 " : done ? "已运行 " : "") + count + " 条命令"
    : (running ? "Running " : done ? "Ran " : "") + count + " commands";
  return (
    <div data-agent-tool-group={grouped || undefined} className="min-w-0">
      {grouped && <button type="button" className={cn(focus, "flex min-h-6 max-w-full items-center gap-2")}
        aria-expanded={expanded} aria-controls={expanded ? id : undefined}
        onClick={() => { onInspect(); setExpanded(!expanded); }}>
        <Icon aria-hidden className={cn("size-4 shrink-0", running && "animate-spin")} />
        <span className="flex min-w-0 flex-wrap gap-x-2">
          <span>{title}</span>
          {(["failed", "denied", "interrupted", "unconfirmed"] as const).map(status => {
            const n = tools.filter(tool => (tool.status ?? "unconfirmed") === status).length;
            return n ? <span key={status} className="text-amber-800 dark:text-amber-300">{states[zh ? "zh" : "en"][status]} {n}</span> : null;
          })}
        </span>
        <Chevron className="-ml-1 size-3.5 shrink-0" aria-hidden />
      </button>}
      {/* Keep the first line mounted if a second command arrives while it is open. */}
      {(!grouped || expanded) && (
        <ol id={id} className={cn("min-w-0", grouped && "ml-2 mt-2 space-y-2 border-l border-foreground/10 pl-4")}>
          {tools.map(tool => (
            <li key={tool.id}>
              <ToolLine tool={tool} zh={zh} onInspect={onInspect} onToggle={grouped ? undefined : setExpanded} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// Only adjacent shell calls become a command group. A skill, a tool from
// another provider, a save receipt or a piece of prose ends the run.
export function CodexTools({ tools, ...props }: Props & { tools: AgentMessage[] }) {
  const groups: AgentMessage[][] = [];
  for (const tool of tools) {
    const previous = groups.at(-1);
    if (tool.activity?.kind === "command" && previous?.[0].activity?.kind === "command") previous.push(tool);
    else groups.push([tool]);
  }
  return (
    <div className={activityList}>
      {groups.map(group => group[0].activity?.kind === "command"
        ? <CommandGroup key={group[0].id} tools={group} {...props} />
        : <ToolLine key={group[0].id} tool={group[0]} {...props} />)}
    </div>
  );
}

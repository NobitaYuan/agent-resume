import { memo, useId, useState } from "react";
import { ChevronRight, Loader2, Wrench } from "lucide-react";
import type { AgentMessage } from "@/lib/desktopAgent";
import { cn } from "@/lib/utils";

type Status = NonNullable<AgentMessage["status"]>;
const statuses = ["running", "failed", "denied", "interrupted", "unconfirmed"] as const;
const labels = {
  zh: { pending: "等待中", running: "运行中", done: "已完成", failed: "失败", denied: "已拒绝", interrupted: "已中断", unconfirmed: "未确认" },
  en: { pending: "Pending", running: "Running", done: "Completed", failed: "Failed", denied: "Denied", interrupted: "Interrupted", unconfirmed: "Unconfirmed" },
};

function statusColor(status: Status) {
  return status === "failed" || status === "denied"
    ? "text-amber-800 dark:text-amber-300"
    : "text-muted-foreground";
}

const ToolDetail = memo(function ToolDetail({ zh, text, status = "unconfirmed", toolDetail }: AgentMessage & { zh: boolean }) {
  const title = text === "Guardian Review" && zh ? "权限审核" : text;
  const detail = toolDetail || (status === "failed"
    ? (zh ? "未记录失败原因" : "No failure reason was recorded.") : undefined);
  return (
    <li data-agent-role="tool" className="min-w-0 space-y-1 py-2">
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 whitespace-pre-wrap text-foreground">{title}</span>
        <span className={cn("shrink-0", statusColor(status))}>{labels[zh ? "zh" : "en"][status]}</span>
      </div>
      {detail && <p className="whitespace-pre-wrap text-muted-foreground">{detail}</p>}
    </li>
  );
});

interface Props {
  zh: boolean;
  tools: AgentMessage[];
  onInspect: () => void;
}

export function AgentToolActivity({ zh, tools, onInspect }: Props) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const counts = { pending: 0, running: 0, done: 0, failed: 0, denied: 0, interrupted: 0, unconfirmed: 0 };
  for (const tool of tools) counts[tool.status ?? "unconfirmed"]++;
  const Icon = counts.running ? Loader2 : Wrench;
  const language = zh ? "zh" : "en";
  const total = zh ? `工具记录 · ${tools.length} 项` : `Tool activity · ${tools.length} ${tools.length === 1 ? "call" : "calls"}`;

  return (
    <div data-agent-tool-group className="min-w-0 text-xs leading-5 [overflow-wrap:anywhere]">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        onClick={() => {
          if (!expanded) onInspect();
          setExpanded(!expanded);
        }}
        className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon aria-hidden className={cn("size-3.5 shrink-0", counts.running && "animate-spin")} />
        <span className="flex min-w-0 flex-1 flex-wrap gap-x-2.5 tabular-nums">
          <span className="font-medium">{total}</span>
          {statuses.map(status => counts[status] > 0 && (
            <span key={status} className={cn("whitespace-nowrap", statusColor(status))}>
              {labels[language][status]} {counts[status]}
            </span>
          ))}
        </span>
        <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-90")} />
      </button>
      {expanded && (
        <ol id={detailsId} className="ml-3 divide-y border-l pl-3 pr-1">
          {tools.map(tool => <ToolDetail key={tool.id} {...tool} zh={zh} />)}
        </ol>
      )}
    </div>
  );
}

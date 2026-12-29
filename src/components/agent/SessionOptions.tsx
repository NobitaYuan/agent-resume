import { useState } from "react";
import { Brain, Check, ChevronDown, ShieldAlert, ShieldCheck, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { AgentSetting } from "@/lib/desktopAgent";

type Choice = AgentSetting["choices"][number];
type OptionProps = {
  zh: boolean;
  option: AgentSetting;
  disabled: boolean;
  onPick: (id: string, value: string) => void;
};

// Translate familiar choices only. Capability, order and current selection
// always come from the active session, including newly introduced levels.
const labels: Record<string, Record<string, string>> = {
  effort: {
    default: "默认", none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高",
    xhigh: "极高", max: "Max", ultra: "Ultra",
  },
  speed: { off: "标准", on: "Fast", fast: "Fast", ultrafast: "Ultra Fast" },
  permission: {
    "read-only": "只读", "workspace-write": "工作区读写", agent: "自动审核",
    "agent-full-access": "完全访问", default: "手动确认", acceptEdits: "接受编辑",
    plan: "计划模式", auto: "自动模式", bypassPermissions: "跳过权限确认",
  },
  collaboration_mode: { default: "默认", plan: "计划" },
  ultracode: { off: "关闭", on: "开启" },
};

function label(option: AgentSetting, choice: Choice, zh: boolean) {
  const values = labels[option.kind === "other" ? option.id : option.kind];
  return zh && values && Object.hasOwn(values, choice.id) ? values[choice.id] : choice.name;
}

export function selectedLabel(option: AgentSetting, zh: boolean) {
  const choice = option.choices.find(item => item.id === option.value);
  return choice ? label(option, choice, zh) : option.value;
}

export function accelerated(option?: AgentSetting) {
  return !!option && ["on", "fast", "ultrafast"].includes(option.value);
}

export function ReasoningOptions({ zh, option, disabled, onPick }: OptionProps) {
  const title = zh ? "思考强度" : "Reasoning effort";
  return (
    <div className="space-y-1" role="group" aria-label={title}>
      <div className="flex items-center gap-2 px-2 pb-1 text-xs font-medium text-muted-foreground">
        <Brain className="size-3.5" />{title}
      </div>
      {option.choices.map(choice => {
        const selected = choice.id === option.value;
        const text = label(option, choice, zh);
        return (
          <button
            key={choice.id} type="button" disabled={disabled}
            className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-foreground/5",
              selected && "bg-foreground/[0.07] font-medium")}
            title={choice.description} aria-pressed={selected} aria-label={title + (zh ? "：" : ": ") + text}
            onClick={() => { if (!selected) onPick(option.id, choice.id); }}
          >
            {text}{selected && <Check className="size-4" />}
          </button>
        );
      })}
    </div>
  );
}

export function SpeedOptions({ zh, option, disabled, onPick }: OptionProps) {
  const title = zh ? "速度" : "Speed";
  return (
    <div role="group" aria-label={title} className="flex flex-wrap items-center gap-0.5 rounded-lg bg-foreground/5 p-0.5">
      {option.choices.map(choice => {
        const text = label(option, choice, zh);
        const selected = option.value === choice.id;
        return (
          <button
            key={choice.id} type="button" aria-label={title + (zh ? "：" : ": ") + text}
            aria-pressed={selected} title={choice.description} disabled={disabled}
            className={cn("flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium",
              selected ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
            onClick={() => { if (!selected) onPick(option.id, choice.id); }}
          >
            {["on", "fast", "ultrafast"].includes(choice.id) && <Zap className="size-3.5" />}
            {text}
          </button>
        );
      })}
    </div>
  );
}

const unrestricted = new Set(["agent-full-access", "bypassPermissions", "full-access", "danger-full-access"]);

export function OptionMenu({ zh, option, disabled, onPick }: OptionProps) {
  const permission = option.kind === "permission";
  const [confirm, setConfirm] = useState<string>();
  const pending = option.choices.find(choice => choice.id === confirm);
  const title = permission ? (zh ? "会话权限" : "Session permissions")
    : zh && option.id === "collaboration_mode" ? "协作模式" : option.name;
  const selected = selectedLabel(option, zh);

  const choose = (value: string) => {
    if (value === option.value) return;
    if (permission && unrestricted.has(value)) setConfirm(value);
    else onPick(option.id, value);
  };
  if (pending) {
    return (
      <div role="alert" className="flex w-full flex-wrap items-center gap-2 text-xs">
        <ShieldAlert className="size-4 text-destructive" />
        <span className="min-w-40 flex-1">
          {zh ? "切换至「" + label(option, pending, zh) + "」后，Agent 可能无需确认就能执行命令或修改目录外的文件。"
            : "This mode may run commands or modify files outside this folder without asking."}
        </span>
        <Button size="sm" variant="outline" onClick={() => setConfirm(undefined)}>{zh ? "取消" : "Cancel"}</Button>
        <Button size="sm" variant="destructive" disabled={disabled} onClick={() => {
          setConfirm(undefined);
          onPick(option.id, pending.id);
        }}>{zh ? "确认切换" : "Confirm switch"}</Button>
      </div>
    );
  }

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost" size="sm" aria-label={title} title={option.description ?? title}
          disabled={disabled} className={cn("h-8 max-w-full gap-1.5 px-2 text-xs", !permission && "w-full justify-between")}
        >
          {permission && <ShieldCheck className={unrestricted.has(option.value) ? "text-destructive" : ""} />}
          <span className="text-muted-foreground">{title}</span>
          <span className="truncate">{selected}</span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="z-[60] max-h-[min(65vh,420px)] max-w-80 overflow-y-auto">
        <DropdownMenuRadioGroup value={option.value} onValueChange={choose}>
          {option.choices.map(choice => (
            <DropdownMenuRadioItem key={choice.id} value={choice.id} disabled={disabled} className="py-2">
              <span className="min-w-0">
                <span className={cn("block", permission && unrestricted.has(choice.id) && "text-destructive")}>
                  {label(option, choice, zh)}
                </span>
                {choice.description && <span className="mt-0.5 block text-xs text-muted-foreground">{choice.description}</span>}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

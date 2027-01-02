import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { AgentCatalog, AgentInfo, AgentProvider } from "../../../desktop/bridge.cjs";
import type { FirstTurnPreferences } from "@/lib/desktopFirstTurn";
import { AgentModelPicker } from "./AgentModelPicker";
import { selectedLabel } from "./SessionOptions";
import providers from "../../../desktop/main/agent-providers.json";

type Props = {
  zh: boolean;
  value: FirstTurnPreferences;
  onChange: (prefs: FirstTurnPreferences) => void;
  disabled: boolean;
  agents?: AgentInfo[];
  onBusyChange?: (busy: boolean) => void;
};

// Carry only explicit choices into the real session. A temporary catalog's
// permission defaults may be more permissive than the user's selection.
function optionsForModel(previous: AgentCatalog, next: AgentCatalog, explicit: FirstTurnPreferences["options"], zh: boolean) {
  const compatible = Object.entries(explicit ?? {}).filter(([id, value]) => {
    const before = previous.settings.find(setting => setting.id === id);
    const after = next.settings.find(setting => setting.id === id);
    if (before && after?.kind === before.kind && after.choices.some(choice => choice.id === value)) return true;
    // After a reconnect an option might no longer be advertised. If its
    // kind is unknown, we can't safely assume it was a cosmetic preference.
    if (!before || before.kind === "permission") {
      const label = before ? selectedLabel({ ...before, value }, zh) : value;
      const model = next.models.find(item => item.id === next.model)?.name ?? next.model;
      throw new Error(zh ? `${model ?? "该模型"} 不支持已选的「${label}」。已保留原模型和权限，请选择其他模型。`
        : `${model ?? "This model"} does not support “${label}”. Your previous model and permissions are unchanged. Choose another model.`);
    }
    return false;
  });
  return compatible.length ? Object.fromEntries(compatible) : undefined;
}

export function FirstTurnPicker({ zh, value, onChange, disabled, agents: supplied, onBusyChange }: Props) {
  const [detected, setDetected] = useState<AgentInfo[]>([]);
  const agents = supplied ?? detected;
  const [catalog, setCatalog] = useState<AgentCatalog & { provider: AgentProvider }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { provider } = value;
  const generation = useRef(0);
  const pickerOpen = useRef(false);
  const reportBusy = useRef(onBusyChange);
  reportBusy.current = onBusyChange;
  useEffect(() => () => {
    generation.current++;
    reportBusy.current?.(false);
  }, []);
  useEffect(() => {
    if (supplied) return;
    const check = () => window.agentResume!.agent.discover().then(setDetected).catch(e => setError(e.message));
    void check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [supplied]);
  const load = async (model?: string, changeModel = false) => {
    const request = ++generation.current;
    reportBusy.current?.(true);
    setBusy(true);
    setError("");
    try {
      const current = await window.agentResume!.agent.catalog(provider, model);
      if (request !== generation.current) return;
      if (changeModel && model && catalog && model !== value.model) {
        const options = optionsForModel(catalog, current, value.options, zh);
        onChange({ provider, model, options });
      }
      setCatalog({ ...current, provider });
    } catch (reason) {
      if (request !== generation.current) return;
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      if (!pickerOpen.current) toast.error(message);
    } finally {
      if (request === generation.current) {
        setBusy(false);
        reportBusy.current?.(false);
      }
    }
  };
  const select = (next: AgentProvider) => {
    if (busy || provider === next) return;
    generation.current++;
    setCatalog(undefined);
    setError("");
    onChange({ provider: next });
  };
  const selected = agents.find(item => item.provider === provider);
  // Reopening the dashboard should show the current draft's model without
  // launching a catalog session in the background.
  const pendingModel = value.model && {
    provider, phase: "idle" as const, model: value.model,
    models: [{ id: value.model, name: value.model }], settings: [],
  };
  return (
    <div className="flex min-w-0 items-center">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8 shrink-0 gap-1 px-2 text-xs" title={selected?.detail}
            aria-label={zh ? "选择 Agent" : "Select Agent"} disabled={disabled || busy}>
            {providers[provider].name}<ChevronDown className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {(Object.keys(providers) as AgentProvider[]).map(key => (
            <DropdownMenuItem key={key} onSelect={() => select(key)}>
              {providers[key].name}
              {agents.find(item => item.provider === key)?.available === false &&
                <span className="ml-auto text-xs text-muted-foreground">{zh ? "未检测到" : "Not found"}</span>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <AgentModelPicker zh={zh} disabled={disabled || busy} onOpenChange={open => { pickerOpen.current = open; }} chat={{
        agents, provider, select, error: error || undefined,
        state: catalog?.provider === provider ? { ...catalog, phase: "ready", settings: catalog.settings.map(option =>
          ({ ...option, value: value.options?.[option.id] ?? option.value })) } : pendingModel || undefined,
        connect: () => load(value.model), setModel: model => load(model, true),
        setOption: async (key, choice) => {
          setError("");
          onChange({ ...value, options: { ...value.options, [key]: choice } });
        },
      }} />
    </div>
  );
}

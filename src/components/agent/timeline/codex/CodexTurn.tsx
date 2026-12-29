import { useId, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { AgentMessage } from "@/lib/desktopAgent";
import { MessageRow, timelineRows, type TurnProps } from "../SharedTurn";
import { CodexAgents, CodexTools, durationText } from "./CodexTools";

function toolGroup(message: AgentMessage) {
  return message.activity?.provider ?? "generic";
}

export function CodexTurn({ messages, ...props }: TurnProps) {
  const { zh, onInspect } = props;
  const [expanded, setExpanded] = useState(true);
  const id = useId();
  const prompt = messages[0].role === "user" ? messages[0] : undefined;
  const duration = prompt?.activity?.durationMs;
  const agents = prompt?.activity?.agents;
  const rows = timelineRows(prompt ? messages.slice(1) : messages, toolGroup);
  // Only explicitly classified work can collapse. An answer with no phase,
  // a save receipt or an error must remain visible in the original order.
  const work = rows.map(item => Array.isArray(item)
    ? toolGroup(item[0]) === "codex"
    : item.role === "assistant" && item.activity?.kind === "commentary");
  const controlled = work.flatMap((isWork, i) => isWork ? [id + i] : []);
  if (agents?.length) controlled.push(id + "-agents");
  const timed = duration != null && controlled.length > 0;
  const hidden = timed && !expanded;
  const content = rows.map((item, index) => {
    const key = Array.isArray(item) ? item[0].id : item.id;
    if (!work[index]) return <MessageRow key={key} item={item} {...props} />;
    return (
      <div key={key} id={id + index} hidden={hidden} className="min-w-0">
        {Array.isArray(item)
          ? <CodexTools tools={item} zh={zh} onInspect={onInspect} />
          : <MessageRow item={item} {...props} />}
      </div>
    );
  });
  // A subagent belongs to the turn. Inserting it after grouping keeps the
  // original command counts and any open command details intact.
  if (agents?.length) {
    const tools = rows.findIndex(Array.isArray);
    const index = tools >= 0 ? tools : rows.findIndex((row, i) => !Array.isArray(row) && row.role === "assistant" && !work[i]);
    content.splice(index < 0 ? content.length : index, 0,
      <div key={id + "-agents"} id={id + "-agents"} hidden={hidden} className="min-w-0">
        <CodexAgents agents={agents} zh={zh} />
      </div>
    );
  }
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <>
      {prompt && <MessageRow item={prompt} {...props} />}
      {timed && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={controlled.join(" ")}
          className="flex w-fit items-center gap-1 rounded text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => { onInspect(); setExpanded(!expanded); }}
        >
          {zh ? "用时 " : "Worked for "}{durationText(duration, zh)}
          <Chevron className="size-3.5" aria-hidden />
        </button>
      )}
      {content}
    </>
  );
}

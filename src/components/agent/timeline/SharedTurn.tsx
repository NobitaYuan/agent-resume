import { memo } from "react";
import { CircleAlert, CircleCheck, Paperclip } from "lucide-react";
import { Streamdown, type StreamdownProps } from "streamdown";
import { cn } from "@/lib/utils";
import type { AgentMessage } from "@/lib/desktopAgent";
import { AgentToolActivity } from "../AgentToolActivity";

// Agent output can contain untrusted material from local documents. Render
// Markdown text and structure only, without remote assets, HTML or active URLs.
const markdown: StreamdownProps = {
  allowedElements: [
    "p", "strong", "em", "del", "br", "hr", "blockquote", "ul", "ol", "li",
    "h1", "h2", "h3", "h4", "h5", "h6", "code", "pre", "a",
    "table", "thead", "tbody", "tr", "th", "td",
  ],
  skipHtml: true,
  remarkRehypeOptions: { allowDangerousHtml: false },
  rehypePlugins: [],
  urlTransform: () => null,
  controls: false,
  components: {
    a: ({ children }) => <span>{children}</span>,
    code: ({ children }) => <code className="rounded bg-muted px-1 font-mono text-xs">{children}</code>,
    pre: ({ children }) => <pre className="overflow-auto rounded-lg bg-muted p-3 leading-5">{children}</pre>,
  },
};

// IPC snapshots replace the entire message list. Keep completed Markdown
// blocks mounted as the current answer streams in.
const Message = memo(function Message({ text, role, status }: AgentMessage) {
  if (role === "user") {
    return <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-foreground/[0.055] px-3.5 py-2.5 text-foreground dark:bg-foreground/10">{text}</p>;
  }
  if (role === "assistant") {
    return (
      <Streamdown
        {...markdown}
        mode={status === "running" ? "streaming" : "static"}
        isAnimating={status === "running"}
        className="space-y-2 overflow-x-auto leading-6 [&_h1]:text-base [&_h2]:text-base [&_h3]:text-sm"
      >
        {text}
      </Streamdown>
    );
  }
  if (role === "system") {
    return <p className={cn("whitespace-pre-wrap text-xs leading-5", status === "failed" ? "text-destructive" : "text-muted-foreground")}>{text}</p>;
  }
  const failed = status === "failed";
  const Icon = failed ? CircleAlert : CircleCheck;
  return (
    <div className={cn(
      "flex items-start gap-2 text-xs leading-5",
      failed ? "text-destructive" : "rounded-lg bg-emerald-500/10 px-3 py-2 text-emerald-800 dark:text-emerald-300"
    )}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <span className="whitespace-pre-wrap">{text}</span>
    </div>
  );
});

// Keep visible messages and save receipts in order. The first call's ID
// anchors each disclosure as more tools and assistant text stream in.
export function timelineRows(messages: AgentMessage[], group = (_: AgentMessage) => "tool") {
  const rows: (AgentMessage | AgentMessage[])[] = [];
  for (const message of messages) {
    const previous = rows.at(-1);
    if (message.role !== "tool") rows.push(message);
    else if (Array.isArray(previous) && previous[0].provider === message.provider &&
      group(previous[0]) === group(message)) previous.push(message);
    else rows.push([message]);
  }
  return rows;
}

export interface TurnProps {
  zh: boolean;
  messages: AgentMessage[];
  streamingId?: string;
  onInspect: () => void;
}

export function MessageRow({ item, zh, streamingId, onInspect }: Omit<TurnProps, "messages"> & {
  item: AgentMessage | AgentMessage[];
}) {
  if (Array.isArray(item)) return <AgentToolActivity tools={item} zh={zh} onInspect={onInspect} />;
  return (
    <div data-agent-role={item.role} className="min-w-0">
      <Message id={item.id} role={item.role} text={item.text} status={item.id === streamingId ? "running" : item.status} />
      {item.role === "user" && item.attachments?.map(path => (
        <div key={path} title={path} className="ml-auto mt-1 flex w-fit max-w-[90%] items-center gap-1.5 text-xs text-muted-foreground">
          <Paperclip className="size-3 shrink-0" /><span className="truncate">{path}</span>
        </div>
      ))}
      {item.role === "user" && item.status === "failed" && (
        <p className="mt-1 text-right text-xs text-destructive">{zh ? "未发送" : "Not sent"}</p>
      )}
    </div>
  );
}

export function SharedTurn({ messages, ...props }: TurnProps) {
  return timelineRows(messages).map(item => (
    <MessageRow key={Array.isArray(item) ? item[0].id : item.id} item={item} {...props} />
  ));
}

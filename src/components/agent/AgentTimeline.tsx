import { memo, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, CircleAlert, CircleCheck, Loader2, MessagesSquare } from "lucide-react";
import { Streamdown, type StreamdownProps } from "streamdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentMessage } from "@/lib/desktopAgent";
import { AgentToolActivity } from "./AgentToolActivity";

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
function timelineRows(messages: AgentMessage[]) {
  const rows: (AgentMessage | AgentMessage[])[] = [];
  for (const message of messages) {
    const previous = rows.at(-1);
    if (message.role !== "tool") rows.push(message);
    else if (Array.isArray(previous)) previous.push(message);
    else rows.push([message]);
  }
  return rows;
}

interface TimelineProps {
  zh: boolean;
  messages: AgentMessage[];
  progress?: string;
  onPrompt?: (text: string) => void;
}

export function AgentTimeline({ zh, messages, progress, onPrompt }: TimelineProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);

  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (!scroller || !content.current) return;
    const adjustScroll = () => {
      if (follow) scroller.scrollTop = scroller.scrollHeight;
      // Expanding details pauses following. Resume if folding them back
      // brings the last line into view without a scroll event.
      else if (scroller.scrollHeight - scroller.scrollTop <= scroller.clientHeight + 1) setFollow(true);
    };
    const observer = new ResizeObserver(adjustScroll);
    observer.observe(scroller);
    observer.observe(content.current);
    adjustScroll();
    return () => observer.disconnect();
  }, [follow]);

  const prompts = zh
    ? ["检查简历里哪些表述缺少依据", "参考目录中的素材，精简项目经历"]
    : ["Which claims need more evidence?", "Shorten my projects using the files in this folder."];

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={viewport}
        role="log"
        aria-label={zh ? "对话记录" : "Conversation"}
        className="h-full overflow-y-auto overscroll-contain [overflow-anchor:none]"
        onScroll={({ currentTarget }) => {
          const { scrollHeight, scrollTop, clientHeight } = currentTarget;
          setFollow(scrollHeight - scrollTop - clientHeight < 36);
        }}
      >
        <div ref={content} className="flex min-h-full flex-col gap-4 p-4 text-sm [overflow-wrap:anywhere]">
          {!messages.length && !progress && (
            <div className="m-auto w-full max-w-xs py-4">
              <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-muted">
                <MessagesSquare className="size-5" />
              </div>
              <h2 className="text-base font-semibold">{zh ? "一起打磨这份简历" : "Work on this resume"}</h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                {zh ? "讨论求职方向，或请 Agent 结合当前目录里的素材修改简历。"
                  : "Discuss your goals or ask the Agent to edit your resume using files in this folder."}
              </p>
              {onPrompt && (
                <div className="mt-5 space-y-2">
                  {prompts.map(prompt => (
                    <Button
                      key={prompt}
                      variant="outline"
                      className="h-auto w-full justify-between whitespace-normal rounded-xl px-3 py-2.5 text-left text-xs font-normal leading-5"
                      onClick={() => onPrompt(prompt)}
                    >
                      {prompt}<ArrowUpRight className="text-muted-foreground" />
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
          {timelineRows(messages).map(item => Array.isArray(item) ? (
            <AgentToolActivity key={item[0].id} tools={item} zh={zh} onInspect={() => setFollow(false)} />
          ) : (
            <div key={item.id} data-agent-role={item.role}>
              <Message
                {...item}
                status={progress && item.role === "assistant" && item === messages.at(-1)
                  ? "running" : item.status}
              />
              {item.role === "user" && item.status === "failed" && (
                <p className="mt-1 text-right text-xs text-destructive">{zh ? "未发送" : "Not sent"}</p>
              )}
            </div>
          ))}
          {progress && (
            <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />{progress}
            </div>
          )}
        </div>
      </div>
      {!follow && (
        <Button
          variant="outline"
          size="icon"
          className="absolute bottom-2 left-1/2 size-8 -translate-x-1/2 rounded-full shadow"
          aria-label={zh ? "回到最新消息" : "Jump to latest"}
          onClick={() => setFollow(true)}
        >
          <ArrowDown />
        </Button>
      )}
    </div>
  );
}

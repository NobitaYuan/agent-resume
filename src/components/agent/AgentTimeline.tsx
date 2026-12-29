import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, Loader2, MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AgentMessage } from "@/lib/desktopAgent";
import { Conversation } from "./timeline/Conversation";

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
          <Conversation
            zh={zh}
            messages={messages}
            streamingId={progress && messages.at(-1)?.role === "assistant" ? messages.at(-1)?.id : undefined}
            onInspect={() => setFollow(false)}
          />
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

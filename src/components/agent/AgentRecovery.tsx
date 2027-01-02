import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DesktopChat } from "@/lib/desktopAgent";

type Props = { chat: Pick<DesktopChat, "lastRequest" | "send" | "connect">; zh: boolean; disabled: boolean };

export function AgentRecovery({ chat, zh, disabled }: Props) {
  const { lastRequest } = chat;
  return (
    <div className="space-y-2 text-xs leading-5 text-foreground">
      <p className="text-muted-foreground">
        {zh ? "依据历史继续会创建新上下文。下次发送时，Agent 将收到这段对话的近期文字。"
          : "Continuing from history starts a new context. Recent chat text will be shared with the Agent on your next message."}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={disabled}
          onClick={() => lastRequest ? chat.send(lastRequest) : chat.connect()}>
          <RotateCw />{lastRequest ? (zh ? "重试发送" : "Retry sending") : (zh ? "重试" : "Retry")}
        </Button>
        <Button size="sm" disabled={disabled} onClick={() => chat.connect(true)}>
          {zh ? "依据历史继续" : "Continue from history"}
        </Button>
      </div>
    </div>
  );
}

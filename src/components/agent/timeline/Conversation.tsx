import type { ComponentType } from "react";
import type { AgentMessage, AgentProvider } from "@/lib/desktopAgent";
import { SharedTurn, type TurnProps } from "./SharedTurn";
import { CodexTurn } from "./codex/CodexTurn";

// Select from each historical turn, never the current composer selection.
// Providers without a custom renderer keep the standard tool disclosure.
const renderers: Partial<Record<AgentProvider, ComponentType<TurnProps>>> = { codex: CodexTurn };

function partition(messages: AgentMessage[]) {
  const turns: { provider?: AgentProvider; messages: AgentMessage[] }[] = [];
  for (const message of messages) {
    const provider = message.activity?.provider ?? message.provider;
    let turn = turns.at(-1);
    if (!turn || message.role === "user" || (provider && turn.provider && provider !== turn.provider)) {
      turn = { provider, messages: [] };
      turns.push(turn);
    }
    turn.provider ??= provider;
    turn.messages.push(message);
  }
  return turns;
}

export function Conversation({ messages, ...props }: TurnProps) {
  return partition(messages).map(turn => {
    const Renderer = (turn.provider && renderers[turn.provider]) || SharedTurn;
    return <Renderer key={turn.messages[0].id} messages={turn.messages} {...props} />;
  });
}

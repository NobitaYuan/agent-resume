import { create } from "zustand";
import type { FileRecord, NameChoice, NamedResult, NamePrompt } from "../../desktop/bridge.cjs";

export interface NameQuestion {
  prompt: NamePrompt;
  decide: (choice?: NameChoice) => void;
}

// Prompts are outside individual routes so leaving a workbench can wait for
// the same decision as autosave. A second operation must not replace the first.
export const useNameQuestions = create<{ pending: NameQuestion[] }>(() => ({ pending: [] }));

function ask(prompt: NamePrompt) {
  return new Promise<NameChoice | undefined>(resolve => {
    const question: NameQuestion = {
      prompt,
      decide(choice) {
        useNameQuestions.setState(s => ({ pending: s.pending.filter(item => item !== question) }));
        resolve(choice);
      },
    };
    useNameQuestions.setState(s => ({ pending: [...s.pending, question] }));
  });
}

export async function withNameChoice(
  attempt: (choice: NameChoice) => Promise<NamedResult | null>,
): Promise<FileRecord | null | undefined> {
  let choice: NameChoice = {};
  for (;;) {
    const result = await attempt(choice);
    if (!result || !("kind" in result)) return result;
    const decision = await ask(result);
    if (!decision) return undefined;
    choice = { ...choice, ...decision };
  }
}

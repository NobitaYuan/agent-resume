import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { useRouter } from "@/lib/navigation";
import { sendFirstTurn, type FirstTurnPreferences } from "@/lib/desktopFirstTurn";
import { createDesktopResume, openExisting, openResume, useDesktopResumes } from "@/lib/desktopResumes";
import type { StagedMaterial } from "../../../../../desktop/bridge.cjs";
import type { ResumeSelection } from "./CreateResumeModal";
import { detectAgents, useDashboardAgents } from "../useDashboardAgents";

interface Draft {
  text: string;
  attachments: StagedMaterial[];
  selection: ResumeSelection;
  preferences?: FirstTurnPreferences;
  bindingId?: string;
  busy?: "adding" | "sending";
  error?: string;
}

// Retain a pending message across dashboard navigation, but never persist
// text, picker tokens or attachment names in browser storage or a resume.
const blank = (): Draft => ({ text: "", attachments: [], selection: { templateId: null, title: "" } });
const useDraft = create<Draft>(blank);
const update = useDraft.setState;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

async function add(source: File[] | "file" | "folder") {
  if (useDraft.getState().busy) return;
  const api = window.agentResume!.materials;
  update({ busy: "adding", error: undefined });
  try {
    const items = await (Array.isArray(source) ? api.stage(source) : api.choose(source));
    update(({ attachments }) => ({ attachments: [...attachments, ...items] }));
  } catch (error) {
    update({ error: message(error) });
  } finally {
    update({ busy: undefined });
  }
}

async function remove(token: string) {
  if (useDraft.getState().busy) return;
  update(({ attachments }) => ({ attachments: attachments.filter(item => item.token !== token), error: undefined }));
  await window.agentResume!.materials.release([token]).catch(error => update({ error: message(error) }));
}

export function useFirstTurn(zh: boolean) {
  const draft = useDraft();
  const { agents } = useDashboardAgents();
  const preferences = draft.preferences ?? { provider: agents.find(info => info.available)?.provider ?? "codex" };
  const selected = agents.find(info => info.provider === preferences.provider);
  const [missingAgent, setMissingAgent] = useState(false);
  const router = useRouter();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function send() {
    const { text, selection, attachments, bindingId, busy } = useDraft.getState();
    if (!text.trim() || busy) return;
    const { choice, templateId, title, includeExamples } = selection;
    setMissingAgent(false);
    // Keep the displayed provider fixed if rediscovery changes availability
    // between a click and the creation of this conversation.
    update({ busy: "sending", error: undefined, preferences });
    try {
      const agent = (await detectAgents()).find(info => info.provider === preferences.provider);
      if (!mounted.current) return;
      if (!agent?.available) {
        setMissingAgent(true);
        return;
      }
      // After a copy failure the directory already exists. Retry against
      // that exact binding, even if the default location was changed later.
      const id = bindingId ? await openResume(bindingId)
        : choice?.state === "existing" ? await openExisting(choice)
        : await createDesktopResume(templateId, choice, title || undefined, { includeExamples });
      if (!id) return;
      update({ bindingId: id });
      const binding = useDesktopResumes.getState().bindings[id];
      if (binding?.status !== "ok") {
        throw new Error(binding?.error || (zh ? "请重新选择简历。" : "Choose the resume again."));
      }
      await sendFirstTurn(id, text.trim(), attachments.map(item => item.token), preferences);
      // Parameters (in particular any explicit permission change) apply to
      // this conversation only, not the next resume started from the dashboard.
      update({ ...blank(), preferences: { provider: preferences.provider }, busy: "sending" }, true);
      if (mounted.current) await router.push({ to: "/app/workbench/$id", params: { id } });
    } catch (error) {
      update({ error: message(error) });
    } finally {
      update({ busy: undefined });
    }
  }

  return {
    ...draft, agents, preferences, add, remove, send,
    error: draft.error || (missingAgent && !selected?.available
      ? selected?.detail || (zh ? "未检测到所选 Agent，请安装或切换后重试。" : "Install the selected Agent or choose another one.")
      : undefined),
    setText: (text: string) => update({ text }),
    setPreferences: (preferences: FirstTurnPreferences) => update({ preferences, error: undefined }),
    select: (selection: ResumeSelection) => update({ selection, bindingId: undefined, error: undefined }),
  };
}

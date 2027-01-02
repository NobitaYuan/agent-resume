import { create } from "zustand";
import type { Binding as DirectoryBinding, DefaultLocation, DirectoryChoice, FileRecord, VersionInfo } from "../../desktop/bridge.cjs";
import type { ResumeData } from "@/types/resume";
import { useResumeStore } from "@/store/useResumeStore";
import { clearHistoryGroup } from "@/store/resumeHistory";
import { RESUME_DOC_PREFIX, RESUME_INDEX_KEY, RESUME_STORAGE_KEY } from "@/store/resumePersistence";
import { getPreferredLocale } from "@/i18n/runtime";
import { blankResumeState, blankResumeStateEn, initialResumeState, initialResumeStateEn } from "@/config/initialResumeData";
import { DEFAULT_TEMPLATES } from "@/config";
import { useNameQuestions, withNameChoice } from "./desktopNaming";
import { isDesktopApp } from "./desktop";

export type { DirectoryChoice, VersionInfo };
export { safeName as resumeFolderName } from "../../desktop/main/folder-name.cjs";
export type Binding = DirectoryBinding & { revision: number };
export type SaveState = { state: "saving" | "saved" | "failed"; error?: string };
type LibraryState = {
  defaultLocation?: DefaultLocation;
  bindings: Record<string, Binding>;
  saves: Record<string, SaveState>;
  agentChange?: { id: string; sections: string[] };
  ready: boolean;
  error?: string;
  legacyCount: number;
};

export const useDesktopResumes = create<LibraryState>(() => ({
  bindings: {}, saves: {}, ready: false, legacyCount: 0,
}));

const files = () => window.agentResume!.resumes;
const state = useDesktopResumes.getState;
const update = useDesktopResumes.setState;
const store = useResumeStore.getState;
const message = (error: unknown) => error instanceof Error ? error.message : "简历操作失败";

interface Edit {
  base: ResumeData;
  edited: ResumeData;
  resetHistory?: boolean;
  agentSections?: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
}
const edits = new Map<string, Edit>();
let applying = false;

function status(id: string, value: SaveState) {
  update(s => ({ saves: { ...s.saves, [id]: value } }));
}

// The editor and route use the binding ID. The native document ID stays on
// disk and in exported JSON, even when several files contain the same ID.
function accept(record: FileRecord, resetHistory = false) {
  const { bindingId: id, document, agentSections, ...meta } = record;
  if ((state().bindings[id]?.revision ?? -1) > record.revision) return id;
  update(s => ({ bindings: { ...s.bindings, [id]: { bindingId: id, ...meta } } }));
  if (!document) return id;
  const pending = edits.get(id);
  if (pending) {
    // Undo snapshots contain the entire document. An older one must not undo
    // external changes made while the user's own input is still pending.
    if (resetHistory) {
      pending.resetHistory = true;
      clearHistoryGroup(id);
      useResumeStore.setState(s => ({
        history: { ...s.history, [id]: [] }, future: { ...s.future, [id]: [] },
      }));
    }
    // Publish only when the preview can show the committed value. Let the
    // existing field-level save merge any keystrokes already in flight.
    if (agentSections?.length && store().activeResumeId === id) {
      pending.agentSections ??= new Set();
      for (const section of agentSections) pending.agentSections.add(section);
      if (!pending.running) void flushDesktopResume(id).catch(() => {});
    }
    return id;
  }

  const resume = { ...document as ResumeData, id };
  const previous = store().resumes[id];
  if (previous) {
    if (resume.menuSections.some(section => section.id === previous.activeSection)) {
      resume.activeSection = previous.activeSection;
    }
    resume.draggingProjectId = previous.draggingProjectId;
  }
  if (resetHistory) clearHistoryGroup(id);
  applying = true;
  try {
    useResumeStore.setState(s => ({
      resumes: { ...s.resumes, [id]: resume },
      activeResume: s.activeResumeId === id ? resume : s.activeResume,
      history: resetHistory ? { ...s.history, [id]: [] } : s.history,
      future: resetHistory ? { ...s.future, [id]: [] } : s.future,
    }));
  } finally { applying = false; }
  status(id, { state: "saved" });
  if (agentSections?.length && store().activeResumeId === id) {
    update({ agentChange: { id, sections: agentSections } });
  }
  return id;
}

function enqueue(id: string, previous: ResumeData, current: ResumeData) {
  const edit = edits.get(id) ?? { base: previous, edited: current };
  clearTimeout(edit.timer);
  edit.edited = current;
  edits.set(id, edit);
  status(id, { state: "saving" });
  edit.timer = setTimeout(() => { void flushDesktopResume(id).catch(() => {}); }, 450);
}

function listenToEdits() {
  // Includes undo/redo and batch reordering. Changing tabs is UI state only.
  return useResumeStore.subscribe((next, previous) => {
    if (applying || next.resumes === previous.resumes) return;
    for (const [id, resume] of Object.entries(next.resumes)) {
      const before = previous.resumes[id];
      if (!before || before === resume || !state().bindings[id]) continue;
      const changed = (Object.keys(resume) as (keyof ResumeData)[]).some(key =>
        key !== "activeSection" && key !== "draggingProjectId" && key !== "updatedAt" &&
        before[key] !== resume[key]);
      if (changed) enqueue(id, before, resume);
    }
  });
}

export async function flushDesktopResume(id: string): Promise<void> {
  const edit = edits.get(id);
  if (!edit) return;
  clearTimeout(edit.timer);
  if (edit.running) {
    await edit.running;
    return flushDesktopResume(id);
  }
  const sent = edit.edited;
  status(id, { state: "saving" });
  edit.running = withNameChoice(name => files().save(id, edit.base, sent, name)).then(async result => {
    if (edits.get(id) !== edit) return;
    // Cancelling a rename must not discard other fields in this autosave.
    const record = result ?? await files().save(id, edit.base, { ...sent, title: edit.base.title });
    if ("kind" in record) throw new Error("请重新确认名称。");
    if (!result || (record.document as ResumeData).title !== sent.title) edit.resetHistory = true;
    // New keystrokes may arrive while waiting on disk. Only the difference
    // from the submitted value belongs to the next write.
    if (sent === edit.edited) edits.delete(id);
    else edit.base = sent;
    accept(edit.agentSections && sent === edit.edited
      ? { ...record, agentSections: Array.from(edit.agentSections) }
      : record, edit.resetHistory);
  }).catch(error => {
    status(id, { state: "failed", error: message(error) });
    throw error;
  }).finally(() => { edit.running = undefined; });
  await edit.running;
  if (edits.get(id) === edit) await flushDesktopResume(id);
}

export async function flushDesktopEdits() {
  await Promise.all(Array.from(edits.keys(), flushDesktopResume));
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (useNameQuestions.getState().pending.length) {
    event.preventDefault();
    event.returnValue = true;
    return;
  }
  for (const [id, edit] of Array.from(edits)) {
    try {
      clearTimeout(edit.timer);
      const record = window.agentResume!.saveBeforeUnload(id, edit.base, edit.edited);
      edits.delete(id);
      accept(record, edit.resetHistory);
    } catch (error) {
      event.preventDefault();
      event.returnValue = true;
      status(id, { state: "failed", error: message(error) });
    }
  }
}

function legacyDocuments(): Record<string, unknown> {
  const old = localStorage.getItem(RESUME_STORAGE_KEY);
  if (old) return JSON.parse(old).state.resumes;
  const index = localStorage.getItem(RESUME_INDEX_KEY);
  if (!index) return {};
  return Object.fromEntries(JSON.parse(index).ids.map((id: string) => {
    // A damaged P1 record must not prevent migration of the other cards.
    const raw = localStorage.getItem(RESUME_DOC_PREFIX + id);
    try { return [id, JSON.parse(raw ?? "null")]; }
    catch { return [id, null]; }
  }));
}

export async function migrateDesktopResumes() {
  const legacy = legacyDocuments();
  const ids = await files().pendingLegacy(Object.keys(legacy));
  const failures: string[] = [];
  for (const id of ids) {
    try {
      if (!legacy[id]) throw new Error("旧版简历数据缺失或损坏，原数据已保留。");
      const record = await withNameChoice(name => files().migrate(id, legacy[id], name));
      if (record === undefined) break;
      if (record) accept(record);
    } catch (error) { failures.push(message(error)); }
  }
  update({ legacyCount: (await files().pendingLegacy(ids)).length });
  if (failures.length) throw new Error(failures[0]);
}

let startup: Promise<void> | undefined;
async function initialize() {
  const stopEvents = window.agentResume!.onResumeChange(record => {
    if (state().bindings[record.bindingId]) accept(record, record.status === "ok");
  });
  const stopEdits = listenToEdits();
  window.addEventListener("beforeunload", beforeUnload);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("beforeunload", beforeUnload);
    stopEvents();
    stopEdits();
    void flushDesktopEdits().catch(() => {});
  });
  try {
    const [records, defaultLocation] = await Promise.all([files().list(), files().defaultLocation()]);
    for (const record of records) accept(record);
    update({ ready: true, defaultLocation });
    const ids = await files().pendingLegacy(Object.keys(legacyDocuments()));
    update({ legacyCount: ids.length });
  } catch (error) { update({ error: message(error), ready: true }); }
}

export function startDesktopResumes() {
  if (!isDesktopApp()) return Promise.resolve();
  return startup ??= initialize();
}

export const chooseDirectory = (purpose: "create" | "import" | "default") => files().choose(purpose);
export async function saveDefaultLocation(choice: DirectoryChoice | null) {
  const defaultLocation = await files().setDefaultLocation(choice?.token ?? null);
  update({ defaultLocation });
}
export const openExisting = async (choice: DirectoryChoice) => accept(await files().open(choice.token), true);
export const openResume = async (id: string) => accept(await files().refresh(id));
export const revealDirectory = (id: string) => files().reveal(id);
export const copyDirectoryPath = (id: string) => files().copyPath(id);
export const listVersions = (id: string) => files().versions(id);
export const getVersion = async (id: string, version: number) => await files().version(id, version) as ResumeData;

// Share the desktop preview's placeholders with explicitly requested samples.
// Only the section labels come from the upstream demonstration resume.
export function desktopTemplateExample(english: boolean): Omit<ResumeData, "id" | "createdAt" | "updatedAt" | "templateId"> {
  const blank = english ? blankResumeStateEn : blankResumeState;
  const { menuSections } = english ? initialResumeStateEn : initialResumeState;
  return {
    ...blank,
    menuSections: menuSections.map(section => ({ ...section })),
    basic: {
      ...blank.basic, name: english ? "Example Name" : "示例姓名",
      title: english ? "Example Job Title" : "示例职位",
    },
    skillContent: english ? "<p>Example skills · List skills relevant to the role.</p>" : "<p>示例技能 · 列出与目标岗位相关的技能。</p>",
    experience: [{
      id: "example-experience", company: english ? "Example Technology Ltd." : "示例科技有限公司",
      position: english ? "Example Position" : "示例岗位", date: "", visible: true,
      details: english ? "<p>Layout example · Describe your responsibilities here.</p>" : "<p>排版示例 · 在这里简述你的工作职责。</p>",
    }],
    projects: [{
      id: "example-project", name: english ? "Example Project" : "示例项目",
      role: english ? "Example Role" : "示例角色", date: "", visible: true,
      description: english ? "<p>Layout example · Describe the problem and your contribution.</p>" : "<p>排版示例 · 写明项目解决的问题和你的贡献。</p>",
    }],
    education: [{
      id: "example-education", school: english ? "Example School" : "示例学校",
      major: english ? "Example Major" : "示例专业", degree: "", startDate: "", endDate: "", visible: true,
    }],
  };
}

export async function createDesktopResume(templateId: string | null, choice?: DirectoryChoice, title?: string,
    { color, includeExamples }: { color?: string; includeExamples?: boolean } = {}) {
  const english = getPreferredLocale() === "en";
  const template = DEFAULT_TEMPLATES.find(item => item.id === templateId);
  const base = template && includeExamples ? desktopTemplateExample(english) : english ? blankResumeStateEn : blankResumeState;
  const data = {
    ...base, title: title || (english ? "Untitled resume" : "未命名简历"),
    templateId: template?.id ?? DEFAULT_TEMPLATES[0].id,
    basic: template ? { ...base.basic, layout: template.basic.layout } : base.basic,
    globalSettings: template ? {
      ...base.globalSettings, themeColor: color || template.colorScheme.primary,
      sectionSpacing: template.spacing.sectionGap, paragraphSpacing: template.spacing.itemGap,
      pagePadding: template.spacing.contentPadding,
    } : base.globalSettings,
  };
  const record = await withNameChoice(name => files().create(data, choice?.token, name));
  return record && accept(record);
}

export async function importDesktopResume(file: File, choice?: DirectoryChoice) {
  const text = await file.text();
  const record = await withNameChoice(name => files().importJson(text, choice?.token, name));
  return record && accept(record);
}

export async function duplicateDesktopResume(id: string, materials: boolean) {
  await flushDesktopResume(id);
  const record = await withNameChoice(name => files().copy(id, materials, name));
  return record && accept(record);
}

export async function exportDesktopJson(id: string) {
  await flushDesktopResume(id);
  return files().exportJson(id);
}

export async function renameDesktopResume(id: string, title: string) {
  await flushDesktopResume(id);
  const base = store().resumes[id];
  const record = await withNameChoice(name => files().save(id, base, { ...base, title }, name));
  if (!record) return false;
  accept(record, true);
  return true;
}

export async function removeDesktopResume(id: string, trashDirectory?: string) {
  await flushDesktopResume(id);
  await files().remove(id, trashDirectory);
  const { [id]: binding, ...bindings } = state().bindings;
  const { [id]: save, ...saves } = state().saves;
  update({ bindings, saves });
  clearHistoryGroup(id);
  useResumeStore.setState(s => {
    const { [id]: removed, ...resumes } = s.resumes;
    const { [id]: undo, ...history } = s.history;
    const { [id]: redo, ...future } = s.future;
    return { resumes, history, future,
      ...(s.activeResumeId === id ? { activeResumeId: null, activeResume: null } : {}) };
  });
}

export async function relocateDesktopResume(id: string) {
  const record = await files().relocate(id);
  if (record) {
    accept(record, true);
    await flushDesktopResume(id);
  }
}

export async function retryDesktopResume(id: string) {
  accept(await files().refresh(id));
  await flushDesktopResume(id);
  const binding = state().bindings[id];
  if (binding.status !== "ok") throw new Error(binding.error);
}

async function replaceLocal(id: string, read: () => Promise<FileRecord | null | undefined>) {
  const edit = edits.get(id);
  if (edit) {
    clearTimeout(edit.timer);
    await edit.running?.catch(() => {});
  }
  let record: FileRecord | null | undefined;
  try { record = await read(); }
  catch (error) {
    if (edit && edits.get(id) === edit) status(id, { state: "failed", error: message(error) });
    throw error;
  }
  if (!record) return false;
  if (edits.get(id) === edit) edits.delete(id);
  accept(record, true);
  return true;
}

export const discardDesktopChanges = async (id: string) => { await replaceLocal(id, () => files().refresh(id)); };
export const restoreVersion = (id: string, version: number) =>
  replaceLocal(id, () => withNameChoice(name => files().restore(id, version, name)));

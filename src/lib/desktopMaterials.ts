import type { MaterialEntry } from "../../desktop/bridge.cjs";

export type { MaterialEntry };

const internalDrag = "application/x-agentresume-material";

export function writeMaterialDrag(data: DataTransfer, id: string, entry: MaterialEntry) {
  data.effectAllowed = "copy";
  data.setData(internalDrag, JSON.stringify({ id, entry }));
}

export function hasMaterialDrag(data: DataTransfer) {
  return data.types.includes(internalDrag);
}

export function readMaterialDrag(data: DataTransfer, id: string): MaterialEntry | undefined {
  try {
    const item = JSON.parse(data.getData(internalDrag));
    if (item.id === id && typeof item.entry?.path === "string" && item.entry.path &&
        (item.entry.kind === "file" || item.entry.kind === "folder")) return item.entry;
  } catch { /* An external drag can advertise the same MIME type. */ }
}

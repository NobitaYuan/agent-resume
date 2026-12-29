// Shared by the save-location preview and the native file service.
export function safeName(title = "") {
  const name = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 80).replace(/[. ]+$/, "");
  return !name || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ? "简历" : name;
}

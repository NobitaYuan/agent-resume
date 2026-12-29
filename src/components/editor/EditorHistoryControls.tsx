import { useEffect, useRef, useState } from "react";
import { ChevronDown, History, Redo2, Undo2 } from "lucide-react";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { isDesktopApp } from "@/lib/desktop";
import { useDesktopResumes } from "@/lib/desktopResumes";
import { useResumeStore } from "@/store/useResumeStore";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuShortcut, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ResumeHistoryDialog } from "./ResumeHistoryDialog";

const menuItemClass = "cursor-pointer gap-2.5 rounded-lg px-3 py-2 focus:bg-blue-50 focus:text-blue-700 dark:focus:bg-blue-400/10 dark:focus:text-blue-200";

export function EditorHistoryControls({ id }: { id: string | null }) {
  const desktop = isDesktopApp();
  const zh = useLocale() === "zh";
  const t = useTranslations("richEditor");
  const undo = useResumeStore(state => state.undo);
  const redo = useResumeStore(state => state.redo);
  const canUndo = useResumeStore(state => state.canUndo());
  const canRedo = useResumeStore(state => state.canRedo());
  const status = useDesktopResumes(state => id ? state.bindings[id]?.status : undefined);
  const unsaved = useDesktopResumes(state => !!id && state.saves[id]?.state === "failed");
  const [historyOpen, setHistoryOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) {
        return false;
      }

      return (
        target.isContentEditable ||
        target.closest("[contenteditable='true']") ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      );
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const isModifierPressed = event.metaKey || event.ctrlKey;
      if (!isModifierPressed || isEditableTarget(event.target)) {
        return;
      }
      if (desktop && document.querySelector('[role="dialog"], [role="alertdialog"]')) return;

      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
        return;
      }

      if (key === "y" || (key === "z" && event.shiftKey)) {
        event.preventDefault();
        redo();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [desktop, undo, redo]);

  const mac = desktop && navigator.platform.startsWith("Mac");
  const actions = [
    { label: t("undo"), Icon: Undo2, run: undo, enabled: canUndo, shortcut: mac ? "⌘Z" : "Ctrl+Z" },
    { label: t("redo"), Icon: Redo2, run: redo, enabled: canRedo, shortcut: mac ? "⇧⌘Z" : "Ctrl+Y" },
  ];

  if (!desktop) {
    return (
      <div className="hidden items-center gap-1 md:flex">
        <TooltipProvider delayDuration={100}>
          {actions.map(({ label, Icon, run, enabled }) => (
            <Tooltip key={label}>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={run}
                  disabled={!enabled} aria-label={label}>
                  <Icon />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{label}</TooltipContent>
            </Tooltip>
          ))}
        </TooltipProvider>
      </div>
    );
  }

  return (
    <>
      {/* Only the version dialog should lock the rest of the window. The menu
          can still be animating out when the dialog opens and closes. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost"
            className="group gap-2 rounded-xl px-3 hover:bg-white data-[state=open]:bg-white dark:hover:bg-card dark:data-[state=open]:bg-card">
            <History />
            {zh ? "历史版本" : "Version history"}
            <ChevronDown className="opacity-70 transition-transform group-data-[state=open]:rotate-180" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={8}
          className="w-52 rounded-xl bg-white p-1.5 shadow-lg dark:bg-popover"
          onCloseAutoFocus={event => { if (historyOpen) event.preventDefault(); }}>
          {actions.map(({ label, Icon, run, enabled, shortcut }) => (
            <DropdownMenuItem key={label} disabled={!enabled} onSelect={run} className={menuItemClass}>
              <Icon />
              {label}
              <DropdownMenuShortcut aria-hidden="true" className="tracking-normal">
                {shortcut}
              </DropdownMenuShortcut>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator className="mx-1 bg-border" />
          <DropdownMenuItem disabled={!status} onSelect={() => setHistoryOpen(true)} className={menuItemClass}>
            <History />
            {zh ? "查看历史版本" : "View version history"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {historyOpen && id && status && (
        <ResumeHistoryDialog
          id={id}
          status={status}
          unsaved={unsaved}
          onClose={() => setHistoryOpen(false)}
          onCloseAutoFocus={event => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}

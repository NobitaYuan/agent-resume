import React, { useEffect, useState } from "react";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import {
  AlertCircle,
  Bot,
  ShieldCheck,
  ShieldAlert,
  Edit2,
  Eye,
} from "lucide-react";
import { motion } from "framer-motion";
import { useRouter } from "@/lib/navigation";
import { isDesktopApp } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import PdfExport from "../shared/PdfExport";
import { useResumeStore } from "@/store/useResumeStore";
import { useGrammarStore } from "@/store/useGrammarStore";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { getFileHandle, getConfig } from "@/utils/fileSystem";
import { DesktopFileActions } from "./DesktopFileActions";
import { EditorHistoryControls } from "./EditorHistoryControls";

const LazyGrammarCheckDrawer = React.lazy(() =>
  import("./grammar/GrammarCheckDrawer").then((mod) => ({
    default: mod.GrammarCheckDrawer,
  }))
);

interface EditorHeaderProps {
  isMobile?: boolean;
  agentOpen?: boolean;
  onToggleAgent?: () => void;
  onExpandPreview?: () => void;
}

export function EditorHeader({ isMobile, agentOpen, onToggleAgent, onExpandPreview }: EditorHeaderProps) {
  const desktop = isDesktopApp();
  const locale = useLocale();
  const resumeId = useResumeStore((state) => state.activeResumeId);
  const resumeTitle = useResumeStore((state) => state.activeResume?.title);
  const updateResumeTitle = useResumeStore((state) => state.updateResumeTitle);
  const [titleDraft, setTitleDraft] = useState<string>();
  const titleInput = React.useRef<HTMLInputElement>(null);
  const cancelTitle = React.useRef(false);
  useEffect(() => {
    if (!desktop) return;
    setTitleDraft(undefined);
    // Commit a focused field before the desktop's final synchronous save.
    const finishTitle = () => titleInput.current?.blur();
    window.addEventListener("beforeunload", finishTitle, true);
    return () => window.removeEventListener("beforeunload", finishTitle, true);
  }, [desktop, resumeId]);
  const errorCount = useGrammarStore((state) => desktop ? 0 : state.errors.length);
  const [grammarDrawerMounted, setGrammarDrawerMounted] = useState(false);
  const router = useRouter();
  const t = useTranslations();

  useEffect(() => {
    if (errorCount > 0) {
      setGrammarDrawerMounted(true);
    }
  }, [errorCount]);

  useEffect(() => {
    if (desktop) return;
    const handleOpenDrawer = () => setGrammarDrawerMounted(true);
    document.addEventListener("open-grammar-drawer", handleOpenDrawer);
    return () => {
      document.removeEventListener("open-grammar-drawer", handleOpenDrawer);
    };
  }, [desktop]);

  const [backupConfigured, setBackupConfigured] = useState<boolean | null>(null);
  const [backupPath, setBackupPath] = useState<string>("");

  useEffect(() => {
    if (desktop) return;
    const checkBackup = async () => {
      try {
        const handle = await getFileHandle("syncDirectory");
        const path = await getConfig("syncDirectoryPath");
        setBackupConfigured(!!handle);
        setBackupPath(path || "");
      } catch {
        setBackupConfigured(false);
      }
    };
    checkBackup();
  }, [desktop]);

  return (
    <motion.header
      className="sticky top-0 z-10 h-16 shrink-0 border-b bg-background"
      initial={{ y: -100 }}
      animate={{ y: 0 }}
    >
      <div className="flex h-full items-center justify-between pl-6 pr-4">
        <div className="flex items-center space-x-4 scrollbar-hide">
          <motion.div
            className="flex items-center space-x-2 shrink-0 cursor-pointer"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => {
              router.push("/app/dashboard/resumes");
            }}
          >
            <span className="text-lg font-semibold">{desktop ? "AgentResume" : t("common.title")}</span>
          </motion.div>

          <span className="text-muted-foreground/30 hidden md:inline-block font-light">/</span>

          <div className="relative hidden md:flex items-center group">
            <Input
              ref={titleInput}
              key={resumeId || "resume-title"}
              {...(desktop ? {
                value: titleDraft ?? resumeTitle ?? "",
                onChange: (event: React.ChangeEvent<HTMLInputElement>) => setTitleDraft(event.target.value),
                onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                  if (event.nativeEvent.isComposing || !["Enter", "Escape"].includes(event.key)) return;
                  event.preventDefault();
                  cancelTitle.current = event.key === "Escape";
                  event.currentTarget.blur();
                },
              } : { defaultValue: resumeTitle || "" })}
              onBlur={(e) => {
                if (!desktop) return updateResumeTitle(e.target.value || "未命名简历");
                const title = e.target.value.trim() || (locale === "en" ? "Untitled resume" : "未命名简历");
                if (!cancelTitle.current && titleDraft !== undefined && title !== resumeTitle &&
                    resumeId === useResumeStore.getState().activeResumeId) {
                  updateResumeTitle(title);
                }
                cancelTitle.current = false;
                setTitleDraft(undefined);
              }}
              className={cn(
                "w-56 text-sm h-8 border-transparent transition-colors px-2.5 py-1 pr-8 shadow-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:border-border rounded-md font-medium text-foreground/90 hover:text-foreground",
                desktop
                  ? "bg-transparent hover:border-border hover:bg-white focus:bg-white dark:hover:bg-card dark:focus:bg-card"
                  : "bg-muted/30 hover:bg-muted/60 focus:bg-background"
              )}
              placeholder={desktop && locale === "en" ? "Resume title" : "简历名称"}
            />
            <Edit2 className="w-3.5 h-3.5 absolute right-2.5 text-muted-foreground/40 pointer-events-none transition-colors group-hover:text-muted-foreground/80" />
          </div>

          {/* Backup Status Badge */}
          {backupConfigured !== null && (
            <TooltipProvider delayDuration={100}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <motion.div
                    className={`
                      hidden md:flex items-center gap-1.5 px-2 py-1 rounded-md cursor-pointer
                      text-xs font-medium transition-colors ml-2
                      ${backupConfigured
                        ? "text-emerald-600/80 hover:bg-emerald-100/50 dark:text-emerald-500/80 dark:hover:bg-emerald-900/30"
                        : "text-amber-600/80 hover:bg-amber-100/50 dark:text-amber-500/80 dark:hover:bg-amber-900/30"
                      }
                    `}
                    initial={{ opacity: 0, x: -5 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.3, duration: 0.3 }}
                    onClick={() => router.push("/app/dashboard/settings")}
                  >
                    {backupConfigured ? (
                      <>
                        <ShieldCheck className="w-4 h-4" />
                        <span>{t("previewDock.backup.configured")}</span>
                      </>
                    ) : (
                      <>
                        <motion.div
                          animate={{ scale: [1, 1.15, 1] }}
                          transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
                          className="relative"
                        >
                          <ShieldAlert className="w-4 h-4" />
                          <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-amber-500" />
                        </motion.div>
                        <span>{t("previewDock.backup.notConfigured")}</span>
                      </>
                    )}
                  </motion.div>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={8} className="max-w-[240px]">
                  {backupConfigured ? (
                    <div className="flex flex-col gap-0.5">
                      <span className="text-xs font-medium">{t("previewDock.backup.configured")}</span>
                      <span className="text-[10px] text-muted-foreground truncate">{backupPath}</span>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      <span className="text-xs font-medium">{t("previewDock.backup.notConfigured")}</span>
                      <span className="text-[10px] text-muted-foreground">{t("previewDock.backup.clickToConfigure")}</span>
                    </div>
                  )}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
        </div>

        {desktop && resumeId && <DesktopFileActions key={resumeId} id={resumeId} />}

        <div className="flex shrink-0 items-center gap-2.5">
          {grammarDrawerMounted && (
            <React.Suspense fallback={null}>
              <LazyGrammarCheckDrawer />
            </React.Suspense>
          )}
          {errorCount > 0 && (
             <div 
                className="flex items-center space-x-1 cursor-pointer animate-pulse"
                onClick={() => document.dispatchEvent(new CustomEvent('open-grammar-drawer'))}
             >
                  <AlertCircle className="w-4 h-4 text-red-500" />
                  <span className="text-sm text-red-500">
                    {t("grammarCheck.found_issues", { count: errorCount })}
                  </span>
             </div>
          )}

          {onExpandPreview && (
            <Button
              variant="outline"
              size="sm"
              aria-label={locale === "zh" ? "展开预览" : "Show preview"}
              onClick={onExpandPreview}
            >
              <Eye />
              <span className="hidden xl:inline">{locale === "zh" ? "展开预览" : "Show preview"}</span>
            </Button>
          )}
          <EditorHistoryControls key={resumeId} id={resumeId} />
          {onToggleAgent && (
            <Button
              variant={agentOpen ? "default" : "outline"}
              className={cn(
                "rounded-xl border px-4",
                agentOpen ? "border-transparent" : "border-primary bg-transparent text-primary hover:bg-transparent hover:text-primary hover:shadow-sm"
              )}
              aria-label={agentOpen
                ? (locale === "en" ? "Collapse Agent chat" : "收起 Agent 对话")
                : (locale === "en" ? "Open Agent chat" : "打开 Agent 对话")}
              aria-expanded={agentOpen}
              onClick={onToggleAgent}
            >
              <Bot className="!size-[18px]" />
              Agent
            </Button>
          )}
          <PdfExport />
        </div>
      </div>
    </motion.header>
  );
}

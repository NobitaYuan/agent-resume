import React, { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import {
    Dialog,
    DialogContent,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { DEFAULT_TEMPLATES } from "@/config";
import { initialResumeState } from "@/config/initialResumeData";
import ResumeTemplateComponent from "@/components/templates";
import { useTemplateSnapshots } from "@/hooks/useTemplateSnapshots";
import type { Translator } from "@/i18n/compat/utils";
import type { ResumeData } from "@/types/resume";
import type { ResumeTemplate } from "@/types/template";
import { ChevronLeft, FilePlus, Sparkles, X } from "lucide-react";
import { isDesktopApp } from "@/lib/desktop";
import { desktopTemplateExample, type DirectoryChoice } from "@/lib/desktopResumes";
import { DesktopLocation, useDesktopLocation } from "./DesktopLocation";

export interface ResumeSelection {
    title: string;
    templateId: string | null;
    choice?: DirectoryChoice;
    includeExamples?: boolean;
}

type CreateResumeModalProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
} & (
    | { selectOnly?: never; onSelect?: never; onCreate: (templateId: string | null) => void }
    | { selectOnly: ResumeSelection; onSelect: (selection: ResumeSelection) => void; onCreate?: never }
);

const A4_WIDTH_PX = 793.700787;
const A4_HEIGHT_PX = 1122.519685;
const PREVIEW_FONT_FAMILY = "system-ui, sans-serif";

type BlankTemplate = {
    id: null;
    isBlank: true;
    nameKey: "blankTitle";
};

type NormalTemplate = ResumeTemplate & { isBlank: false; nameKey: string };
type TemplateOption = NormalTemplate | BlankTemplate;

const toTemplateNameKey = (templateId: string) =>
    templateId === "left-right" ? "leftRight" : templateId;

const BLANK_TEMPLATE: BlankTemplate = { id: null, isBlank: true, nameKey: "blankTitle" };
const NORMAL_TEMPLATES: NormalTemplate[] = DEFAULT_TEMPLATES.map((template) => ({
    ...template,
    isBlank: false,
    nameKey: toTemplateNameKey(template.id),
}));

const BlankTemplateThumbnail = ({ t }: { t: Translator }) => (
    <div className="w-full h-full flex flex-col items-center justify-center bg-gray-50 dark:bg-secondary/50">
        <div className="w-24 h-24 rounded-full bg-white dark:bg-secondary shadow-sm flex items-center justify-center mb-6 text-gray-400 group-hover:text-primary transition-colors">
            <FilePlus className="w-12 h-12" />
        </div>
        <span className="text-2xl font-bold text-gray-700 dark:text-foreground group-hover:text-primary transition-colors">
            {t("dashboard.resumes.createDialog.blankTitle")}
        </span>
        <p className="text-gray-500 dark:text-muted-foreground mt-4 text-base px-8 text-center leading-relaxed">
            {t("dashboard.resumes.createDialog.blankThumbnailDescription")}
        </p>
    </div>
);

const TemplateCardThumbnail = ({
    template,
    t,
    snapshotSrc,
}: {
    template: TemplateOption,
    t: Translator,
    snapshotSrc?: string | null,
}) => {
    if (template.isBlank) {
        return <BlankTemplateThumbnail t={t} />;
    }

    if (snapshotSrc) {
        return (
            <img
                src={snapshotSrc}
                alt={t(`dashboard.templates.${template.nameKey}.name`)}
                className="h-full w-full object-cover object-top"
                loading="lazy"
                decoding="async"
                draggable={false}
            />
        );
    }

    return (
        <div className="w-full h-full flex flex-col items-center justify-center bg-gray-50 dark:bg-secondary/50">
            <span className="text-lg font-semibold text-gray-700 dark:text-foreground">
                {t(`dashboard.templates.${template.nameKey}.name`)}
            </span>
        </div>
    );
};

const TemplateThumbnail = ({
    template,
    t,
    scaleModifier = 1,
    quality = "low" // low for grid, high for preview
}: {
    template: TemplateOption,
    t: Translator,
    scaleModifier?: number,
    quality?: "low" | "high"
}) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const [scale, setScale] = useState(0.2);
    const locale = useLocale();

    useEffect(() => {
        if (!containerRef.current || template.isBlank) return;
        const observer = new ResizeObserver((entries) => {
            const { width } = entries[0].contentRect;
            if (width > 0) {
                setScale((width / A4_WIDTH_PX) * scaleModifier); // Exact 210mm in pixels at 96dpi
            }
        });
        observer.observe(containerRef.current);
        return () => observer.disconnect();
    }, [template.isBlank, scaleModifier]);

    if (template.isBlank) {
        return <BlankTemplateThumbnail t={t} />;
    }

    const desktop = isDesktopApp();
    const sample = desktop ? desktopTemplateExample(locale === "en") : initialResumeState;
    const sampleExperience = desktop ? sample.experience : quality === "high"
        ? [
            {
                id: "1",
                company: t("dashboard.resumes.createDialog.sample.company"),
                position: t("dashboard.resumes.createDialog.sample.position"),
                date: `2020-01 - ${t("dashboard.resumes.createDialog.sample.present")}`,
                details: t("dashboard.resumes.createDialog.sample.workDescription"),
                visible: true,
            },
        ]
        : [];

    const previewData: ResumeData = {
        ...sample,
        id: "preview-mock",
        templateId: template.id,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        globalSettings: {
            ...sample.globalSettings,
            themeColor: template.colorScheme?.primary || "#000",
            sectionSpacing: template.spacing?.sectionGap || 16,
            paragraphSpacing: template.spacing?.itemGap || 8,
            pagePadding: template.spacing?.contentPadding || 32,
        },
        basic: {
            ...sample.basic,
            layout: (template.basic?.layout as any) || "left",
        },
        // Feed richer mock content in large preview.
        experience: sampleExperience,
    };

    return (
        <div className="w-full h-full overflow-hidden bg-white flex items-center justify-center" ref={containerRef}>
            {/* Wrapper to hold the exact scaled dimensions so flexbox layout is preserved without absolute positioning */}
            <div
                style={{
                    width: scale * A4_WIDTH_PX,
                    height: scale * A4_HEIGHT_PX
                }}
                className="flex-shrink-0"
            >
                <div
                    className="resume-preview bg-white origin-top-left pointer-events-none"
                    style={{
                        width: "210mm",
                        height: "297mm",
                        transform: `scale(${scale})`,
                        padding: `${template.spacing?.contentPadding || 32}px`,
                        fontFamily: PREVIEW_FONT_FAMILY,
                    }}
                >
                    <ResumeTemplateComponent
                        data={previewData}
                        template={template}
                    />
                </div>
            </div>
        </div>
    );
};

export const CreateResumeModal = ({
    open,
    onOpenChange,
    onCreate,
    selectOnly,
    onSelect,
}: CreateResumeModalProps) => {
    const t = useTranslations();
    const locale = useLocale();
    const { snapshotMap } = useTemplateSnapshots(locale);
    const [previewTarget, setPreviewTarget] = useState<TemplateOption | null>(null);
    const [includeExamples, setIncludeExamples] = useState(false);
    const desktop = isDesktopApp();
    const location = useDesktopLocation(selectOnly);
    const zh = locale === "zh";
    const heading = selectOnly ? (zh ? "模板与保存位置" : "Template and save location") :
        t("dashboard.resumes.createDialog.title");

    const select = (templateId: string | null, choice = location.choice, examples = selectOnly?.includeExamples) => {
        if (location.busy || !onSelect) return;
        onSelect({ title: location.title.trim(), choice, templateId, includeExamples: !!templateId && !!examples });
        onOpenChange(false);
    };

    const handleCreate = (template: TemplateOption) => {
        if (selectOnly) select(template.id, location.choice, includeExamples);
        else if (desktop) location.create(template.id, undefined, !template.isBlank && includeExamples);
        else {
            onCreate(template.id);
            setPreviewTarget(null);
        }
    };

    const close = () => {
        if (location.busy) return;
        location.reset();
        onOpenChange(false);
    };

    // Close preview when dialog closes
    useEffect(() => {
        if (!open) {
            const timeoutId = window.setTimeout(() => setPreviewTarget(null), 300);
            return () => window.clearTimeout(timeoutId);
        }
    }, [open]);

    return (
        <Dialog open={open} onOpenChange={next => next ? onOpenChange(true) : close()}>
            <DialogContent hideClose className={cn(
                "w-[95vw] p-0 bg-white/95 dark:bg-popover backdrop-blur-2xl border-white/20 dark:border-border shadow-2xl rounded-[2rem] flex flex-col",
                location.canCreate ? "max-w-[1100px] h-[90vh] sm:h-[85vh] overflow-hidden" : "max-w-2xl max-h-[85vh] overflow-auto"
            )}>
                {/* We keep an empty DialogTitle to satisfy accessibility requirements without taking up space */}
                <DialogTitle className="sr-only">{heading}</DialogTitle>

                <div className="relative w-full h-full min-h-0 flex flex-col">
                    {/* HEADER BAR */}
                    <div className="flex-none px-8 py-6 flex items-center justify-between z-10">
                        <div className="text-3xl font-extrabold tracking-tight text-foreground flex items-center">
                            {heading}
                        </div>
                        <button
                            type="button"
                            disabled={location.busy}
                            onClick={close}
                            aria-label={t("common.cancel")}
                            className="p-2 -mr-2 rounded-full hover:bg-gray-100 dark:hover:bg-secondary transition-colors"
                        >
                            <X className="w-6 h-6 text-gray-400" />
                        </button>
                    </div>

                    {desktop && (
                        <div className="px-8 pb-6">
                            <DesktopLocation location={location}
                                onSelectExisting={selectOnly ? choice => select(null, choice) : undefined} />
                            {selectOnly && location.canCreate && (
                                <div className="mt-3 flex items-center justify-between gap-3">
                                    <span className="text-xs text-muted-foreground">
                                        {selectOnly.includeExamples
                                            ? (zh ? "本次模板含排版示例，发送消息时才创建简历。" : "This template includes layout examples. The resume is created when you send.")
                                            : (zh ? "默认仅应用模板样式，发送消息时才创建简历。" : "By default only the style is applied. The resume is created when you send.")}
                                    </span>
                                    <Button type="button" size="sm" disabled={location.busy}
                                        onClick={() => select(selectOnly.templateId)}>
                                        {zh ? "保存本次设置" : "Apply settings"}
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}
                    {location.canCreate && <div className="flex-1 min-h-0 relative w-full">
                        <ScrollArea className="h-full w-full">
                            <div className="px-8 pb-10 max-w-7xl mx-auto space-y-7">
                                {/* SECTION 1: BLANK TEMPLATE */}
                                <section>
                                    <div className="flex items-center mb-3">
                                        <h4 className="text-base sm:text-lg font-bold text-gray-900 dark:text-foreground">
                                            {t("dashboard.resumes.createDialog.startFromBlank")}
                                        </h4>
                                        <div className="h-px bg-gray-200 dark:bg-secondary flex-1 ml-4" />
                                    </div>
                                    <motion.div
                                        layoutId={`card-container-blank`}
                                        role="button"
                                        tabIndex={0}
                                        aria-pressed={selectOnly ? selectOnly.templateId === null : undefined}
                                        aria-disabled={location.busy}
                                        onKeyDown={event => {
                                            if (event.key === "Enter" || event.key === " ") {
                                                event.preventDefault();
                                                handleCreate(BLANK_TEMPLATE);
                                            }
                                        }}
                                        onClick={() => handleCreate(BLANK_TEMPLATE)}
                                        className="group cursor-pointer rounded-xl sm:rounded-2xl border border-gray-200/60 dark:border-border/60 shadow-sm bg-gray-50/50 dark:bg-card/50 hover:bg-white dark:hover:bg-card hover:border-primary/50 dark:hover:border-primary/50 transition-colors p-3.5 sm:p-4 flex items-center gap-4 aria-pressed:ring-1 aria-pressed:ring-foreground/40"
                                    >
                                        {/* Small visual icon area */}
                                        <motion.div
                                            layoutId={`card-image-blank`}
                                            className="h-11 w-11 sm:h-12 sm:w-12 flex-shrink-0 rounded-xl bg-white dark:bg-secondary shadow-inner flex items-center justify-center border border-gray-100 dark:border-input"
                                        >
                                            <FilePlus className="w-5 h-5 sm:w-6 sm:h-6 text-gray-400 group-hover:text-primary transition-colors" />
                                        </motion.div>

                                        <div className="flex-1 text-left min-w-0">
                                            <motion.div layoutId={`card-title-blank`} className="inline-block">
                                                <h5 className="text-base font-bold text-gray-900 dark:text-foreground mb-0.5 group-hover:text-primary transition-colors">
                                                    {t("dashboard.resumes.createDialog.blankTitle")}
                                                </h5>
                                            </motion.div>
                                            <p className="text-gray-500 dark:text-muted-foreground text-xs sm:text-sm line-clamp-1 leading-normal">
                                                {t("dashboard.resumes.createDialog.blankCardDescription")}
                                            </p>
                                        </div>

                                        <div className="flex text-primary font-medium items-center text-xs sm:text-sm shrink-0">
                                            {selectOnly ? (zh ? "选择空白简历" : "Choose blank") : t("dashboard.resumes.createDialog.createNow")}
                                            <ChevronLeft className="w-3.5 h-3.5 sm:w-4 sm:h-4 ml-1 rotate-180" />
                                        </div>
                                    </motion.div>
                                </section>

                                {/* SECTION 2: NORMAL TEMPLATES */}
                                <section>
                                    <div className="flex items-center mb-4">
                                        <h4 className="text-base sm:text-lg font-bold text-gray-900 dark:text-foreground">
                                            {t("dashboard.resumes.createDialog.startFromTemplate")}
                                        </h4>
                                        <div className="h-px bg-gray-200 dark:bg-secondary flex-1 ml-4" />
                                    </div>
                                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-6 sm:gap-8 hover:!shadow-none">
                                        {NORMAL_TEMPLATES.map((template) => {
                                            const templateName = t(`dashboard.templates.${template.nameKey}.name`);

                                            return (
                                                <motion.button
                                                    key={template.id}
                                                    type="button"
                                                    aria-label={templateName}
                                                    aria-pressed={selectOnly ? selectOnly.templateId === template.id : undefined}
                                                    disabled={location.busy}
                                                    layoutId={`card-container-${template.id}`}
                                                    onClick={() => {
                                                        setIncludeExamples(selectOnly?.templateId === template.id && !!selectOnly.includeExamples);
                                                        setPreviewTarget(template);
                                                    }}
                                                    className="group flex min-w-0 cursor-pointer flex-col items-stretch rounded-2xl focus-visible:ring-2 focus-visible:ring-ring"
                                                >
                                                    {/* The Thumbnail Card */}
                                                    <motion.div
                                                        layoutId={`card-image-${template.id}`}
                                                        className="aspect-[210/297] rounded-2xl overflow-hidden border border-gray-200/60 dark:border-border/60 shadow-sm transition-all duration-300 group-hover:shadow-xl group-hover:border-primary/50 dark:group-hover:border-primary/50 group-aria-pressed:ring-2 group-aria-pressed:ring-foreground/50 bg-white dark:bg-card relative"
                                                    >
                                                        <TemplateCardThumbnail
                                                            template={template}
                                                            t={t}
                                                            snapshotSrc={snapshotMap[template.id]}
                                                        />
                                                        <div className="absolute inset-0 ring-1 ring-inset ring-black/5 dark:ring-white/5 rounded-2xl pointer-events-none" />
                                                        <div className="absolute inset-0 bg-gradient-to-t from-gray-900/40 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                                                    </motion.div>

                                                    {/* Minimalist Title below */}
                                                    <motion.div
                                                        layoutId={`card-title-${template.id}`}
                                                        className="mt-4 flex items-center justify-center"
                                                    >
                                                        <span className="text-[15px] font-semibold text-gray-700 dark:text-foreground group-hover:text-primary transition-colors">
                                                            {templateName}
                                                        </span>
                                                    </motion.div>
                                                </motion.button>
                                            )
                                        })}
                                    </div>
                                </section>
                            </div>
                        </ScrollArea>
                    </div>}

                    {/* OVERLAY LARGE PREVIEW (Shared Layout Animation) */}
                    <AnimatePresence>
                        {previewTarget && (
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.3, ease: "easeInOut" }}
                                className="fixed inset-0 z-50 bg-white dark:bg-popover flex flex-col sm:flex-row overflow-hidden rounded-[2rem]"
                            >
                                {/* Left: Huge Preview Area */}
                                <div className="flex-1 relative bg-gray-50 dark:bg-background flex flex-col items-center justify-center p-8 sm:p-12 h-full overflow-hidden">
                                    <div className="p-6 flex justify-start w-full absolute top-0 left-0 z-20">
                                        <button
                                            type="button"
                                            onClick={() => setPreviewTarget(null)}
                                            className="rounded-full p-2 hover:bg-white/80 dark:hover:bg-secondary/80 transition-colors"
                                            aria-label={t("dashboard.resumes.createDialog.backToGrid")}
                                        >
                                            <ChevronLeft className="w-5 h-5 text-gray-500 hover:text-primary dark:text-muted-foreground" />
                                        </button>
                                    </div>

                                    <motion.div
                                        layoutId={`card-container-${previewTarget.id || 'blank'}`}
                                        className="w-full flex-1 flex flex-col items-center justify-center p-2 min-h-0"
                                    >
                                        <motion.div
                                            layoutId={`card-image-${previewTarget.id || 'blank'}`}
                                            className="aspect-[210/297] rounded-xl overflow-hidden shadow-2xl shadow-black/10 dark:shadow-black/40 ring-1 ring-black/5 dark:ring-white/10 bg-white"
                                            style={{
                                                maxHeight: "100%",
                                                maxWidth: "100%",
                                                height: "100%",
                                                width: "auto"
                                            }}
                                        >
                                            <TemplateThumbnail template={previewTarget} t={t} quality="high" scaleModifier={1} />
                                        </motion.div>
                                    </motion.div>
                                </div>

                                {/* Right: Info Sidebar */}
                                <div className={cn("w-full sm:w-[400px] bg-white dark:bg-popover border-l border-gray-100 dark:border-border flex flex-col h-full shadow-[-10px_0_30px_-15px_rgba(0,0,0,0.05)] relative z-10", desktop && "overflow-y-auto")}>
                                    <div className="flex-1 p-10 flex flex-col justify-center">
                                        <motion.div
                                            layoutId={`card-title-${previewTarget.id || 'blank'}`}
                                            className="inline-block"
                                        >
                                            <h3 className="text-4xl font-black tracking-tight text-gray-900 dark:text-foreground mb-4">
                                                {previewTarget.isBlank
                                                    ? t("dashboard.resumes.createDialog.blankTitle")
                                                    : t(`dashboard.templates.${previewTarget.nameKey}.name`)}
                                            </h3>
                                        </motion.div>

                                        <div className="w-12 h-1.5 bg-primary rounded-full mb-6" />

                                        <p className="text-gray-600 dark:text-muted-foreground text-lg leading-relaxed mb-10 font-medium">
                                            {previewTarget.isBlank
                                                ? t("dashboard.resumes.createDialog.blankPreviewDescription")
                                                : t(`dashboard.templates.${previewTarget.nameKey}.description`)}
                                        </p>

                                        <div className="space-y-4">
                                            {desktop && !previewTarget.isBlank && (
                                                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border p-3">
                                                    <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary"
                                                        aria-label={zh ? "带示例内容" : "Include sample content"}
                                                        checked={includeExamples} disabled={location.busy}
                                                        onChange={event => setIncludeExamples(event.target.checked)} />
                                                    <span className="space-y-1">
                                                        <span className="block text-sm font-medium">{zh ? "带示例内容" : "Include sample content"}</span>
                                                        <span className="block text-xs leading-5 text-muted-foreground">
                                                            {zh ? "预览中的虚构信息仅供排版。未勾选时只应用模板样式。" :
                                                                "The fictional details in the preview show the layout. Leave unchecked to use only the style."}
                                                        </span>
                                                    </span>
                                                </label>
                                            )}
                                            <Button
                                                size="lg"
                                                disabled={location.busy}
                                                className="w-full h-14 text-lg font-bold rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground shadow-lg shadow-primary/25 transition-colors"
                                                onClick={() => handleCreate(previewTarget)}
                                            >
                                                {selectOnly ? (zh ? "选择此模板" : "Select template") : t("dashboard.resumes.createDialog.useThisTemplate")}
                                                <Sparkles className="w-5 h-5 ml-2 opacity-70" />
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </DialogContent>
        </Dialog>
    );
};

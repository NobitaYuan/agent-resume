import { useLayoutEffect, type RefObject } from "react";
import { useDesktopResumes } from "@/lib/desktopResumes";

const scrollKeys = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);
const accent = "0 0 0 2px rgba(5,150,105,.65), inset 0 0 0 100vmax rgba(16,185,129,.09)";
const clear = "0 0 0 2px rgba(5,150,105,0), inset 0 0 0 100vmax rgba(16,185,129,0)";

// Web animations belong to the displayed element only. No attribute, extra
// node or inline style can reach the measurement clone or the PDF renderer.
function highlight(section: HTMLElement, reducedMotion: boolean) {
  const frames = [{ boxShadow: accent }, { boxShadow: accent, offset: 0.65 }];
  if (!reducedMotion) frames.push({ boxShadow: clear, offset: 1 });
  return section.animate(frames, { id: "agent-section-feedback", duration: 2200 });
}

function followChange(viewport: HTMLElement, sections: HTMLElement[], reducedMotion: boolean) {
  const frame = viewport.getBoundingClientRect();
  const target = sections.map(section => section.getBoundingClientRect())
    .find(rect => rect.bottom <= frame.top || rect.top >= frame.bottom);
  if (!target) return;
  // Scroll only the preview. Keep the form's selection and keyboard focus,
  // even when the modified section is taller than the visible paper.
  const inset = Math.max(16, (frame.height - target.height) / 2);
  viewport.scrollTo({
    top: viewport.scrollTop + target.top - frame.top - inset,
    behavior: reducedMotion ? "instant" : "smooth",
  });
}

export function useAgentPreviewFeedback(id: string | undefined, contentRef: RefObject<HTMLDivElement>) {
  useLayoutEffect(() => {
    const content = contentRef.current;
    const viewport = content?.closest<HTMLElement>("[data-preview-scroll-container]");
    if (!id || !content || !viewport) return;

    const pending = new Set<string>();
    const animations = new Map<HTMLElement, Animation>();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let following = true;
    let frame = 0;
    let deadline = 0;

    // A scroll event by itself also fires on auto-follow, reflow and resize.
    // React to user input inside this preview only, for this binding's lifetime.
    const stop = () => {
      if (!following) return;
      following = false;
      viewport.scrollTo({ top: viewport.scrollTop, behavior: "instant" });
    };
    const wheel = (event: WheelEvent) => { if (event.deltaY && !event.ctrlKey) stop(); };
    const key = (event: KeyboardEvent) => {
      if (scrollKeys.has(event.key) && !event.defaultPrevented &&
          !(event.target instanceof Element && event.target.closest("button, input, textarea, [contenteditable]"))) stop();
    };
    const pointer = (event: PointerEvent) => {
      const gutter = event.clientX - viewport.getBoundingClientRect().left >= viewport.clientWidth;
      if (gutter || event.button === 1) stop();
    };
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("touchmove", stop, { passive: true });
    viewport.addEventListener("keydown", key);
    viewport.addEventListener("pointerdown", pointer);

    const show = () => {
      frame = 0;
      // A changed template can load lazily. Never replay an old notification
      // when the user returns to this resume or reopens a collapsed preview.
      if (!content.querySelector("[data-resume-content] > *") && performance.now() < deadline) {
        frame = requestAnimationFrame(show);
        return;
      }
      const sections = Array.from(content.querySelectorAll<HTMLElement>("[data-resume-section-id]"))
        .filter(element => pending.has(element.dataset.resumeSectionId!) && element.getBoundingClientRect().height > 0);
      pending.clear();
      if (!viewport.clientWidth || !viewport.clientHeight || !sections.length) return;
      for (const section of sections) {
        animations.get(section)?.cancel();
        const animation = highlight(section, reducedMotion.matches);
        animations.set(section, animation);
        animation.onfinish = () => {
          if (animations.get(section) === animation) animations.delete(section);
        };
      }
      if (following) followChange(viewport, sections, reducedMotion.matches);
    };

    const unsubscribe = useDesktopResumes.subscribe(({ agentChange }, previous) => {
      if (agentChange === previous.agentChange || agentChange?.id !== id) return;
      for (const section of agentChange.sections) pending.add(section);
      deadline = performance.now() + 1000;
      // Allow the template to render, then the paper's ResizeObserver to fit
      // the new A4 height before computing the scaled scroll destination.
      if (!frame) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(show); });
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
      animations.forEach(animation => animation.cancel());
      stop();
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("touchmove", stop);
      viewport.removeEventListener("keydown", key);
      viewport.removeEventListener("pointerdown", pointer);
    };
  }, [id, contentRef]);
}

import { useEffect } from "react";

const TOOLBAR_LETTER_SHORTCUTS: Record<string, string> = {
  "toolbar-hand": "H",
  "toolbar-selection": "V",
  "toolbar-rectangle": "R",
  "toolbar-diamond": "D",
  "toolbar-ellipse": "O",
  "toolbar-arrow": "A",
  "toolbar-line": "L",
  "toolbar-freedraw": "P",
  "toolbar-text": "T",
  "toolbar-image": "I",
  "toolbar-eraser": "E",
  "toolbar-frame": "F",
  "toolbar-laser": "K",
};

const syncToolbarLetterShortcuts = (container: HTMLElement) => {
  for (const [testId, letter] of Object.entries(TOOLBAR_LETTER_SHORTCUTS)) {
    const target = container.querySelector(`[data-testid="${testId}"]`);
    if (!target) continue;
    const wrapper = target.closest("label, button") ?? target;
    const badge = wrapper.querySelector(".ToolIcon__keybinding");
    if (badge && badge.textContent !== letter) {
      badge.textContent = letter;
    }
    const title = wrapper.getAttribute("title");
    if (title && /\s+or\s+\d$/.test(title)) {
      wrapper.setAttribute("title", title.replace(/\s+or\s+\d$/, ""));
    }
  }

  // Also replace "9" shortcut label on "Insert image" in the More Tools dropdown
  container
    .querySelectorAll(".dropdown-menu-item__shortcut")
    .forEach((shortcutEl) => {
      if (shortcutEl.textContent?.trim() === "9") {
        shortcutEl.textContent = "I";
      }
    });
};

const isTypingTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
};

export const useToolbarLetterShortcuts = ({
  containerRef,
  isReady,
}: {
  containerRef: React.RefObject<HTMLDivElement>;
  isReady: boolean;
}) => {
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isReady) return;

    syncToolbarLetterShortcuts(container);
    const observer = new MutationObserver(() => {
      syncToolbarLetterShortcuts(container);
    });
    observer.observe(container, { childList: true, subtree: true });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.code === "KeyI"
      ) {
        const imageBtn = container.querySelector(
          '[data-testid="toolbar-image"]',
        ) as HTMLElement | null;
        if (imageBtn) {
          e.preventDefault();
          e.stopPropagation();
          imageBtn.click();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [containerRef, isReady]);
};

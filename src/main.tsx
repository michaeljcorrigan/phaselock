import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/bench.css";

// Progressive-enhancement fallback for <dialog closedby="any">
if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  const pressedDialogs = new WeakMap<HTMLDialogElement, boolean>();
  document.addEventListener("pointerdown", (e) => {
    const openDialog = document.querySelector<HTMLDialogElement>('dialog[open][closedby="any"]');
    if (openDialog) pressedDialogs.set(openDialog, outside(e, openDialog));
  });
  document.addEventListener("pointerup", (e) => {
    const openDialog = document.querySelector<HTMLDialogElement>('dialog[open][closedby="any"]');
    if (openDialog && pressedDialogs.get(openDialog) && outside(e, openDialog)) {
      openDialog.close();
    }
  });
}

// Progressive-enhancement fallback for popover="hint" toggletips (switches to "auto" when hint unsupported)
if (typeof document !== "undefined") {
  const probe = document.createElement("div") as HTMLDivElement & { popover?: string };
  if ("popover" in HTMLElement.prototype) {
    probe.popover = "hint";
    if (probe.popover !== "hint") {
      document.addEventListener(
        "beforetoggle",
        (ev) => {
          const event = ev as ToggleEvent;
          const target = event.target as (HTMLElement & { popover?: string }) | null;
          if (!target?.id) return;
          const isToggletip =
            target.getAttribute("popover") === "hint" &&
            document.querySelector(`[popovertarget="${CSS.escape(target.id)}"]`);
          if (event.newState === "open" && isToggletip) {
            target.popover = "auto";
          }
        },
        true
      );
    }
  }

  // Keep aria-expanded synced on toggletip triggers from the popover toggle event
  document.addEventListener(
    "toggle",
    (ev) => {
      const target = ev.target as HTMLElement | null;
      if (!target?.id) return;
      const open = target.matches(":popover-open");
      for (const trigger of document.querySelectorAll(`[popovertarget="${CSS.escape(target.id)}"]`)) {
        trigger.setAttribute("aria-expanded", String(open));
      }
    },
    true
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

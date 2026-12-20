import type * as monaco from "monaco-editor";

export function getDiffOverviewViewport(
  visibleHeight: number,
  scrollHeight: number,
  scrollTop: number,
  trackHeight: number,
) {
  if (visibleHeight <= 0 || scrollHeight <= 0 || trackHeight <= 0)
    return { top: 0, height: 0 };
  const height = trackHeight * Math.min(1, visibleHeight / scrollHeight);
  const offset = Math.max(0, Math.min(scrollTop, scrollHeight - visibleHeight));
  return { top: (trackHeight * offset) / scrollHeight, height };
}

/** Keep the diff overview on the same document scale as its change markers. */
export function bindDiffOverviewViewport(
  editor: monaco.editor.IStandaloneDiffEditor,
  host: HTMLElement,
) {
  const modified = editor.getModifiedEditor();
  let drag: { pointerId: number; offset: number; track: HTMLElement } | null =
    null;

  const viewport = () =>
    getDiffOverviewViewport(
      modified.getLayoutInfo().height,
      modified.getScrollHeight(),
      modified.getScrollTop(),
      host.clientHeight,
    );
  const update = () => {
    const position = viewport();
    host.style.setProperty("--gitpilot-diff-viewport-top", `${position.top}px`);
    host.style.setProperty(
      "--gitpilot-diff-viewport-height",
      `${position.height}px`,
    );
  };

  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const rect = drag.track.getBoundingClientRect();
    if (rect.height <= 0) return;
    const offset =
      ((event.clientY - rect.top - drag.offset) * modified.getScrollHeight()) /
      rect.height;
    modified.setScrollTop(
      Math.max(
        0,
        Math.min(
          offset,
          modified.getScrollHeight() - modified.getLayoutInfo().height,
        ),
      ),
    );
  };
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const track = event.target.closest<HTMLElement>(".diffOverview");
    if (!track || !host.contains(track)) return;
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return;
    const position = viewport();
    const y = event.clientY - rect.top;
    const inside = y >= position.top && y <= position.top + position.height;
    drag = {
      pointerId: event.pointerId,
      offset: inside ? y - position.top : position.height / 2,
      track,
    };
    host.setPointerCapture(event.pointerId);
    move(event);
  };
  const end = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.stopImmediatePropagation();
    drag = null;
    if (host.hasPointerCapture(event.pointerId))
      host.releasePointerCapture(event.pointerId);
  };

  host.classList.add("gitpilot-diff-overview");
  const subscriptions = [
    modified.onDidScrollChange(update),
    modified.onDidLayoutChange(update),
    editor.onDidUpdateDiff(update),
  ];
  const observer = new ResizeObserver(update);
  observer.observe(host);
  host.addEventListener("pointerdown", down, true);
  host.addEventListener("pointermove", move, true);
  host.addEventListener("pointerup", end, true);
  host.addEventListener("pointercancel", end, true);
  update();

  return () => {
    if (drag && host.hasPointerCapture(drag.pointerId))
      host.releasePointerCapture(drag.pointerId);
    observer.disconnect();
    for (const subscription of subscriptions) subscription.dispose();
    host.removeEventListener("pointerdown", down, true);
    host.removeEventListener("pointermove", move, true);
    host.removeEventListener("pointerup", end, true);
    host.removeEventListener("pointercancel", end, true);
    host.classList.remove("gitpilot-diff-overview");
    host.style.removeProperty("--gitpilot-diff-viewport-top");
    host.style.removeProperty("--gitpilot-diff-viewport-height");
  };
}

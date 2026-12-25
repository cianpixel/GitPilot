export const HISTORY_GRAPH_LANE_WIDTH = 14;

export function getHistoryGraphLayout(maxLane: number, panelWidth: number, preferredWidth: number | null = null) {
  const naturalWidth = (Math.max(0, maxLane) + 1) * HISTORY_GRAPH_LANE_WIDTH;
  const availableWidth = Math.max(HISTORY_GRAPH_LANE_WIDTH, panelWidth - 180);
  const budget = preferredWidth === null
    ? Math.max(HISTORY_GRAPH_LANE_WIDTH, Math.min(112, panelWidth * 0.22, availableWidth))
    : Math.max(HISTORY_GRAPH_LANE_WIDTH, Math.min(preferredWidth, availableWidth));
  const viewportWidth = Math.min(naturalWidth, budget);
  return { naturalWidth, viewportWidth, maxScroll: naturalWidth - viewportWidth };
}

export function resizeHistoryGraphWidth(
  maxLane: number,
  panelWidth: number,
  preferredWidth: number | null,
  delta: number,
) {
  const current = getHistoryGraphLayout(maxLane, panelWidth, preferredWidth).viewportWidth;
  return getHistoryGraphLayout(maxLane, panelWidth, current + delta).viewportWidth;
}

export function revealHistoryGraphLane(
  lane: number,
  offset: number,
  viewportWidth: number,
  maxScroll: number,
) {
  const left = lane * HISTORY_GRAPH_LANE_WIDTH;
  const right = left + HISTORY_GRAPH_LANE_WIDTH;
  const next = left < offset ? left : right > offset + viewportWidth ? right - viewportWidth : offset;
  return Math.max(0, Math.min(next, maxScroll));
}

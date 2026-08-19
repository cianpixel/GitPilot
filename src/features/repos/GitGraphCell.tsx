import React from "react";
import { GRAPH_COLORS, GraphRowData } from "./gitGraph";

interface GitGraphCellProps {
  data: GraphRowData | undefined;
  rowHeight?: number;
  laneWidth?: number;
  totalMaxLanes?: number;
}

export const GitGraphCell = React.memo(function GitGraphCell({
  data,
  rowHeight = 28,
  laneWidth = 14,
  totalMaxLanes = 0,
}: GitGraphCellProps) {
  if (!data) {
    return <div style={{ width: 24 }} className="shrink-0" />;
  }

  const numLanes = Math.max(totalMaxLanes + 1, data.maxLane + 1, 1);
  const width = Math.max(20, numLanes * laneWidth + 8);
  const cy = rowHeight / 2;
  const getX = (lane: number) => lane * laneWidth + 8;

  const dotColor = GRAPH_COLORS[data.colorIndex % GRAPH_COLORS.length];
  const dotX = getX(data.lane);

  return (
    <svg
      width={width}
      height={rowHeight}
      className="shrink-0 overflow-visible select-none"
      style={{ display: "block" }}
    >
      {/* 1. Passing straight lines through this row */}
      {data.passingLanes.map((lane) => {
        const x = getX(lane);
        const color = GRAPH_COLORS[lane % GRAPH_COLORS.length];
        return (
          <line
            key={`pass-${lane}`}
            x1={x}
            y1={0}
            x2={x}
            y2={rowHeight}
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
          />
        );
      })}

      {/* 2. Upper lines (from y=0 to dot at cy) */}
      {data.upperLines.map((line, idx) => {
        const x1 = getX(line.fromLane);
        const x2 = getX(line.toLane);
        const color = GRAPH_COLORS[line.colorIndex % GRAPH_COLORS.length];

        if (line.fromLane === line.toLane) {
          return (
            <line
              key={`up-${idx}`}
              x1={x1}
              y1={0}
              x2={x2}
              y2={cy}
              stroke={color}
              strokeWidth={1.75}
              strokeLinecap="round"
            />
          );
        }

        const yMid = cy / 2;
        return (
          <path
            key={`up-curve-${idx}`}
            d={`M ${x1} 0 C ${x1} ${yMid}, ${x2} ${yMid}, ${x2} ${cy}`}
            stroke={color}
            strokeWidth={1.75}
            fill="none"
            strokeLinecap="round"
          />
        );
      })}

      {/* 3. Lower lines (from dot at cy to y=rowHeight) */}
      {data.lowerLines.map((line, idx) => {
        const x1 = getX(line.fromLane);
        const x2 = getX(line.toLane);
        const color = GRAPH_COLORS[line.colorIndex % GRAPH_COLORS.length];

        if (line.fromLane === line.toLane) {
          return (
            <line
              key={`down-${idx}`}
              x1={x1}
              y1={cy}
              x2={x2}
              y2={rowHeight}
              stroke={color}
              strokeWidth={1.75}
              strokeLinecap="round"
            />
          );
        }

        const yMid = (cy + rowHeight) / 2;
        return (
          <path
            key={`down-curve-${idx}`}
            d={`M ${x1} ${cy} C ${x1} ${yMid}, ${x2} ${yMid}, ${x2} ${rowHeight}`}
            stroke={color}
            strokeWidth={1.75}
            fill="none"
            strokeLinecap="round"
          />
        );
      })}

      {/* 4. Commit node dot */}
      <circle
        cx={dotX}
        cy={cy}
        r={3.5}
        fill={dotColor}
        stroke="var(--background)"
        strokeWidth={1.5}
      />
    </svg>
  );
});

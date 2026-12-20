import React from "react";
import type { GraphRowData } from "./gitGraph";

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
  const maskId = React.useId();
  if (!data) {
    return <div style={{ width: laneWidth }} className="shrink-0" />;
  }

  const numLanes = Math.max(totalMaxLanes + 1, data.maxLane + 1, 1);
  const width = numLanes * laneWidth;
  const cy = rowHeight / 2;
  const getX = (lane: number) => lane * laneWidth + laneWidth / 2;

  const dotColor = data.color;
  const dotX = getX(data.lane);
  const isDoubleRing = data.isHead || (data.isUnpushed && !data.isMerge);
  const isHollow = !isDoubleRing && (data.isMerge || data.isUnpulled);
  const ringRadius = data.isMerge ? 4.5 : 4;

  return (
    <svg
      width={width}
      height={rowHeight}
      className="shrink-0 overflow-visible select-none"
      style={{ display: "block" }}
    >
      {isHollow && (
        <defs>
          <mask
            id={maskId}
            maskUnits="userSpaceOnUse"
            x={-1}
            y={-1}
            width={width + 2}
            height={rowHeight + 2}
            style={{ maskType: "luminance" }}
          >
            <rect
              x={-1}
              y={-1}
              width={width + 2}
              height={rowHeight + 2}
              fill="white"
            />
            <circle cx={dotX} cy={cy} r={ringRadius} fill="black" />
          </mask>
        </defs>
      )}
      <g mask={isHollow ? `url(#${maskId})` : undefined}>
        {/* 1. Passing straight lines through this row */}
        {data.passingLanes.map((passing) => {
          const x = getX(passing.lane);
          return (
            <line
              key={`pass-${passing.lane}`}
              x1={x}
              y1={0}
              x2={x}
              y2={rowHeight}
              stroke={passing.color}
              strokeWidth={2}
              strokeDasharray={passing.dashed ? "3 2.5" : undefined}
              strokeLinecap="round"
            />
          );
        })}

        {/* 2. Upper lines (from y=0 to dot at cy) */}
        {data.upperLines.map((line, idx) => {
          const x1 = getX(line.fromLane);
          const x2 = getX(line.toLane);

          if (line.fromLane === line.toLane) {
            return (
              <line
                key={`up-${idx}`}
                x1={x1}
                y1={0}
                x2={x2}
                y2={cy}
                stroke={line.color}
                strokeWidth={2}
                strokeDasharray={line.dashed ? "3 2.5" : undefined}
                strokeLinecap="round"
              />
            );
          }

          const yMid = cy / 2;
          return (
            <path
              key={`up-curve-${idx}`}
              d={`M ${x1} 0 C ${x1} ${yMid}, ${x2} ${yMid}, ${x2} ${cy}`}
              stroke={line.color}
              strokeWidth={2}
              strokeDasharray={line.dashed ? "3 2.5" : undefined}
              fill="none"
              strokeLinecap="round"
            />
          );
        })}

        {/* 3. Lower lines (from dot at cy to y=rowHeight) */}
        {data.lowerLines.map((line, idx) => {
          const x1 = getX(line.fromLane);
          const x2 = getX(line.toLane);

          if (line.fromLane === line.toLane) {
            return (
              <line
                key={`down-${idx}`}
                x1={x1}
                y1={cy}
                x2={x2}
                y2={rowHeight}
                stroke={line.color}
                strokeWidth={2}
                strokeDasharray={line.dashed ? "3 2.5" : undefined}
                strokeLinecap="round"
              />
            );
          }

          const yMid = (cy + rowHeight) / 2;
          return (
            <path
              key={`down-curve-${idx}`}
              d={`M ${x1} ${cy} C ${x1} ${yMid}, ${x2} ${yMid}, ${x2} ${rowHeight}`}
              stroke={line.color}
              strokeWidth={2}
              strokeDasharray={line.dashed ? "3 2.5" : undefined}
              fill="none"
              strokeLinecap="round"
            />
          );
        })}
      </g>

      {/* 4. Commit node dot:
            - HEAD / Unpushed non-merge: Double Ring (◎)
            - Merge commit: Hollow Ring (○)
            - Unpulled remote: Hollow Ring (○)
            - Synced commit: Solid Circle (●) */}
      {isDoubleRing ? (
        <g key="head-node">
          <circle
            cx={dotX}
            cy={cy}
            r={5.5}
            fill="none"
            stroke={dotColor}
            strokeWidth={1.5}
          />
          <circle
            cx={dotX}
            cy={cy}
            r={3.2}
            fill={dotColor}
          />
        </g>
      ) : data.isMerge || data.isUnpulled ? (
        <circle
          cx={dotX}
          cy={cy}
          r={ringRadius}
          fill="none"
          stroke={dotColor}
          strokeWidth={2}
        />
      ) : (
        <circle
          cx={dotX}
          cy={cy}
          r={4}
          fill={dotColor}
        />
      )}
    </svg>
  );
});

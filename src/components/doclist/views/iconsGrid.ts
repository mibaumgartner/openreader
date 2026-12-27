import type { CSSProperties } from 'react';
import type { IconSize } from '@/types/documents';

const TILE_WIDTH_PX: Record<IconSize, number> = {
  sm: 112,
  md: 136,
  lg: 162,
  xl: 192,
};

const SMALL_GRID_ITEM_COUNT = 3;
const COMPACT_GRID_MAX_WIDTH_PX = 640;
export const GRID_GAP_PX = 12;

export function iconTileWidthPx(iconSize: IconSize): number {
  return TILE_WIDTH_PX[iconSize];
}

export function maxColumnsForIconGrid(iconSize: IconSize, gridWidthPx: number): number {
  if (!Number.isFinite(gridWidthPx) || gridWidthPx <= 0) return 1;
  const tileWidth = iconTileWidthPx(iconSize);
  return Math.max(1, Math.floor((gridWidthPx + GRID_GAP_PX) / (tileWidth + GRID_GAP_PX)));
}

function responsiveGridTemplate(iconSize: IconSize, itemCount: number, suppressStretch: boolean): string {
  const width = TILE_WIDTH_PX[iconSize];
  if (suppressStretch || itemCount <= SMALL_GRID_ITEM_COUNT) {
    return `repeat(auto-fill, minmax(min(100%, ${width}px), ${width}px))`;
  }
  return `repeat(auto-fit, minmax(${width}px, 1fr))`;
}

export function iconsGridStyle(
  iconSize: IconSize,
  itemCount: number,
  options?: { suppressSingleRowStretch?: boolean; gridWidthPx?: number },
): CSSProperties {
  const gridWidthPx = options?.gridWidthPx;
  if (typeof gridWidthPx === 'number' && Number.isFinite(gridWidthPx) && gridWidthPx > 0 && gridWidthPx < COMPACT_GRID_MAX_WIDTH_PX) {
    // On phones, fill balanced columns across the viewport instead of leaving a
    // wide dead gap on the right when only 1–3 documents are present.
    const minCols = iconSize === 'xl' ? 1 : 2;
    const cols = Math.max(minCols, maxColumnsForIconGrid(iconSize, gridWidthPx));
    return {
      gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
      gap: `${GRID_GAP_PX}px`,
    };
  }
  const suppressSingleRowStretch = Boolean(options?.suppressSingleRowStretch);
  return {
    gridTemplateColumns: responsiveGridTemplate(iconSize, itemCount, suppressSingleRowStretch),
    gap: `${GRID_GAP_PX}px`,
    justifyContent: suppressSingleRowStretch || itemCount <= SMALL_GRID_ITEM_COUNT ? 'start' : undefined,
  };
}

import { assertExportDimensions } from '@temivo/core';
import type { SvgMapExport } from '@temivo/core';

export async function rasterizeMapSvg(svg: SvgMapExport): Promise<string> {
  assertExportDimensions(svg.width, svg.height);
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.content)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = svg.width;
  canvas.height = svg.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('PNG rendering is unavailable. No file was saved.');
  context.drawImage(image, 0, 0);
  const data = canvas.toDataURL('image/png');
  if (!data.startsWith('data:image/png;base64,')) throw new Error('PNG rendering failed. No file was saved.');
  return data;
}

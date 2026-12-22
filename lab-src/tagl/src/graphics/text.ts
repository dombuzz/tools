import type { TextContent } from '../model/types';

export function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
  const n = parseInt(full.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export interface TextMetrics {
  w: number;
  h: number;
  lines: string[];
  lineHeight: number;
}

export const fontString = (t: Pick<TextContent, 'bold' | 'fontSize' | 'fontFamily'>) =>
  `${t.bold ? '700' : '400'} ${t.fontSize}px ${t.fontFamily}`;

/** Zeichenkontext der Vorschau (DOM-Canvas) oder des Exports (OffscreenCanvas). */
export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Schatten folgen der Transformation des Canvas nicht: Radius selbst auf die aktuelle Skalierung umrechnen. */
export function shadowPx(ctx: Ctx2D, r: number): number {
  const m = ctx.getTransform?.();
  return m ? r * Math.hypot(m.a, m.b) : r;
}

export function measureTextBlock(ctx: Ctx2D, t: TextContent): TextMetrics {
  ctx.font = fontString(t);
  const lines = (t.text || ' ').split('\n');
  const lineHeight = t.fontSize * 1.25;
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const pad = t.background ? t.padding : 0;
  return { w: tw + pad * 2, h: lines.length * lineHeight + pad * 2, lines, lineHeight };
}

/** Zeichnet den Textblock mit Mittelpunkt im Ursprung. */
export function drawTextBlock(ctx: Ctx2D, t: TextContent, m: TextMetrics) {
  ctx.font = fontString(t);
  ctx.textBaseline = 'middle';
  const pad = t.background ? t.padding : 0;
  if (t.background) {
    ctx.fillStyle = hexToRgba(t.background, t.bgOpacity);
    ctx.fillRect(-m.w / 2, -m.h / 2, m.w, m.h);
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = shadowPx(ctx, Math.max(4, t.fontSize * 0.08));
  }
  ctx.fillStyle = t.color;
  ctx.textAlign = t.align;
  const x = t.align === 'left' ? -m.w / 2 + pad : t.align === 'right' ? m.w / 2 - pad : 0;
  m.lines.forEach((line, i) => {
    ctx.fillText(line, x, -m.h / 2 + pad + m.lineHeight * (i + 0.5));
  });
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
}

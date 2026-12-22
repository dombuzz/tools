/**
 * Einblender zeichnen. Jede Vorlage zeichnet mit dem Mittelpunkt ihrer Box im Ursprung;
 * Position/Skalierung/Rotation/Deckkraft kommen vom Clip-Transform (siehe compositor.ts).
 *
 * Aufbau: Layout (Mass der Box aus Inhalt + Stil) → Animation (model/lowerThird.ts, unabhängig von der Vorlage)
 * → Körper je Vorlage (`bar`, `minimal`, `box`, `callout`). Neue Vorlage = Eintrag in LOWER_THIRD_PRESETS
 * (model/defaults.ts) und ein case in drawBody(); eigene Vorlagen des Nutzers brauchen keinen Code (reiner Stil).
 */
import type { LowerThirdContent } from '../model/types';
import { lowerThirdAnimState } from '../model/lowerThird';
import { hexToRgba, shadowPx, type Ctx2D } from './text';

export interface LTLayout {
  w: number;
  h: number;
  /** Standard-Mittelpunkt im Bild (vor Transform) */
  cx: number;
  cy: number;
  subSize: number;
  tagSize: number;
  pad: number;
  barW: number;
  /** Höhe der Zeile «Tag» (0 ohne Tag) */
  tagH: number;
  /** Höhe des oberen Teils (Tag + Hauptzeile) */
  topH: number;
}

const titleFont = (c: LowerThirdContent) => `${c.fontWeight} ${c.titleSize}px ${c.fontFamily}`;
const subSizeOf = (c: LowerThirdContent) => Math.round(c.titleSize * 0.58);
const tagSizeOf = (c: LowerThirdContent) => Math.max(10, Math.round(c.titleSize * 0.4));
const MARGIN = 0.06;

export function layoutLowerThird(ctx: Ctx2D, c: LowerThirdContent, W: number, H: number): LTLayout {
  const subSize = subSizeOf(c);
  const tagSize = tagSizeOf(c);
  const pad = c.padding;
  const barW = c.template === 'bar' ? Math.max(6, Math.round(c.titleSize * 0.12)) : 0;
  ctx.font = titleFont(c);
  const tw = ctx.measureText(c.title || ' ').width;
  ctx.font = `400 ${subSize}px ${c.fontFamily}`;
  const sw = c.subtitle ? ctx.measureText(c.subtitle).width : 0;
  ctx.font = `700 ${tagSize}px ${c.fontFamily}`;
  const gw = c.tag ? ctx.measureText(c.tag.toUpperCase()).width : 0;
  const w = Math.max(tw, sw, gw) + pad * 2 + barW;
  const tagH = c.tag ? Math.round(tagSize * 1.5) : 0;
  const topH = tagH + Math.round(c.titleSize * c.lineHeight) + pad * (c.subtitle ? 0.6 : 1.0);
  const subH = c.subtitle ? Math.round(subSize * (c.lineHeight + 0.1)) + pad * 0.7 : 0;
  const h = Math.round(topH + subH);
  const callout = c.template === 'callout';
  const cx = callout || c.align === 'center' ? W * 0.5 : c.align === 'right' ? W * (1 - MARGIN) - w / 2 : W * MARGIN + w / 2;
  return { w, h, cx, cy: callout ? H * 0.42 : H * 0.86 - h / 2, subSize, tagSize, pad, barW, tagH, topH };
}

/** Textzeilen; x0/y0 = linke obere Ecke der Box. */
function drawTexts(ctx: Ctx2D, c: LowerThirdContent, m: LTLayout, x0: number, y0: number) {
  const left = x0 + m.pad + m.barW;
  const right = x0 + m.w - m.pad;
  const x = c.align === 'left' ? left : c.align === 'right' ? right : (left + right) / 2;
  ctx.textAlign = c.align;
  ctx.textBaseline = 'middle';
  const top = y0 + m.pad * (c.subtitle ? 0.3 : 0.5);
  if (c.tag) {
    ctx.font = `700 ${m.tagSize}px ${c.fontFamily}`;
    ctx.fillStyle = c.tagColor;
    ctx.fillText(c.tag.toUpperCase(), x, top + m.tagH / 2);
  }
  ctx.font = titleFont(c);
  ctx.fillStyle = c.textColor;
  ctx.fillText(c.title, x, top + m.tagH + Math.round(c.titleSize * c.lineHeight) / 2);
  if (c.subtitle) {
    ctx.font = `400 ${m.subSize}px ${c.fontFamily}`;
    ctx.fillStyle = c.subColor;
    ctx.globalAlpha *= 0.9;
    ctx.fillText(c.subtitle, x, y0 + m.topH + (m.h - m.topH) / 2 - m.pad * 0.1);
    ctx.globalAlpha /= 0.9;
  }
}

function roundedBox(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (r > 0) ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  else ctx.rect(x, y, w, h);
}

function drawBody(ctx: Ctx2D, c: LowerThirdContent, m: LTLayout) {
  const { w, h } = m;
  switch (c.template) {
    case 'bar': {
      ctx.save();
      roundedBox(ctx, -w / 2, -h / 2, w, h, c.radius);
      ctx.clip();
      ctx.fillStyle = hexToRgba(c.bgColor, c.bgOpacity);
      ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = c.accent;
      ctx.fillRect(-w / 2, -h / 2, m.barW, h);
      ctx.restore();
      drawTexts(ctx, c, m, -w / 2, -h / 2);
      break;
    }
    case 'minimal': {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = shadowPx(ctx, 10);
      drawTexts(ctx, c, m, -w / 2, -h / 2);
      ctx.restore();
      ctx.fillStyle = c.accent;
      const lh = Math.max(3, Math.round(c.titleSize * 0.07));
      ctx.fillRect(-w / 2 + m.pad, h / 2 - lh, w - m.pad * 2, lh);
      break;
    }
    case 'box': {
      ctx.save();
      roundedBox(ctx, -w / 2, -h / 2, w, h, c.radius);
      ctx.clip();
      ctx.fillStyle = c.accent;
      ctx.fillRect(-w / 2, -h / 2, w, m.topH);
      if (c.subtitle) {
        ctx.fillStyle = hexToRgba(c.bgColor, c.bgOpacity);
        ctx.fillRect(-w / 2, -h / 2 + m.topH, w, h - m.topH);
      }
      ctx.restore();
      drawTexts(ctx, c, m, -w / 2, -h / 2);
      break;
    }
    case 'callout': {
      ctx.save();
      ctx.fillStyle = hexToRgba(c.bgColor, c.bgOpacity);
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = Math.max(4, c.titleSize * 0.1);
      ctx.lineJoin = 'round';
      const r = Math.max(c.radius, c.titleSize * 0.2);
      const d = c.align === 'right' ? -1 : 1;
      const tx = d * (-w / 2 + r * 1.2);
      roundedBox(ctx, -w / 2, -h / 2, w, h, c.radius);
      ctx.moveTo(tx, h / 2);
      ctx.lineTo(tx - d * r * 0.6, h / 2 + r * 1.6);
      ctx.lineTo(tx + d * r * 1.4, h / 2);
      ctx.fill();
      ctx.stroke();
      // Tail-Naht überdecken
      ctx.beginPath();
      ctx.moveTo(tx + d, h / 2);
      ctx.lineTo(tx - d * r * 0.6 + d, h / 2 + r * 1.6 - 2);
      ctx.lineTo(tx + d * r * 1.4 - d, h / 2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      drawTexts(ctx, c, m, -w / 2, -h / 2);
      break;
    }
  }
}

/** pin/pout = linearer Fortschritt der Ein-/Ausblendung (0..1); Easing und Bewegung kommen aus lowerThirdAnimState. */
export function drawLowerThird(ctx: Ctx2D, c: LowerThirdContent, m: LTLayout, pin: number, pout: number) {
  const a = lowerThirdAnimState(c.anim, pin, pout);
  if (a.p <= 0) return;
  ctx.save();
  ctx.globalAlpha *= a.alpha;
  ctx.translate(a.dx * m.w, a.dy * m.h);
  if (a.scale !== 1) ctx.scale(a.scale, a.scale);
  if (a.reveal < 1) {
    const rw = m.w * a.reveal;
    const x = c.align === 'right' ? m.w / 2 - rw : c.align === 'center' ? -rw / 2 : -m.w / 2;
    ctx.beginPath();
    ctx.rect(x - 8, -m.h / 2 - m.h, rw + 16 * (c.align === 'center' ? 1 : 0.5), m.h * 3);
    ctx.clip();
  }
  drawBody(ctx, c, m);
  ctx.restore();
}

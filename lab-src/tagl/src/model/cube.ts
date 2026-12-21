/**
 * 3D-LUTs: .cube-Parser (Adobe/Resolve-Format), kompakte Ablage im Projekt (Base64, 8 Bit) und
 * trilineare Abtastung (CPU-Referenz zum GPU-Shader).
 *
 * Grenzen: LUT_SIZE_MAX = 65 (65³·3 Byte ≈ 824 KB roh); nur LUT_3D_SIZE (keine 1D-LUTs); DOMAIN_MIN/MAX
 * ≠ 0/1 werden unterstützt, indem der Eingang darauf normalisiert wird; Werte ausserhalb 0…1 werden
 * auf 0…1 geklemmt (8-Bit-Ablage, Ausgabe ist ohnehin SDR).
 */
import type { LutAsset } from './types';

export const LUT_SIZE_MIN = 2;
export const LUT_SIZE_MAX = 65;

export interface CubeLut {
  title: string;
  size: number;
  /** size³·3 Gleitkommawerte 0…1, R am schnellsten, dann G, dann B */
  data: Float32Array;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function parseCube(text: string): CubeLut {
  let title = '';
  let size = 0;
  let dmin: [number, number, number] = [0, 0, 0];
  let dmax: [number, number, number] = [1, 1, 1];
  let sawSize1D = false;
  const vals: number[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let ln = 0; ln < lines.length; ln++) {
    let line = lines[ln];
    const hash = line.indexOf('#');
    if (hash >= 0) line = line.slice(0, hash);
    line = line.trim();
    if (!line) continue;
    const first = line.charCodeAt(0);
    const isNum = (first >= 48 && first <= 57) || first === 45 || first === 43 || first === 46;
    if (!isNum) {
      const [key, ...rest] = line.split(/\s+/);
      const arg = rest.join(' ');
      switch (key.toUpperCase()) {
        case 'TITLE':
          title = arg.replace(/^"|"$/g, '');
          break;
        case 'LUT_3D_SIZE': {
          size = Number(arg);
          if (!Number.isInteger(size) || size < LUT_SIZE_MIN) throw new Error(`Ungültige LUT_3D_SIZE «${arg}»`);
          if (size > LUT_SIZE_MAX) throw new Error(`LUT zu gross: ${size}³ (maximal ${LUT_SIZE_MAX}³)`);
          break;
        }
        case 'LUT_1D_SIZE':
          sawSize1D = true;
          break;
        case 'DOMAIN_MIN':
        case 'DOMAIN_MAX': {
          const v = rest.map(Number);
          if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) throw new Error(`Ungültige ${key} in Zeile ${ln + 1}`);
          if (key.toUpperCase() === 'DOMAIN_MIN') dmin = v as [number, number, number];
          else dmax = v as [number, number, number];
          break;
        }
        default:
          break; // unbekannte Schlüsselwörter (LUT_IN_VIDEO_RANGE …) ignorieren
      }
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length !== 3) throw new Error(`Zeile ${ln + 1}: drei Werte erwartet`);
    const r = Number(parts[0]);
    const g = Number(parts[1]);
    const b = Number(parts[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) throw new Error(`Zeile ${ln + 1}: ungültige Zahl`);
    vals.push(r, g, b);
    if (size > LUT_SIZE_MAX ** 3) throw new Error('LUT zu gross');
  }
  if (!size) throw new Error(sawSize1D ? '1D-LUTs werden nicht unterstützt' : 'LUT_3D_SIZE fehlt');
  const expected = size * size * size * 3;
  if (vals.length !== expected) throw new Error(`Falsche Anzahl Einträge: ${vals.length / 3} statt ${size ** 3}`);
  for (let i = 0; i < 3; i++) if (!(dmax[i] > dmin[i])) throw new Error('DOMAIN_MAX muss grösser als DOMAIN_MIN sein');
  const data = new Float32Array(expected);
  for (let i = 0; i < expected; i++) data[i] = clamp01(vals[i]);
  return { title, size, data, domainMin: dmin, domainMax: dmax };
}

/* ---------------------------------------------------------------- Ablage im Projekt (Base64, 8 Bit) */

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Wandelt eine geparste LUT in die Projekt-Ablage; Domain wird dabei eingerechnet (Eingang 0…1). */
export function lutToAsset(id: string, name: string, lut: CubeLut): LutAsset {
  const bytes = new Uint8Array(lut.data.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(clamp01(lut.data[i]) * 255);
  return { id, name, size: lut.size, data: toBase64(bytes) };
}

/** Prüft ein LutAsset aus einer Datei; ungültige Einträge → null. */
export function validLutAsset(a: any): LutAsset | null {
  if (!a || typeof a.id !== 'string' || typeof a.data !== 'string') return null;
  const size = a.size;
  if (!Number.isInteger(size) || size < LUT_SIZE_MIN || size > LUT_SIZE_MAX) return null;
  try {
    if (atob(a.data).length !== size ** 3 * 3) return null;
  } catch {
    return null;
  }
  return { id: a.id, name: typeof a.name === 'string' ? a.name : a.id, size, data: a.data };
}

const decoded = new WeakMap<LutAsset, CubeLut>();

/** Dekodiert eine LUT (gecacht je Asset-Objekt). */
export function decodeLut(a: LutAsset): CubeLut {
  let l = decoded.get(a);
  if (l) return l;
  const bytes = fromBase64(a.data);
  const data = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) data[i] = bytes[i] / 255;
  l = { title: a.name, size: a.size, data, domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
  decoded.set(a, l);
  return l;
}

/** Trilineare Abtastung (Referenz zum Shader). rgb 0…1. */
export function sampleLut(lut: CubeLut, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size;
  const f = (v: number, i: number) => clamp01((v - lut.domainMin[i]) / (lut.domainMax[i] - lut.domainMin[i])) * (n - 1);
  const x = f(r, 0);
  const y = f(g, 1);
  const z = f(b, 2);
  const x0 = Math.min(n - 2, Math.floor(x));
  const y0 = Math.min(n - 2, Math.floor(y));
  const z0 = Math.min(n - 2, Math.floor(z));
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const out: [number, number, number] = [0, 0, 0];
  const at = (xi: number, yi: number, zi: number, c: number) => lut.data[((zi * n + yi) * n + xi) * 3 + c];
  for (let c = 0; c < 3; c++) {
    const c00 = at(x0, y0, z0, c) * (1 - fx) + at(x0 + 1, y0, z0, c) * fx;
    const c10 = at(x0, y0 + 1, z0, c) * (1 - fx) + at(x0 + 1, y0 + 1, z0, c) * fx;
    const c01 = at(x0, y0, z0 + 1, c) * (1 - fx) + at(x0 + 1, y0, z0 + 1, c) * fx;
    const c11 = at(x0, y0 + 1, z0 + 1, c) * (1 - fx) + at(x0 + 1, y0 + 1, z0 + 1, c) * fx;
    out[c] = (c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz;
  }
  return out;
}

/** Neutrale LUT (Identität) – für Tests und als Fallback. */
export function identityLut(size = 17): CubeLut {
  const data = new Float32Array(size ** 3 * 3);
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        data[i++] = r / (size - 1);
        data[i++] = g / (size - 1);
        data[i++] = b / (size - 1);
      }
  return { title: 'Identity', size, data, domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
}

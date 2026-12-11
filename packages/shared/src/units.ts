export const LOCALES = ['zh', 'en'] as const;
export type LocaleCode = typeof LOCALES[number];

export const UNIT_SYSTEMS = ['metric', 'imperial'] as const;
export type UnitSystem = typeof UNIT_SYSTEMS[number];

export const SIZE_SYSTEMS = ['INTL', 'CN', 'US', 'EU', 'UK'] as const;
export type SizeSystem = typeof SIZE_SYSTEMS[number];

export const CM_PER_INCH = 2.54;
export const LBS_PER_KG = 2.2046226218;

export function isLocale(v: unknown): v is LocaleCode {
  return typeof v === 'string' && (LOCALES as readonly string[]).includes(v);
}

export function isUnitSystem(v: unknown): v is UnitSystem {
  return typeof v === 'string' && (UNIT_SYSTEMS as readonly string[]).includes(v);
}

export function isSizeSystem(v: unknown): v is SizeSystem {
  return typeof v === 'string' && (SIZE_SYSTEMS as readonly string[]).includes(v);
}

export function defaultUnitForLocale(locale: LocaleCode): UnitSystem {
  return locale === 'en' ? 'imperial' : 'metric';
}

function roundTo(n: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(n * factor) / factor;
}

export function cmToInches(cm: number, decimals = 1): number {
  return roundTo(cm / CM_PER_INCH, decimals);
}

export function inchesToCm(inches: number, decimals = 1): number {
  return roundTo(inches * CM_PER_INCH, decimals);
}

export function cmToFeetInches(cm: number): { feet: number; inches: number; totalInches: number } {
  const totalInches = Math.max(0, Math.round(cm / CM_PER_INCH));
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  return { feet, inches, totalInches };
}

export function feetInchesToCm(feet: number, inches = 0): number {
  return roundTo((feet * 12 + inches) * CM_PER_INCH, 1);
}

export function formatHeight(cm: number, unit: UnitSystem): string {
  if (unit === 'imperial') {
    const { feet, inches } = cmToFeetInches(cm);
    return `${feet}'${inches}"`;
  }
  return `${Math.round(cm)} cm`;
}

export function kgToLbs(kg: number): number {
  return Math.round(kg * LBS_PER_KG);
}

export function lbsToKg(lbs: number, decimals = 1): number {
  return roundTo(lbs / LBS_PER_KG, decimals);
}

export function formatWeight(kg: number, unit: UnitSystem): string {
  if (unit === 'imperial') return `${kgToLbs(kg)} lbs`;
  return `${Math.round(kg)} kg`;
}

export function dimToDisplay(dim: string, value: number, unit: UnitSystem): number {
  if (unit === 'metric') return roundTo(value, 1);
  if (dim === 'weight') return kgToLbs(value);
  return cmToInches(value, 1);
}

export function dimToCanonical(dim: string, value: number, unit: UnitSystem): number {
  if (unit === 'metric') return roundTo(value, 1);
  if (dim === 'weight') return lbsToKg(value, 1);
  return inchesToCm(value, 1);
}

export function dimUnitSuffix(dim: string, unit: UnitSystem): string {
  if (dim === 'weight') return unit === 'imperial' ? 'lbs' : 'kg';
  return unit === 'imperial' ? 'in' : 'cm';
}

export function formatSizeLabel(label: string, sizeSystem?: SizeSystem): string {
  const clean = String(label || '').trim();
  if (!clean) return '';
  if (!sizeSystem || sizeSystem === 'INTL' || sizeSystem === 'CN') return clean;
  if (new RegExp(`^${sizeSystem}\\b`, 'i').test(clean)) return clean;
  return `${sizeSystem} ${clean}`;
}

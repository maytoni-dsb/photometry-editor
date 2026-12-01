/** Ядро: форматы, модель, проверки. Без интерфейса — используется и в браузере, и в тестах. */

export * from './model';
export * from './issues';
export * from './angles';
export * from './flux';
export { parseIES, writeIES, type WriteIesOptions, type IesDims } from './ies';
export { parseLDT, writeLDT, type WriteLdtOptions, type WriteLdtResult } from './ldt';
export { typeBToC, intensityB, cgToHV } from './typeb';
export { diffIntensity, type DiffResult } from './compare';
export { validatePhotometry, comparePair, checkArticle, articleFromFileName } from './validate';

import { parseIES } from './ies';
import { parseLDT } from './ldt';
import type { ParseResult } from './model';

/** Читает файл по расширению или содержимому. */
export function parseFile(bytes: Uint8Array, fileName: string): ParseResult {
  if (/\.ldt$/i.test(fileName)) return parseLDT(bytes, fileName);
  if (/\.ies$/i.test(fileName)) return parseIES(bytes, fileName);
  const head = new TextDecoder().decode(bytes.slice(0, 200));
  return /IESNA|TILT=/i.test(head) ? parseIES(bytes, fileName) : parseLDT(bytes, fileName);
}
export { summarize, referenceFlux, canCutToLower, type PhotometrySummary, type ReferenceFluxKind } from './summary';
export {
  applyOp,
  normalize,
  mirror,
  rotate,
  symmetrize,
  regrid,
  smooth,
  sumBodies,
  compactSymmetry,
  naturalSteps,
  rotatedDirection,
  rotationMatrix,
  OpError,
  type OpSpec,
  type OpResult,
  type SumComponent,
  type RotationStep,
  type RotationAxis,
  type NormalizeMode,
  type MirrorPlane,
  type GammaRange,
} from './ops';
export { beamAngles, planeAngles, type PlaneAngles, type BeamDefinition } from './beam';
export {
  fluxBetween,
  zonalFluxes,
  cieFluxCode,
  cieClass,
  luminousArea,
  projectedArea,
  luminance,
  luminanceTable,
  SUMMARY_ZONES,
  CIE_CONES,
  directRatios,
  ROOM_INDICES,
  DR_DEFAULT_SPACING,
  type DrSpacing,
  type Zone,
  type ZonalResult,
  type CieFluxCode,
  type CieClass,
  type LuminousArea,
  type LuminanceTable,
} from './calc';
export { ugrTable, ugrRef, UGR_REF_ROOM, guthIndex, UGR_ROOMS, UGR_REFLECTANCES, UGR_H, type UgrTable, type UgrOptions, type UgrError } from './ugr';
export { applyWork, denseFrom, patchWork, pchip, sample, sumWorks, workFrom, type OutGrid, type Work, type WorkComponent, type WorkResult } from './work';

/**
 * Convertit un déplacement en pixels écran en unités du viewBox (preserveAspectRatio « meet » :
 * échelle uniforme, la plus grande des deux). Sans taille écran connue, l'échelle vaut 1.
 */
export function clientDeltaToUnits(
  dx: number,
  dy: number,
  viewBoxW: number,
  viewBoxH: number,
  clientW: number,
  clientH: number,
): { dx: number; dy: number } {
  if (clientW <= 0 || clientH <= 0) return { dx, dy };
  const s = Math.max(viewBoxW / clientW, viewBoxH / clientH);
  return { dx: dx * s, dy: dy * s };
}

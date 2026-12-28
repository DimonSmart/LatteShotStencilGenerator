import type { ArtworkPlacement, WorkingRectangle } from './artwork-placement';
import type { PlanarArtwork } from './svg-artwork-adapter';
import type { TemplateGeometry } from './template-geometry';
import { captionOutline } from './font-outline-adapter';
import type { BundledFontId } from './font-catalog';
import { captionOrigin, type CaptionHorizontalAlignment, type CaptionRectangle, type CaptionVerticalAlignment } from './caption-layout';

export interface Bridge { readonly x: number; readonly y: number; readonly width: number; readonly direction: 'left' | 'right' | 'up' | 'down'; }
export interface BridgeSettings { readonly width: number; readonly count: number; }
export interface MeshGeometry { readonly positions: Float32Array; readonly indices: Uint32Array; }
export interface GeneratedStencil extends MeshGeometry {
  readonly bridges: readonly Bridge[];
  readonly bridgeShortfallIslandCount?: number;
  readonly base?: MeshGeometry;
  readonly caption?: MeshGeometry;
  readonly outline?: MeshGeometry;
}

type ManifoldApi = Awaited<ReturnType<typeof import('manifold-3d').default>>;
type CrossSection = InstanceType<ManifoldApi['CrossSection']>;
type Solid = InstanceType<ManifoldApi['Manifold']>;
type SectionPolygons = ReturnType<CrossSection['toPolygons']>;
type Direction = Bridge['direction'];

interface WorldWorkingBounds { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number; }
interface BridgeCandidate { readonly bridge: Bridge; readonly area: number; readonly span: number; readonly transverse: number; readonly patch: SectionPolygons; }
interface ValidatedBridge { readonly cutterSection: CrossSection; readonly cutter: Solid; readonly result: Solid; }

const directions: readonly Direction[] = ['left', 'right', 'up', 'down'];
const directionRank = (direction: Direction): number => directions.indexOf(direction);
export const MIN_BRIDGE_CENTER_SPACING_FACTOR = 1.5;
const MAX_BRIDGE_COUNT = 8;
const EXTRA_TRANSVERSE_SAMPLE_COUNT = MAX_BRIDGE_COUNT * 2 + 1;

function worldWorkingBounds(rectangle: WorkingRectangle, template: TemplateGeometry): WorldWorkingBounds {
  const left = template.bounds.min[0] + rectangle.x;
  const right = left + rectangle.width;
  const top = template.bounds.max[1] - rectangle.y;
  const bottom = top - rectangle.height;
  return { left, right, top, bottom };
}

function geometryTolerance(bounds: WorldWorkingBounds): number {
  return Math.max(1, bounds.right - bounds.left, bounds.top - bounds.bottom) * 1e-8;
}

function orderBridgeDirections(targetBounds: ReturnType<CrossSection['bounds']>, work: WorldWorkingBounds): Direction[] {
  const distances: Record<Direction, number> = {
    left: targetBounds.min[0] - work.left,
    right: work.right - targetBounds.max[0],
    up: work.top - targetBounds.max[1],
    down: targetBounds.min[1] - work.bottom,
  };
  return [...directions].sort((a, b) => distances[a] - distances[b] || directionRank(a) - directionRank(b));
}

function collectTransverseCandidates(targetSection: CrossSection, direction: Direction, work: WorldWorkingBounds, width: number, requestedCount: number): number[] {
  const bounds = targetSection.bounds();
  const horizontal = direction === 'left' || direction === 'right';
  const values = [horizontal ? (bounds.min[1] + bounds.max[1]) / 2 : (bounds.min[0] + bounds.max[0]) / 2];
  for (const polygon of targetSection.toPolygons()) {
    for (let index = 0; index < polygon.length; index += 1) {
      const point = polygon[index];
      const next = polygon[(index + 1) % polygon.length];
      values.push(horizontal ? point[1] : point[0]);
      values.push(horizontal ? (point[1] + next[1]) / 2 : (point[0] + next[0]) / 2);
    }
  }

  const tolerance = geometryTolerance(work);
  const half = width / 2;
  if (requestedCount > 1) {
    const targetMin = horizontal ? bounds.min[1] : bounds.min[0];
    const targetMax = horizontal ? bounds.max[1] : bounds.max[0];
    const sampleMin = targetMin + half;
    const sampleMax = targetMax - half;
    if (sampleMax >= sampleMin - tolerance) {
      if (Math.abs(sampleMax - sampleMin) <= tolerance) values.push((sampleMin + sampleMax) / 2);
      else {
        for (let index = 0; index < EXTRA_TRANSVERSE_SAMPLE_COUNT; index += 1) {
          values.push(sampleMin + (sampleMax - sampleMin) * index / (EXTRA_TRANSVERSE_SAMPLE_COUNT - 1));
        }
      }
    }
  }

  const min = horizontal ? work.bottom : work.left;
  const max = horizontal ? work.top : work.right;
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const unique: number[] = [];
  for (const value of sorted) {
    if (value - half < min - tolerance || value + half > max + tolerance) continue;
    if (!unique.length || Math.abs(value - unique[unique.length - 1]) > tolerance) unique.push(value);
  }
  return unique;
}

function createProbe(CrossSectionCtor: ManifoldApi['CrossSection'], direction: Direction, transverse: number, width: number, work: WorldWorkingBounds): CrossSection {
  const half = width / 2;
  const polygon: Array<[number, number]> = direction === 'left' || direction === 'right'
    ? [[work.left, transverse - half], [work.right, transverse - half], [work.right, transverse + half], [work.left, transverse + half]]
    : [[transverse - half, work.bottom], [transverse + half, work.bottom], [transverse + half, work.top], [transverse - half, work.top]];
  return new CrossSectionCtor([polygon], 'NonZero');
}

function firstContactCoordinate(targetContact: CrossSection, direction: Direction): number {
  const bounds = targetContact.bounds();
  if (direction === 'left') return bounds.min[0];
  if (direction === 'right') return bounds.max[0];
  if (direction === 'up') return bounds.max[1];
  return bounds.min[1];
}

function transverseOverlap(a: ReturnType<CrossSection['bounds']>, b: ReturnType<CrossSection['bounds']>, direction: Direction): number {
  return direction === 'left' || direction === 'right'
    ? Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1])
    : Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]);
}

function distanceBeforeContact(bounds: ReturnType<CrossSection['bounds']>, direction: Direction, firstContact: number): number {
  if (direction === 'left') return firstContact - bounds.max[0];
  if (direction === 'right') return bounds.min[0] - firstContact;
  if (direction === 'up') return bounds.min[1] - firstContact;
  return firstContact - bounds.max[1];
}

function findAdjacentOpeningPart(parts: readonly CrossSection[], targetContact: CrossSection, direction: Direction, firstContact: number, tolerance: number): CrossSection | undefined {
  const targetBounds = targetContact.bounds();
  return parts
    .map((part) => ({ part, bounds: part.bounds() }))
    .map((item) => ({ ...item, distance: distanceBeforeContact(item.bounds, direction, firstContact) }))
    .filter((item) => item.distance >= -tolerance && item.distance <= tolerance && transverseOverlap(item.bounds, targetBounds, direction) > tolerance)
    .sort((a, b) => a.distance - b.distance || b.part.area() - a.part.area() || a.bounds.min[0] - b.bounds.min[0] || a.bounds.min[1] - b.bounds.min[1])[0]?.part;
}

function buildBridgeCandidate(CrossSectionCtor: ManifoldApi['CrossSection'], cutterSection: CrossSection, targetSection: CrossSection, direction: Direction, transverse: number, width: number, work: WorldWorkingBounds): BridgeCandidate | undefined {
  let probe: CrossSection | undefined;
  let targetContact: CrossSection | undefined;
  let insideOpening: CrossSection | undefined;
  let openingParts: CrossSection[] = [];
  try {
    probe = createProbe(CrossSectionCtor, direction, transverse, width, work);
    targetContact = probe.intersect(targetSection);
    if (targetContact.isEmpty()) return undefined;
    const firstContact = firstContactCoordinate(targetContact, direction);
    insideOpening = probe.intersect(cutterSection);
    if (insideOpening.isEmpty()) return undefined;
    openingParts = insideOpening.decompose();
    const bridgePatch = findAdjacentOpeningPart(openingParts, targetContact, direction, firstContact, geometryTolerance(work));
    if (!bridgePatch) return undefined;
    const patchBounds = bridgePatch.bounds();
    const span = direction === 'left' || direction === 'right'
      ? patchBounds.max[0] - patchBounds.min[0]
      : patchBounds.max[1] - patchBounds.min[1];
    const area = bridgePatch.area();
    if (!Number.isFinite(area) || area <= 0 || !Number.isFinite(span) || span <= 0) return undefined;
    const bridge: Bridge = direction === 'left' || direction === 'right'
      ? { x: firstContact, y: transverse, width, direction }
      : { x: transverse, y: firstContact, width, direction };
    return { bridge, area, span, transverse, patch: bridgePatch.toPolygons() };
  } finally {
    for (const part of openingParts) part.delete();
    insideOpening?.delete();
    targetContact?.delete();
    probe?.delete();
  }
}

function compareBridgeCandidates(a: BridgeCandidate, b: BridgeCandidate): number {
  return a.area - b.area
    || a.span - b.span
    || directionRank(a.bridge.direction) - directionRank(b.bridge.direction)
    || a.transverse - b.transverse
    || a.bridge.x - b.bridge.x
    || a.bridge.y - b.bridge.y;
}

function collectBridgeCandidates(CrossSectionCtor: ManifoldApi['CrossSection'], cutterSection: CrossSection, targetSection: CrossSection, width: number, work: WorldWorkingBounds, requestedCount: number): BridgeCandidate[] {
  const candidates: BridgeCandidate[] = [];
  for (const direction of orderBridgeDirections(targetSection.bounds(), work)) {
    for (const transverse of collectTransverseCandidates(targetSection, direction, work, width, requestedCount)) {
      const candidate = buildBridgeCandidate(CrossSectionCtor, cutterSection, targetSection, direction, transverse, width, work);
      if (candidate) candidates.push(candidate);
    }
  }
  return candidates.sort(compareBridgeCandidates);
}

function bridgeContactDistance(a: BridgeCandidate, b: BridgeCandidate): number {
  return Math.hypot(a.bridge.x - b.bridge.x, a.bridge.y - b.bridge.y);
}

function selectBridgeCandidates(candidates: readonly BridgeCandidate[], seed: BridgeCandidate, requestedCount: number, width: number): BridgeCandidate[] {
  if (!candidates.length || requestedCount <= 0) return [];
  const selected = [seed];
  const remaining = candidates.filter((candidate) => candidate !== seed);
  const minimumSpacing = width * MIN_BRIDGE_CENTER_SPACING_FACTOR;

  while (selected.length < requestedCount && remaining.length) {
    let bestIndex = -1;
    let bestDistance = -Infinity;
    for (let index = 0; index < remaining.length; index += 1) {
      const candidate = remaining[index];
      const minimumDistance = Math.min(...selected.map((existing) => bridgeContactDistance(candidate, existing)));
      if (minimumDistance < minimumSpacing) continue;
      if (minimumDistance > bestDistance || (minimumDistance === bestDistance && (bestIndex < 0 || compareBridgeCandidates(candidate, remaining[bestIndex]) < 0))) {
        bestIndex = index;
        bestDistance = minimumDistance;
      }
    }
    if (bestIndex < 0) break;
    selected.push(remaining[bestIndex]);
    remaining.splice(bestIndex, 1);
  }

  return selected;
}

function extrudeSection(section: CrossSection, height: number, z0: number): Solid {
  const extruded = section.extrude(height);
  try { return extruded.translate([0, 0, z0]); }
  finally { extruded.delete(); }
}

function validateBridgeCandidates(CrossSectionCtor: ManifoldApi['CrossSection'], base: Solid, cutterSection: CrossSection, candidates: readonly BridgeCandidate[], height: number, z0: number, currentPieceCount: number): ValidatedBridge | undefined {
  if (!candidates.length) return undefined;
  const patches: CrossSection[] = [];
  const intermediateSections: CrossSection[] = [];
  let workingSection = cutterSection;
  let nextCutter: Solid | undefined;
  let nextResult: Solid | undefined;
  let keepFinalSection = false;
  try {
    for (const candidate of candidates) {
      const patch = new CrossSectionCtor(candidate.patch, 'NonZero');
      patches.push(patch);
      const updatedSection = workingSection.subtract(patch);
      intermediateSections.push(updatedSection);
      workingSection = updatedSection;
    }

    nextCutter = extrudeSection(workingSection, height, z0);
    nextResult = base.subtract(nextCutter);
    assertPrintable(nextResult);
    const nextPieces = nextResult.decompose();
    try {
      if (nextPieces.length >= currentPieceCount) return undefined;
    } finally {
      for (const piece of nextPieces) piece.delete();
    }

    keepFinalSection = true;
    const validated = { cutterSection: workingSection, cutter: nextCutter, result: nextResult };
    nextCutter = undefined;
    nextResult = undefined;
    return validated;
  } finally {
    nextResult?.delete();
    nextCutter?.delete();
    for (let index = 0; index < intermediateSections.length; index += 1) {
      if (!keepFinalSection || index !== intermediateSections.length - 1) intermediateSections[index].delete();
    }
    for (const patch of patches) patch.delete();
  }
}

export function placedArtworkPolygons(artwork: PlanarArtwork, placement: ArtworkPlacement, template: TemplateGeometry): Array<Array<[number, number]>> {
  return artwork.contours.map((contour) => contour.points.map(([x, y]) => [
    template.bounds.min[0] + x * placement.scale + placement.x,
    template.bounds.max[1] - (y * placement.scale + placement.y),
  ]));
}

function assertPrintable(solid: Solid): void {
  const mesh = solid.getMesh();
  if (solid.isEmpty() || solid.status() !== 'NoError' || !Number.isFinite(solid.volume()) || solid.volume() <= 0 || mesh.triVerts.length < 3 || !Array.from(mesh.vertProperties).every(Number.isFinite)) {
    throw new Error('Stencil boolean did not produce a finite, non-empty manifold solid.');
  }
}

export interface CaptionSettings { readonly text: string; readonly font: BundledFontId; readonly horizontalAlignment: CaptionHorizontalAlignment; readonly verticalAlignment: CaptionVerticalAlignment; readonly rectangle: CaptionRectangle; readonly size: number; readonly embossHeight: number; }

function captionPolygons(template: TemplateGeometry, caption: CaptionSettings): Array<Array<[number, number]>> {
  if (!caption.text) return [];
  if (!Number.isFinite(caption.embossHeight) || caption.embossHeight <= 0) throw new Error('Caption emboss height must be positive.');
  const outline = captionOutline(caption.text, caption.font, caption.size);
  const topWidth = template.bounds.max[0] - template.bounds.min[0];
  const topHeight = template.bounds.max[1] - template.bounds.min[1];
  const { rectangle } = caption;
  if (rectangle.left < 0 || rectangle.top < 0 || rectangle.right > topWidth || rectangle.bottom > topHeight) throw new Error('Caption rectangle must fit completely on the template top surface.');
  const [originX, originY] = captionOrigin(rectangle, outline.bounds.maxX, outline.bounds.maxY, caption.horizontalAlignment, caption.verticalAlignment);
  return outline.contours.map((contour) => contour.map(([x, y]) => [template.bounds.min[0] + originX + x, template.bounds.max[1] - (originY + y)]));
}

function meshGeometry(solid: Solid): MeshGeometry {
  const mesh = solid.getMesh();
  return { positions: new Float32Array(mesh.vertProperties), indices: new Uint32Array(mesh.triVerts) };
}

function materialMeshes(api: ManifoldApi, result: Solid, opening: CrossSection, template: TemplateGeometry,
  caption?: CaptionSettings, outlineWidth?: number): Omit<GeneratedStencil, 'bridges'> {
  let raised: Solid | undefined;
  let complete: Solid | undefined;
  let outline: Solid | undefined;
  let base: Solid | undefined;
  try {
    if (caption?.text) {
      const section = new api.CrossSection(captionPolygons(template, caption), 'NonZero');
      try {
        if (section.isEmpty()) throw new Error('Caption does not produce printable closed glyph outlines.');
        raised = extrudeSection(section, caption.embossHeight, template.bounds.max[2]);
      } finally { section.delete(); }
      complete = api.Manifold.union(result, raised);
      assertPrintable(complete);
      const pieces = complete.decompose();
      try {
        if (pieces.length !== 1) throw new Error('Caption is detached. Move it onto the solid card surface.');
      } finally { for (const piece of pieces) piece.delete(); }
    }
    if (outlineWidth !== undefined) {
      const offset = opening.offset(outlineWidth, 'Round', 2, 32);
      const expanded = offset.simplify(0.001);
      offset.delete();
      try {
        const mask = extrudeSection(expanded, template.bounds.max[2] - template.bounds.min[2] + 2, template.bounds.min[2] - 1);
        try { [outline, base] = result.split(mask); }
        finally { mask.delete(); }
      } finally { expanded.delete(); }
      if (base.isEmpty() || outline.isEmpty()) throw new Error('Adjust outline width to leave both base and outline material.');
      assertPrintable(base);
      assertPrintable(outline);
    }
    return {
      ...meshGeometry(complete ?? result),
      base: base || raised ? meshGeometry(base ?? result) : undefined,
      caption: raised && meshGeometry(raised),
      outline: outline && meshGeometry(outline),
    };
  } finally {
    base?.delete();
    outline?.delete();
    complete?.delete();
    raised?.delete();
  }
}

export function generateStencil(api: ManifoldApi, template: TemplateGeometry, artwork: PlanarArtwork, placement: ArtworkPlacement, rectangle: WorkingRectangle, bridgeSettings: BridgeSettings, caption?: CaptionSettings, outlineWidth?: number): GeneratedStencil {
  if (outlineWidth !== undefined && (!Number.isFinite(outlineWidth) || outlineWidth <= 0 ||
    outlineWidth > Math.hypot(template.bounds.max[0] - template.bounds.min[0], template.bounds.max[1] - template.bounds.min[1]))) {
    throw new Error('Outline width must be positive and fit the card.');
  }
  const bridgeWidth = bridgeSettings.width;
  const bridgeCount = bridgeSettings.count;
  if (!Number.isFinite(bridgeWidth) || bridgeWidth < 0.8) throw new Error('Minimum bridge width must be at least 0.8 mm.');
  if (!Number.isInteger(bridgeCount) || bridgeCount < 1 || bridgeCount > MAX_BRIDGE_COUNT) throw new Error('Bridge count must be an integer between 1 and 8.');

  const { Mesh, Manifold, CrossSection } = api;
  const templateMesh = new Mesh({ numProp: 3, vertProperties: template.positions, triVerts: template.indices });
  templateMesh.merge();
  const base = new Manifold(templateMesh);
  let cutterSection: CrossSection | undefined;
  let cutter: Solid | undefined;
  let result: Solid | undefined;
  try {
    assertPrintable(base);
    const contours = placedArtworkPolygons(artwork, placement, template);
    const fillRule = artwork.contours.some((contour) => contour.fillRule === 'evenodd') ? 'EvenOdd' : 'NonZero';
    cutterSection = new CrossSection(contours, fillRule);
    if (cutterSection.isEmpty()) throw new Error('Artwork does not produce a valid filled opening.');
    const z0 = template.bounds.min[2] - 1;
    const height = template.bounds.max[2] - template.bounds.min[2] + 2;
    const work = worldWorkingBounds(rectangle, template);
    const bridges: Bridge[] = [];
    let bridgeShortfallIslandCount = 0;
    cutter = extrudeSection(cutterSection, height, z0);
    result = base.subtract(cutter);

    while (true) {
      assertPrintable(result);
      const pieces = result.decompose();
      try {
        if (pieces.length === 1) {
          return { ...materialMeshes(api, result, cutterSection, template, caption, outlineWidth), bridges, bridgeShortfallIslandCount };
        }

        pieces.sort((a, b) => b.volume() - a.volume());
        let bridged = false;
        for (const detached of pieces.slice(1)) {
          const targetSection = detached.project();
          try {
            const candidates = collectBridgeCandidates(CrossSection, cutterSection, targetSection, bridgeWidth, work, bridgeCount);
            let seed: BridgeCandidate | undefined;
            let seedValidation: ValidatedBridge | undefined;
            for (const candidate of candidates) {
              const validated = validateBridgeCandidates(CrossSection, base, cutterSection, [candidate], height, z0, pieces.length);
              if (!validated) continue;
              seed = candidate;
              seedValidation = validated;
              break;
            }
            if (!seed || !seedValidation) continue;

            let acceptedCandidates: readonly BridgeCandidate[] = [seed];
            let acceptedValidation = seedValidation;
            if (bridgeCount > 1) {
              const distributedCandidates = selectBridgeCandidates(candidates, seed, candidates.length, bridgeWidth);
              for (const candidate of distributedCandidates.slice(1)) {
                if (acceptedCandidates.length >= bridgeCount) break;
                const group = [...acceptedCandidates, candidate];
                const validated = validateBridgeCandidates(CrossSection, base, cutterSection, group, height, z0, pieces.length);
                if (!validated) continue;
                acceptedValidation.result.delete();
                acceptedValidation.cutter.delete();
                acceptedValidation.cutterSection.delete();
                acceptedCandidates = group;
                acceptedValidation = validated;
              }
            }

            const previousSection = cutterSection;
            const previousCutter = cutter;
            const previousResult = result;
            cutterSection = acceptedValidation.cutterSection;
            cutter = acceptedValidation.cutter;
            result = acceptedValidation.result;
            bridges.push(...acceptedCandidates.map((candidate) => candidate.bridge));
            if (acceptedCandidates.length < bridgeCount) bridgeShortfallIslandCount += 1;
            previousResult.delete();
            previousCutter.delete();
            previousSection.delete();
            bridged = true;
          } finally {
            targetSection.delete();
          }
          if (bridged) break;
        }
        if (!bridged) throw new Error('Unable to create a manufacturable bridge inside the artwork area for a detached island.');
      } finally {
        for (const piece of pieces) piece.delete();
      }
    }
  } finally {
    result?.delete();
    cutter?.delete();
    cutterSection?.delete();
    base.delete();
  }
}

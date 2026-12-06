// WebAssembly bridge for wasm/rblx_rigger.wasm
// Executes geometry normalization, Roblox R15/R6 part classification,
// joint pivot placement, skin weight assignment, and texture atlas compositing on-device.

import * as THREE from 'three';

export const R15_BONE_DEFS = [
  { index: 0, name: 'Root', parent: -1 },
  { index: 1, name: 'LowerTorso', parent: 0 },
  { index: 2, name: 'UpperTorso', parent: 1 },
  { index: 3, name: 'Head', parent: 2 },
  { index: 4, name: 'LeftUpperArm', parent: 2 },
  { index: 5, name: 'LeftLowerArm', parent: 4 },
  { index: 6, name: 'LeftHand', parent: 5 },
  { index: 7, name: 'RightUpperArm', parent: 2 },
  { index: 8, name: 'RightLowerArm', parent: 7 },
  { index: 9, name: 'RightHand', parent: 8 },
  { index: 10, name: 'LeftUpperLeg', parent: 1 },
  { index: 11, name: 'LeftLowerLeg', parent: 10 },
  { index: 12, name: 'LeftFoot', parent: 11 },
  { index: 13, name: 'RightUpperLeg', parent: 1 },
  { index: 14, name: 'RightLowerLeg', parent: 13 },
  { index: 15, name: 'RightFoot', parent: 14 },
];

export const R6_BONE_DEFS = [
  { index: 0, name: 'Root', parent: -1 },
  { index: 1, name: 'Torso', parent: 0 },
  { index: 2, name: 'Head', parent: 1 },
  { index: 3, name: 'LeftArm', parent: 1 },
  { index: 4, name: 'RightArm', parent: 1 },
  { index: 5, name: 'LeftLeg', parent: 1 },
  { index: 6, name: 'RightLeg', parent: 1 },
];

// Maps WASM 16-bone indices -> 7-bone R6 indices
const R15_TO_R6_MAP = [
  0, // 0 Root -> 0 Root
  1, // 1 LowerTorso -> 1 Torso
  1, // 2 UpperTorso -> 1 Torso
  2, // 3 Head -> 2 Head
  3, // 4 LeftUpperArm -> 3 LeftArm
  3, // 5 LeftLowerArm -> 3 LeftArm
  3, // 6 LeftHand -> 3 LeftArm
  4, // 7 RightUpperArm -> 4 RightArm
  4, // 8 RightLowerArm -> 4 RightArm
  4, // 9 RightHand -> 4 RightArm
  5, // 10 LeftUpperLeg -> 5 LeftLeg
  5, // 11 LeftLowerLeg -> 5 LeftLeg
  5, // 12 LeftFoot -> 5 LeftLeg
  6, // 13 RightUpperLeg -> 6 RightLeg
  6, // 14 RightLowerLeg -> 6 RightLeg
  6, // 15 RightFoot -> 6 RightLeg
];

// Source WASM bone index to read pivot position from for each R6 bone
const R6_PIVOT_SOURCE = [0, 2, 3, 4, 7, 10, 13];

export const BONE_DEFS = R15_BONE_DEFS;

export const KIND_BODY = 0;
export const KIND_ACCESSORY = 1;
export const KIND_GENERIC = 2;

export function classifyGroupKind(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.startsWith('player') || /^(head|uppertorso|lowertorso|torso|left|right)/.test(lower)) {
    return KIND_BODY;
  }
  if (lower.startsWith('handle') || lower.includes('accessory') || lower.includes('hat')) {
    return KIND_ACCESSORY;
  }
  return KIND_GENERIC;
}

export class WasmRigger {
  constructor(wasmUrl = './wasm/rblx_rigger.wasm') {
    this.wasmUrl = wasmUrl;
    this.instance = null;
    this.exports = null;
    this.wasmByteLength = 0;
  }

  async init() {
    if (this.exports) return this.exports;

    const imports = {
      env: {
        abort: (_msg, _file, line, col) => {
          console.warn(`WASM abort at ${line}:${col}`);
        },
      },
    };

    const response = await fetch(this.wasmUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch WebAssembly module (${response.status})`);
    }
    const buffer = await response.arrayBuffer();
    this.wasmByteLength = buffer.byteLength;
    const result = await WebAssembly.instantiate(buffer, imports);

    this.instance = result.instance;
    this.exports = result.instance.exports;
    return this.exports;
  }

  /**
   * Normalizes geometry, classifies R15/R6 body groups + accessories,
   * computes anatomical bone pivots, and solves per-vertex skin weights in WebAssembly.
   */
  async rigObjectGroups(groupEntries, options = {}) {
    const w = await this.init();
    const targetHeight = Number(options.targetHeight) > 0 ? Number(options.targetHeight) : 2.2;
    const rotateY180 = options.rotateY180 === false ? 0 : 1;
    const smoothBlend = Number.isFinite(options.smoothBlend) ? Number(options.smoothBlend) : 0.25;

    const groupCount = groupEntries.length;
    let totalVerts = 0;
    for (const entry of groupEntries) {
      totalVerts += entry.geometry.getAttribute('position').count;
    }

    if (groupCount === 0 || totalVerts === 0) {
      throw new Error('Mesh contains no vertices to rig.');
    }

    const ptrs = [];
    const alloc = (bytes) => {
      const p = w.allocBytes(bytes);
      if (p) ptrs.push(p);
      return p;
    };

    try {
      const posPtr = alloc(totalVerts * 12);
      const normPtr = alloc(totalVerts * 12);
      const gsPtr = alloc(groupCount * 4);
      const gcPtr = alloc(groupCount * 4);
      const gkPtr = alloc(groupCount);
      const gBonesPtr = alloc(groupCount * 4);
      const bonePosPtr = alloc(16 * 12);
      const boneParentPtr = alloc(16 * 4);
      const skinIdxPtr = alloc(totalVerts * 8);
      const skinWtPtr = alloc(totalVerts * 16);

      const posView = new Float32Array(w.memory.buffer, posPtr, totalVerts * 3);
      const normView = new Float32Array(w.memory.buffer, normPtr, totalVerts * 3);
      const gsView = new Int32Array(w.memory.buffer, gsPtr, groupCount);
      const gcView = new Int32Array(w.memory.buffer, gcPtr, groupCount);
      const gkView = new Uint8Array(w.memory.buffer, gkPtr, groupCount);

      let offset = 0;
      let allHaveNormals = true;

      for (let g = 0; g < groupCount; g++) {
        const entry = groupEntries[g];
        const posAttr = entry.geometry.getAttribute('position');
        const normAttr = entry.geometry.getAttribute('normal');
        const count = posAttr.count;

        gsView[g] = offset;
        gcView[g] = count;
        gkView[g] = entry.groupKind != null ? entry.groupKind : classifyGroupKind(entry.name);

        posView.set(posAttr.array.subarray(0, count * 3), offset * 3);
        if (normAttr && normAttr.count === count) {
          normView.set(normAttr.array.subarray(0, count * 3), offset * 3);
        } else {
          allHaveNormals = false;
        }
        offset += count;
      }

      const t0 = performance.now();
      const rigMode = w.rigRobloxAvatar(
        posPtr,
        normPtr,
        allHaveNormals ? 1 : 0,
        totalVerts,
        gsPtr,
        gcPtr,
        gkPtr,
        groupCount,
        targetHeight,
        rotateY180,
        smoothBlend,
        gBonesPtr,
        bonePosPtr,
        boneParentPtr,
        skinIdxPtr,
        skinWtPtr
      );
      const elapsedMs = performance.now() - t0;

      const outPos = new Float32Array(w.memory.buffer, posPtr, totalVerts * 3);
      const outNorm = new Float32Array(w.memory.buffer, normPtr, totalVerts * 3);
      const outGroupBones = new Int32Array(w.memory.buffer, gBonesPtr, groupCount);
      const outBonePos = new Float32Array(w.memory.buffer, bonePosPtr, 48);
      const outSkinIdx = new Uint16Array(w.memory.buffer, skinIdxPtr, totalVerts * 4);
      const outSkinWt = new Float32Array(w.memory.buffer, skinWtPtr, totalVerts * 4);

      const forceR6 = options.rigType === 'R6';
      const isR6 = (rigMode === 6 || forceR6) && rigMode !== 1;
      const effectiveRigMode = isR6 ? 6 : rigMode;
      const boneDefs = isR6 ? R6_BONE_DEFS : R15_BONE_DEFS;

      const boneWorldPositions = [];
      if (isR6) {
        for (let i = 0; i < R6_PIVOT_SOURCE.length; i++) {
          const srcB = R6_PIVOT_SOURCE[i];
          boneWorldPositions.push(
            new THREE.Vector3(outBonePos[srcB * 3], outBonePos[srcB * 3 + 1], outBonePos[srcB * 3 + 2])
          );
        }
      } else {
        for (let b = 0; b < 16; b++) {
          boneWorldPositions.push(
            new THREE.Vector3(outBonePos[b * 3], outBonePos[b * 3 + 1], outBonePos[b * 3 + 2])
          );
        }
      }

      const groupResults = [];
      for (let g = 0; g < groupCount; g++) {
        const start = gsView[g];
        const count = groupEntries[g].geometry.getAttribute('position').count;
        const posSlice = new Float32Array(outPos.subarray(start * 3, (start + count) * 3));
        const normSlice = allHaveNormals
          ? new Float32Array(outNorm.subarray(start * 3, (start + count) * 3))
          : null;
        const skinIdxSlice = new Uint16Array(outSkinIdx.subarray(start * 4, (start + count) * 4));
        const skinWtSlice = new Float32Array(outSkinWt.subarray(start * 4, (start + count) * 4));

        let boneIndex = outGroupBones[g];
        if (isR6) {
          boneIndex = R15_TO_R6_MAP[boneIndex] ?? 0;
          for (let k = 0; k < skinIdxSlice.length; k++) {
            skinIdxSlice[k] = R15_TO_R6_MAP[skinIdxSlice[k]] ?? 0;
          }
        }

        groupResults.push({
          name: groupEntries[g].name,
          kind: groupEntries[g].groupKind,
          boneIndex,
          boneName: boneDefs[boneIndex]?.name || 'Root',
          positions: posSlice,
          normals: normSlice,
          skinIndices: skinIdxSlice,
          skinWeights: skinWtSlice,
        });
      }

      return {
        rigMode: effectiveRigMode,
        boneDefs,
        totalVerts,
        elapsedMs,
        groupResults,
        boneWorldPositions,
      };
    } finally {
      for (const p of ptrs) {
        w.freeBytes(p);
      }
    }
  }

  /**
   * Packs multiple material diffuse maps / solid color swatches into a single power-of-2
   * texture atlas using WebAssembly RGBA resampling + edge gutter bleeding.
   * Uses glTF 2.0 UV orientation (flipY = false) so exported GLB matches live preview identically.
   */
  async composeTextureAtlasInWasm(materialSlots, options = {}) {
    const w = await this.init();
    const count = Math.max(1, materialSlots.length);
    const atlasSize = Number(options.atlasSize) || (count > 4 ? 2048 : 1024);
    const gutterPx = Number(options.gutterPx) >= 0 ? Number(options.gutterPx) : 4;
    const forceOpaque = options.forceOpaque === false ? 0 : 1;

    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const cellW = Math.floor(atlasSize / cols);
    const cellH = Math.floor(atlasSize / rows);
    const tileW = Math.max(8, cellW - gutterPx * 2);
    const tileH = Math.max(8, cellH - gutterPx * 2);

    const atlasBytes = atlasSize * atlasSize * 4;
    const atlasPtr = w.allocBytes(atlasBytes);
    const uvTransforms = new Map();

    try {
      const t0 = performance.now();
      w.clearAtlasRGBA(atlasPtr, atlasSize, atlasSize, 220, 220, 225, 255);

      const scratchCanvas = document.createElement('canvas');
      const scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });

      for (let i = 0; i < materialSlots.length; i++) {
        const slot = materialSlots[i];
        const col = i % cols;
        const row = Math.floor(i / cols);
        const dstX = col * cellW + gutterPx;
        const dstY = row * cellH + gutterPx;

        let srcW = 16;
        let srcH = 16;
        let rgbaData;

        if (slot.image && slot.image.width > 0 && slot.image.height > 0) {
          srcW = Math.min(slot.image.width, 1024);
          srcH = Math.min(slot.image.height, 1024);
          scratchCanvas.width = srcW;
          scratchCanvas.height = srcH;
          scratchCtx.globalCompositeOperation = 'source-over';
          scratchCtx.fillStyle = '#ffffff';
          scratchCtx.fillRect(0, 0, srcW, srcH);
          scratchCtx.drawImage(slot.image, 0, 0, srcW, srcH);
          if (slot.kd && (slot.kd[0] < 0.999 || slot.kd[1] < 0.999 || slot.kd[2] < 0.999)) {
            const r = Math.round(Math.max(0, Math.min(1, slot.kd[0])) * 255);
            const g = Math.round(Math.max(0, Math.min(1, slot.kd[1])) * 255);
            const b = Math.round(Math.max(0, Math.min(1, slot.kd[2])) * 255);
            scratchCtx.globalCompositeOperation = 'multiply';
            scratchCtx.fillStyle = `rgb(${r},${g},${b})`;
            scratchCtx.fillRect(0, 0, srcW, srcH);
            scratchCtx.globalCompositeOperation = 'source-over';
          }
          rgbaData = scratchCtx.getImageData(0, 0, srcW, srcH).data;
        } else {
          scratchCanvas.width = srcW;
          scratchCanvas.height = srcH;
          scratchCtx.fillStyle = slot.cssColor || '#d4d8e0';
          scratchCtx.fillRect(0, 0, srcW, srcH);
          rgbaData = scratchCtx.getImageData(0, 0, srcW, srcH).data;
        }

        const srcPtr = w.allocBytes(srcW * srcH * 4);
        try {
          new Uint8Array(w.memory.buffer, srcPtr, srcW * srcH * 4).set(rgbaData);
          w.blitAtlasTileRGBA(
            srcPtr,
            srcW,
            srcH,
            atlasPtr,
            atlasSize,
            atlasSize,
            dstX,
            dstY,
            tileW,
            tileH,
            gutterPx,
            forceOpaque
          );
        } finally {
          w.freeBytes(srcPtr);
        }

        uvTransforms.set(slot.key, {
          uOffset: dstX / atlasSize,
          vOffset: dstY / atlasSize,
          uScale: tileW / atlasSize,
          vScale: tileH / atlasSize,
          dstX,
          dstY,
          tileW,
          tileH,
        });
      }

      const atlasCanvas = document.createElement('canvas');
      atlasCanvas.width = atlasSize;
      atlasCanvas.height = atlasSize;
      const atlasCtx = atlasCanvas.getContext('2d');
      const outPixels = new Uint8ClampedArray(w.memory.buffer, atlasPtr, atlasBytes);
      const imageData = new ImageData(new Uint8ClampedArray(outPixels), atlasSize, atlasSize);
      atlasCtx.putImageData(imageData, 0, 0);

      const atlasTexture = new THREE.CanvasTexture(atlasCanvas);
      atlasTexture.flipY = false;
      atlasTexture.colorSpace = THREE.SRGBColorSpace;
      atlasTexture.wrapS = THREE.ClampToEdgeWrapping;
      atlasTexture.wrapT = THREE.ClampToEdgeWrapping;
      atlasTexture.minFilter = THREE.LinearMipmapLinearFilter;
      atlasTexture.magFilter = THREE.LinearFilter;
      atlasTexture.needsUpdate = true;

      return {
        atlasCanvas,
        atlasTexture,
        atlasSize,
        uvTransforms,
        elapsedMs: performance.now() - t0,
      };
    } finally {
      w.freeBytes(atlasPtr);
    }
  }
}

export function createHierarchicalSkeleton(boneWorldPositions, rigMode = 15, boneDefsOverride = null) {
  const boneDefs = boneDefsOverride || (rigMode === 6 ? R6_BONE_DEFS : R15_BONE_DEFS);
  const bones = boneDefs.map((def) => {
    const bone = new THREE.Bone();
    bone.name = def.name;
    return bone;
  });

  for (let i = 0; i < boneDefs.length; i++) {
    const def = boneDefs[i];
    const worldPos = boneWorldPositions[i] || new THREE.Vector3();
    if (def.parent >= 0) {
      const parentWorld = boneWorldPositions[def.parent] || new THREE.Vector3();
      bones[def.parent].add(bones[i]);
      bones[i].position.copy(worldPos).sub(parentWorld);
    } else {
      bones[i].position.copy(worldPos);
    }
  }

  bones[0].updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  return { bones, skeleton, rigMode, boneDefs };
}

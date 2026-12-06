// WebAssembly Roblox R15/R6 Auto-Rigger, Skinning Solver, and Texture Atlas Compositor
// Compiled via AssemblyScript to wasm/rblx_rigger.wasm for 100% client-side execution.

export const BONE_ROOT: i32 = 0;
export const BONE_LOWER_TORSO: i32 = 1;
export const BONE_UPPER_TORSO: i32 = 2;
export const BONE_HEAD: i32 = 3;
export const BONE_LEFT_UPPER_ARM: i32 = 4;
export const BONE_LEFT_LOWER_ARM: i32 = 5;
export const BONE_LEFT_HAND: i32 = 6;
export const BONE_RIGHT_UPPER_ARM: i32 = 7;
export const BONE_RIGHT_LOWER_ARM: i32 = 8;
export const BONE_RIGHT_HAND: i32 = 9;
export const BONE_LEFT_UPPER_LEG: i32 = 10;
export const BONE_LEFT_LOWER_LEG: i32 = 11;
export const BONE_LEFT_FOOT: i32 = 12;
export const BONE_RIGHT_UPPER_LEG: i32 = 13;
export const BONE_RIGHT_LOWER_LEG: i32 = 14;
export const BONE_RIGHT_FOOT: i32 = 15;
export const BONE_COUNT: i32 = 16;

export const KIND_BODY: u8 = 0;
export const KIND_ACCESSORY: u8 = 1;
export const KIND_GENERIC: u8 = 2;

// Memory allocation helpers exposed to JS host
export function allocBytes(size: i32): usize {
  if (size <= 0) return 0;
  return heap.alloc(size as usize);
}

export function freeBytes(ptr: usize): void {
  if (ptr != 0) {
    heap.free(ptr);
  }
}

// Per-group bounding box scratch layout (9 f32s per group):
// [0]=minX, [1]=maxX, [2]=minY, [3]=maxY, [4]=minZ, [5]=maxZ, [6]=cx, [7]=cy, [8]=cz
const GROUP_STRIDE_F32: i32 = 9;

@inline
function getParentBone(bone: i32): i32 {
  switch (bone) {
    case BONE_ROOT: return -1;
    case BONE_LOWER_TORSO: return BONE_ROOT;
    case BONE_UPPER_TORSO: return BONE_LOWER_TORSO;
    case BONE_HEAD: return BONE_UPPER_TORSO;
    case BONE_LEFT_UPPER_ARM: return BONE_UPPER_TORSO;
    case BONE_LEFT_LOWER_ARM: return BONE_LEFT_UPPER_ARM;
    case BONE_LEFT_HAND: return BONE_LEFT_LOWER_ARM;
    case BONE_RIGHT_UPPER_ARM: return BONE_UPPER_TORSO;
    case BONE_RIGHT_LOWER_ARM: return BONE_RIGHT_UPPER_ARM;
    case BONE_RIGHT_HAND: return BONE_RIGHT_LOWER_ARM;
    case BONE_LEFT_UPPER_LEG: return BONE_LOWER_TORSO;
    case BONE_LEFT_LOWER_LEG: return BONE_LEFT_UPPER_LEG;
    case BONE_LEFT_FOOT: return BONE_LEFT_LOWER_LEG;
    case BONE_RIGHT_UPPER_LEG: return BONE_LOWER_TORSO;
    case BONE_RIGHT_LOWER_LEG: return BONE_RIGHT_UPPER_LEG;
    case BONE_RIGHT_FOOT: return BONE_RIGHT_LOWER_LEG;
    default: return BONE_ROOT;
  }
}

@inline
function readF32(ptr: usize, index: i32): f32 {
  return load<f32>(ptr + ((index as usize) << 2));
}

@inline
function writeF32(ptr: usize, index: i32, val: f32): void {
  store<f32>(ptr + ((index as usize) << 2), val);
}

@inline
function readI32(ptr: usize, index: i32): i32 {
  return load<i32>(ptr + ((index as usize) << 2));
}

@inline
function writeI32(ptr: usize, index: i32, val: i32): void {
  store<i32>(ptr + ((index as usize) << 2), val);
}

@inline
function writeU16(ptr: usize, index: i32, val: u16): void {
  store<u16>(ptr + ((index as usize) << 1), val);
}

@inline
function readU8(ptr: usize, index: i32): u8 {
  return load<u8>(ptr + (index as usize));
}

function computeGroupAABBs(
  positionsPtr: usize,
  groupStartsPtr: usize,
  groupCountsPtr: usize,
  groupCount: i32,
  aabbPtr: usize
): void {
  for (let g = 0; g < groupCount; g++) {
    const start = readI32(groupStartsPtr, g);
    const count = readI32(groupCountsPtr, g);
    const base = g * GROUP_STRIDE_F32;

    if (count <= 0) {
      for (let k = 0; k < GROUP_STRIDE_F32; k++) {
        writeF32(aabbPtr, base + k, 0.0);
      }
      continue;
    }

    let minX: f32 = 1e9;
    let maxX: f32 = -1e9;
    let minY: f32 = 1e9;
    let maxY: f32 = -1e9;
    let minZ: f32 = 1e9;
    let maxZ: f32 = -1e9;
    let sumX: f64 = 0.0;
    let sumY: f64 = 0.0;
    let sumZ: f64 = 0.0;

    for (let i = 0; i < count; i++) {
      const vi = (start + i) * 3;
      const x = readF32(positionsPtr, vi);
      const y = readF32(positionsPtr, vi + 1);
      const z = readF32(positionsPtr, vi + 2);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      sumX += x as f64;
      sumY += y as f64;
      sumZ += z as f64;
    }

    const invN = 1.0 / (count as f64);
    writeF32(aabbPtr, base + 0, minX);
    writeF32(aabbPtr, base + 1, maxX);
    writeF32(aabbPtr, base + 2, minY);
    writeF32(aabbPtr, base + 3, maxY);
    writeF32(aabbPtr, base + 4, minZ);
    writeF32(aabbPtr, base + 5, maxZ);
    writeF32(aabbPtr, base + 6, (sumX * invN) as f32);
    writeF32(aabbPtr, base + 7, (sumY * invN) as f32);
    writeF32(aabbPtr, base + 8, (sumZ * invN) as f32);
  }
}

function pointToAABBDistSq(
  px: f32,
  py: f32,
  pz: f32,
  aabbPtr: usize,
  groupIndex: i32
): f32 {
  const base = groupIndex * GROUP_STRIDE_F32;
  const minX = readF32(aabbPtr, base + 0);
  const maxX = readF32(aabbPtr, base + 1);
  const minY = readF32(aabbPtr, base + 2);
  const maxY = readF32(aabbPtr, base + 3);
  const minZ = readF32(aabbPtr, base + 4);
  const maxZ = readF32(aabbPtr, base + 5);

  let dx: f32 = 0.0;
  if (px < minX) dx = minX - px;
  else if (px > maxX) dx = px - maxX;

  let dy: f32 = 0.0;
  if (py < minY) dy = minY - py;
  else if (py > maxY) dy = py - maxY;

  let dz: f32 = 0.0;
  if (pz < minZ) dz = minZ - pz;
  else if (pz > maxZ) dz = pz - maxZ;

  return dx * dx + dy * dy + dz * dz;
}

function sortGroupsByYDesc(indicesPtr: usize, aabbPtr: usize, count: i32): void {
  for (let i = 1; i < count; i++) {
    const key = readI32(indicesPtr, i);
    const keyY = readF32(aabbPtr, key * GROUP_STRIDE_F32 + 7);
    let j = i - 1;
    while (j >= 0) {
      const cur = readI32(indicesPtr, j);
      const curY = readF32(aabbPtr, cur * GROUP_STRIDE_F32 + 7);
      if (curY < keyY) {
        writeI32(indicesPtr, j + 1, cur);
        j--;
      } else {
        break;
      }
    }
    writeI32(indicesPtr, j + 1, key);
  }
}

function sortLimbsByArmScoreDesc(
  indicesPtr: usize,
  aabbPtr: usize,
  count: i32,
  bodyH: f32
): void {
  const invH: f32 = bodyH > 0.001 ? (1.0 / bodyH) : 1.0;
  for (let i = 1; i < count; i++) {
    const key = readI32(indicesPtr, i);
    const kBase = key * GROUP_STRIDE_F32;
    const kScore =
      readF32(aabbPtr, kBase + 7) * invH * 2.0 +
      Mathf.abs(readF32(aabbPtr, kBase + 6)) * invH * 2.4;
    let j = i - 1;
    while (j >= 0) {
      const cur = readI32(indicesPtr, j);
      const cBase = cur * GROUP_STRIDE_F32;
      const cScore =
        readF32(aabbPtr, cBase + 7) * invH * 2.0 +
        Mathf.abs(readF32(aabbPtr, cBase + 6)) * invH * 2.4;
      if (cScore < kScore) {
        writeI32(indicesPtr, j + 1, cur);
        j--;
      } else {
        break;
      }
    }
    writeI32(indicesPtr, j + 1, key);
  }
}

/**
 * Full WebAssembly pipeline:
 * 1. Computes group bounding boxes
 * 2. Normalizes character so feet rest at Y=0, X/Z centered, scaled to targetHeight, facing +Z
 * 3. Classifies Roblox R15 / R6 body parts & attaches accessories to nearest anatomical bone
 * 4. Places 16 anatomical bone pivots (world positions)
 * 5. Computes per-vertex skinIndex (u16x4) & skinWeight (f32x4)
 *
 * Output buffers (caller-allocated):
 * - groupBonesOutPtr: i32[groupCount] -> assigned bone index (0..15) per group
 * - bonePosOutPtr: f32[16 * 3] -> world rest-pose joint position (x, y, z) per bone
 * - boneParentOutPtr: i32[16] -> parent bone index (-1 for root)
 * - skinIndicesOutPtr: u16[totalVerts * 4]
 * - skinWeightsOutPtr: f32[totalVerts * 4]
 *
 * Returns detected rig mode: 15 (R15), 6 (R6), or 1 (Static/Item).
 */
export function rigRobloxAvatar(
  positionsPtr: usize,
  normalsPtr: usize,
  hasNormals: i32,
  totalVerts: i32,
  groupStartsPtr: usize,
  groupCountsPtr: usize,
  groupKindsPtr: usize,
  groupCount: i32,
  targetHeight: f32,
  rotateY180: i32,
  smoothBlend: f32,
  groupBonesOutPtr: usize,
  bonePosOutPtr: usize,
  boneParentOutPtr: usize,
  skinIndicesOutPtr: usize,
  skinWeightsOutPtr: usize
): i32 {
  if (groupCount <= 0 || totalVerts <= 0) {
    return 0;
  }

  const aabbPtr = allocBytes(groupCount * GROUP_STRIDE_F32 * 4);
  computeGroupAABBs(positionsPtr, groupStartsPtr, groupCountsPtr, groupCount, aabbPtr);

  // Measure body bounds from KIND_BODY groups (fallback to all groups if none)
  let bodyMinX: f32 = 1e9;
  let bodyMaxX: f32 = -1e9;
  let bodyMinY: f32 = 1e9;
  let bodyMaxY: f32 = -1e9;
  let bodyMinZ: f32 = 1e9;
  let bodyMaxZ: f32 = -1e9;
  let bodyGroupCount: i32 = 0;

  for (let g = 0; g < groupCount; g++) {
    if (readI32(groupCountsPtr, g) <= 0) continue;
    if (readU8(groupKindsPtr, g) == KIND_BODY) {
      bodyGroupCount++;
      const base = g * GROUP_STRIDE_F32;
      const mnX = readF32(aabbPtr, base + 0);
      const mxX = readF32(aabbPtr, base + 1);
      const mnY = readF32(aabbPtr, base + 2);
      const mxY = readF32(aabbPtr, base + 3);
      const mnZ = readF32(aabbPtr, base + 4);
      const mxZ = readF32(aabbPtr, base + 5);
      if (mnX < bodyMinX) bodyMinX = mnX;
      if (mxX > bodyMaxX) bodyMaxX = mxX;
      if (mnY < bodyMinY) bodyMinY = mnY;
      if (mxY > bodyMaxY) bodyMaxY = mxY;
      if (mnZ < bodyMinZ) bodyMinZ = mnZ;
      if (mxZ > bodyMaxZ) bodyMaxZ = mxZ;
    }
  }

  if (bodyGroupCount == 0) {
    for (let g = 0; g < groupCount; g++) {
      if (readI32(groupCountsPtr, g) <= 0) continue;
      const base = g * GROUP_STRIDE_F32;
      const mnX = readF32(aabbPtr, base + 0);
      const mxX = readF32(aabbPtr, base + 1);
      const mnY = readF32(aabbPtr, base + 2);
      const mxY = readF32(aabbPtr, base + 3);
      const mnZ = readF32(aabbPtr, base + 4);
      const mxZ = readF32(aabbPtr, base + 5);
      if (mnX < bodyMinX) bodyMinX = mnX;
      if (mxX > bodyMaxX) bodyMaxX = mxX;
      if (mnY < bodyMinY) bodyMinY = mnY;
      if (mxY > bodyMaxY) bodyMaxY = mxY;
      if (mnZ < bodyMinZ) bodyMinZ = mnZ;
      if (mxZ > bodyMaxZ) bodyMaxZ = mxZ;
    }
  }

  const rawHeight = bodyMaxY - bodyMinY;
  const safeH: f32 = rawHeight > 0.0001 ? rawHeight : 1.0;
  const desiredH: f32 = targetHeight > 0.01 ? targetHeight : 2.2;
  const scale: f32 = desiredH / safeH;
  const centerX: f32 = (bodyMinX + bodyMaxX) * 0.5;
  const centerZ: f32 = (bodyMinZ + bodyMaxZ) * 0.5;
  const groundY: f32 = bodyMinY;

  // Normalize all vertices in-place (ground feet at Y=0, center X/Z, optionally rotate 180Y to face +Z)
  for (let i = 0; i < totalVerts; i++) {
    const vi = i * 3;
    let x = (readF32(positionsPtr, vi) - centerX) * scale;
    const y = (readF32(positionsPtr, vi + 1) - groundY) * scale;
    let z = (readF32(positionsPtr, vi + 2) - centerZ) * scale;
    if (rotateY180 != 0) {
      x = -x;
      z = -z;
    }
    writeF32(positionsPtr, vi, x);
    writeF32(positionsPtr, vi + 1, y);
    writeF32(positionsPtr, vi + 2, z);

    if (hasNormals != 0 && rotateY180 != 0) {
      const nx = readF32(normalsPtr, vi);
      const nz = readF32(normalsPtr, vi + 2);
      writeF32(normalsPtr, vi, -nx);
      writeF32(normalsPtr, vi + 2, -nz);
    }
  }

  // Recompute AABBs in normalized coordinates
  computeGroupAABBs(positionsPtr, groupStartsPtr, groupCountsPtr, groupCount, aabbPtr);

  // Initialize outputs
  for (let g = 0; g < groupCount; g++) {
    writeI32(groupBonesOutPtr, g, BONE_ROOT);
  }
  for (let b = 0; b < BONE_COUNT; b++) {
    writeI32(boneParentOutPtr, b, getParentBone(b));
    writeF32(bonePosOutPtr, b * 3 + 0, 0.0);
    writeF32(bonePosOutPtr, b * 3 + 1, 0.0);
    writeF32(bonePosOutPtr, b * 3 + 2, 0.0);
  }

  // Classify body groups
  const centerIndices = allocBytes(groupCount * 4);
  const leftIndices = allocBytes(groupCount * 4);
  const rightIndices = allocBytes(groupCount * 4);
  let centerCount: i32 = 0;
  let leftCount: i32 = 0;
  let rightCount: i32 = 0;

  let rigMode: i32 = 1;

  if (bodyGroupCount >= 4) {
    const centerXThresh: f32 = desiredH * 0.055;
    const straddleMin: f32 = desiredH * 0.08;
    for (let g = 0; g < groupCount; g++) {
      if (readI32(groupCountsPtr, g) <= 0) continue;
      if (readU8(groupKindsPtr, g) != KIND_BODY) continue;
      const base = g * GROUP_STRIDE_F32;
      const mnX = readF32(aabbPtr, base + 0);
      const mxX = readF32(aabbPtr, base + 1);
      const cx = readF32(aabbPtr, base + 6);
      const cy = readF32(aabbPtr, base + 7);
      const sx = mxX - mnX;

      // Centerline body parts (Head, UpperTorso, LowerTorso) straddle X=0 on both sides
      const straddlesMidline = mnX < -straddleMin && mxX > straddleMin;
      if (straddlesMidline && Mathf.abs(cx) <= centerXThresh && (sx > desiredH * 0.18 || cy > desiredH * 0.68)) {
        writeI32(centerIndices, centerCount++, g);
      } else if (cx >= 0.0) {
        writeI32(leftIndices, leftCount++, g);
      } else {
        writeI32(rightIndices, rightCount++, g);
      }
    }

    sortGroupsByYDesc(centerIndices, aabbPtr, centerCount);

    if (bodyGroupCount <= 7) {
      // R6 mode
      rigMode = 6;
      if (centerCount >= 1) writeI32(groupBonesOutPtr, readI32(centerIndices, 0), BONE_HEAD);
      if (centerCount >= 2) writeI32(groupBonesOutPtr, readI32(centerIndices, 1), BONE_UPPER_TORSO);
      for (let i = 2; i < centerCount; i++) {
        writeI32(groupBonesOutPtr, readI32(centerIndices, i), BONE_LOWER_TORSO);
      }

      sortGroupsByYDesc(leftIndices, aabbPtr, leftCount);
      if (leftCount >= 1) writeI32(groupBonesOutPtr, readI32(leftIndices, 0), BONE_LEFT_UPPER_ARM);
      if (leftCount >= 2) writeI32(groupBonesOutPtr, readI32(leftIndices, 1), BONE_LEFT_UPPER_LEG);

      sortGroupsByYDesc(rightIndices, aabbPtr, rightCount);
      if (rightCount >= 1) writeI32(groupBonesOutPtr, readI32(rightIndices, 0), BONE_RIGHT_UPPER_ARM);
      if (rightCount >= 2) writeI32(groupBonesOutPtr, readI32(rightIndices, 1), BONE_RIGHT_UPPER_LEG);
    } else {
      // R15 mode
      rigMode = 15;
      if (centerCount >= 1) writeI32(groupBonesOutPtr, readI32(centerIndices, 0), BONE_HEAD);
      if (centerCount >= 2) writeI32(groupBonesOutPtr, readI32(centerIndices, 1), BONE_UPPER_TORSO);
      for (let i = 2; i < centerCount; i++) {
        writeI32(groupBonesOutPtr, readI32(centerIndices, i), BONE_LOWER_TORSO);
      }

      // Split Left side (+X) into Arms (top 3 by armScore) & Legs (remaining)
      sortLimbsByArmScoreDesc(leftIndices, aabbPtr, leftCount, desiredH);
      const leftArmSplit: i32 = leftCount >= 6 ? 3 : (leftCount / 2);
      sortGroupsByYDesc(leftIndices, aabbPtr, leftArmSplit);
      if (leftArmSplit >= 1) writeI32(groupBonesOutPtr, readI32(leftIndices, 0), BONE_LEFT_UPPER_ARM);
      if (leftArmSplit >= 2) writeI32(groupBonesOutPtr, readI32(leftIndices, 1), BONE_LEFT_LOWER_ARM);
      for (let i = 2; i < leftArmSplit; i++) {
        writeI32(groupBonesOutPtr, readI32(leftIndices, i), BONE_LEFT_HAND);
      }

      const leftLegCount = leftCount - leftArmSplit;
      if (leftLegCount > 0) {
        const leftLegPtr = leftIndices + ((leftArmSplit as usize) << 2);
        sortGroupsByYDesc(leftLegPtr, aabbPtr, leftLegCount);
        if (leftLegCount >= 1) writeI32(groupBonesOutPtr, readI32(leftLegPtr, 0), BONE_LEFT_UPPER_LEG);
        if (leftLegCount >= 2) writeI32(groupBonesOutPtr, readI32(leftLegPtr, 1), BONE_LEFT_LOWER_LEG);
        for (let i = 2; i < leftLegCount; i++) {
          writeI32(groupBonesOutPtr, readI32(leftLegPtr, i), BONE_LEFT_FOOT);
        }
      }

      // Split Right side (-X) into Arms & Legs
      sortLimbsByArmScoreDesc(rightIndices, aabbPtr, rightCount, desiredH);
      const rightArmSplit: i32 = rightCount >= 6 ? 3 : (rightCount / 2);
      sortGroupsByYDesc(rightIndices, aabbPtr, rightArmSplit);
      if (rightArmSplit >= 1) writeI32(groupBonesOutPtr, readI32(rightIndices, 0), BONE_RIGHT_UPPER_ARM);
      if (rightArmSplit >= 2) writeI32(groupBonesOutPtr, readI32(rightIndices, 1), BONE_RIGHT_LOWER_ARM);
      for (let i = 2; i < rightArmSplit; i++) {
        writeI32(groupBonesOutPtr, readI32(rightIndices, i), BONE_RIGHT_HAND);
      }

      const rightLegCount = rightCount - rightArmSplit;
      if (rightLegCount > 0) {
        const rightLegPtr = rightIndices + ((rightArmSplit as usize) << 2);
        sortGroupsByYDesc(rightLegPtr, aabbPtr, rightLegCount);
        if (rightLegCount >= 1) writeI32(groupBonesOutPtr, readI32(rightLegPtr, 0), BONE_RIGHT_UPPER_LEG);
        if (rightLegCount >= 2) writeI32(groupBonesOutPtr, readI32(rightLegPtr, 1), BONE_RIGHT_LOWER_LEG);
        for (let i = 2; i < rightLegCount; i++) {
          writeI32(groupBonesOutPtr, readI32(rightLegPtr, i), BONE_RIGHT_FOOT);
        }
      }
    }

    // Attach accessories (KIND_ACCESSORY or unmapped KIND_GENERIC) to nearest classified body part AABB
    for (let g = 0; g < groupCount; g++) {
      if (readI32(groupCountsPtr, g) <= 0) continue;
      if (readU8(groupKindsPtr, g) == KIND_BODY) continue;
      const gBase = g * GROUP_STRIDE_F32;
      const gx = readF32(aabbPtr, gBase + 6);
      const gy = readF32(aabbPtr, gBase + 7);
      const gz = readF32(aabbPtr, gBase + 8);

      let bestDist: f32 = 1e12;
      let bestBone: i32 = BONE_HEAD;
      for (let bg = 0; bg < groupCount; bg++) {
        if (readI32(groupCountsPtr, bg) <= 0) continue;
        if (readU8(groupKindsPtr, bg) != KIND_BODY) continue;
        const distSq = pointToAABBDistSq(gx, gy, gz, aabbPtr, bg);
        if (distSq < bestDist) {
          bestDist = distSq;
          bestBone = readI32(groupBonesOutPtr, bg);
        }
      }
      writeI32(groupBonesOutPtr, g, bestBone);
    }
  } else {
    // Non-humanoid / single item mode: Root at base center, Head/Upper at top
    rigMode = 1;
    writeF32(bonePosOutPtr, BONE_ROOT * 3 + 0, 0.0);
    writeF32(bonePosOutPtr, BONE_ROOT * 3 + 1, 0.0);
    writeF32(bonePosOutPtr, BONE_ROOT * 3 + 2, 0.0);
  }

  // Record primary body group per bone to compute exact anatomical joint pivots
  const boneGroup = allocBytes(BONE_COUNT * 4);
  for (let b = 0; b < BONE_COUNT; b++) {
    writeI32(boneGroup, b, -1);
  }
  for (let g = 0; g < groupCount; g++) {
    if (readU8(groupKindsPtr, g) == KIND_BODY) {
      const b = readI32(groupBonesOutPtr, g);
      if (b >= 0 && b < BONE_COUNT && readI32(boneGroup, b) == -1) {
        writeI32(boneGroup, b, g);
      }
    }
  }

  // Compute canonical fallback skeleton ratios (scaled to desiredH)
  writeF32(bonePosOutPtr, BONE_ROOT * 3 + 0, 0.0);
  writeF32(bonePosOutPtr, BONE_ROOT * 3 + 1, 0.0);
  writeF32(bonePosOutPtr, BONE_ROOT * 3 + 2, 0.0);

  writeF32(bonePosOutPtr, BONE_LOWER_TORSO * 3 + 0, 0.0);
  writeF32(bonePosOutPtr, BONE_LOWER_TORSO * 3 + 1, desiredH * 0.42);
  writeF32(bonePosOutPtr, BONE_LOWER_TORSO * 3 + 2, 0.0);

  writeF32(bonePosOutPtr, BONE_UPPER_TORSO * 3 + 0, 0.0);
  writeF32(bonePosOutPtr, BONE_UPPER_TORSO * 3 + 1, desiredH * 0.48);
  writeF32(bonePosOutPtr, BONE_UPPER_TORSO * 3 + 2, 0.0);

  writeF32(bonePosOutPtr, BONE_HEAD * 3 + 0, 0.0);
  writeF32(bonePosOutPtr, BONE_HEAD * 3 + 1, desiredH * 0.77);
  writeF32(bonePosOutPtr, BONE_HEAD * 3 + 2, 0.0);

  // Override each bone pivot with exact measured anatomical joint position
  const utG = readI32(boneGroup, BONE_UPPER_TORSO);
  const ltG = readI32(boneGroup, BONE_LOWER_TORSO);
  const hdG = readI32(boneGroup, BONE_HEAD);

  let ltPivotY: f32 = desiredH * 0.42;
  if (ltG >= 0) {
    const b = ltG * GROUP_STRIDE_F32;
    const mnY = readF32(aabbPtr, b + 2);
    const mxY = readF32(aabbPtr, b + 3);
    ltPivotY = mnY + (mxY - mnY) * (0.35 as f32);
    writeF32(bonePosOutPtr, BONE_LOWER_TORSO * 3 + 0, readF32(aabbPtr, b + 6));
    writeF32(bonePosOutPtr, BONE_LOWER_TORSO * 3 + 1, ltPivotY);
    writeF32(bonePosOutPtr, BONE_LOWER_TORSO * 3 + 2, readF32(aabbPtr, b + 8));
  }
  if (utG >= 0) {
    const b = utG * GROUP_STRIDE_F32;
    const mnY = readF32(aabbPtr, b + 2);
    const mxY = readF32(aabbPtr, b + 3);
    const utPivotY = Mathf.max(ltPivotY + desiredH * (0.03 as f32), mnY + (mxY - mnY) * (0.12 as f32));
    writeF32(bonePosOutPtr, BONE_UPPER_TORSO * 3 + 0, readF32(aabbPtr, b + 6));
    writeF32(bonePosOutPtr, BONE_UPPER_TORSO * 3 + 1, utPivotY);
    writeF32(bonePosOutPtr, BONE_UPPER_TORSO * 3 + 2, readF32(aabbPtr, b + 8));
  }
  if (hdG >= 0) {
    const b = hdG * GROUP_STRIDE_F32;
    writeF32(bonePosOutPtr, BONE_HEAD * 3 + 0, readF32(aabbPtr, b + 6));
    writeF32(bonePosOutPtr, BONE_HEAD * 3 + 1, readF32(aabbPtr, b + 2));
    writeF32(bonePosOutPtr, BONE_HEAD * 3 + 2, readF32(aabbPtr, b + 8));
  }

  // Shoulders / Arms / Legs hinge pivots at top of each limb segment
  for (let bone = BONE_LEFT_UPPER_ARM; bone <= BONE_RIGHT_FOOT; bone++) {
    const gIdx = readI32(boneGroup, bone);
    if (gIdx >= 0) {
      const base = gIdx * GROUP_STRIDE_F32;
      const mnX = readF32(aabbPtr, base + 0);
      const mxX = readF32(aabbPtr, base + 1);
      const mnY = readF32(aabbPtr, base + 2);
      const mxY = readF32(aabbPtr, base + 3);
      const cx = readF32(aabbPtr, base + 6);
      const cz = readF32(aabbPtr, base + 8);
      const sy = mxY - mnY;

      let px = cx;
      let py = mxY;
      if (bone == BONE_LEFT_UPPER_ARM) {
        px = mnX + (mxX - mnX) * 0.2;
        py = mxY - sy * 0.14;
      } else if (bone == BONE_RIGHT_UPPER_ARM) {
        px = mxX - (mxX - mnX) * 0.2;
        py = mxY - sy * 0.14;
      } else if (bone == BONE_LEFT_UPPER_LEG || bone == BONE_RIGHT_UPPER_LEG) {
        py = mxY - sy * 0.1;
      }

      writeF32(bonePosOutPtr, bone * 3 + 0, px);
      writeF32(bonePosOutPtr, bone * 3 + 1, py);
      writeF32(bonePosOutPtr, bone * 3 + 2, cz);
    } else {
      // Mirror/inherit reasonable fallback relative to parent bone
      const parent = getParentBone(bone);
      if (parent >= 0) {
        const px = readF32(bonePosOutPtr, parent * 3 + 0);
        const py = readF32(bonePosOutPtr, parent * 3 + 1);
        const pz = readF32(bonePosOutPtr, parent * 3 + 2);
        writeF32(bonePosOutPtr, bone * 3 + 0, px);
        writeF32(bonePosOutPtr, bone * 3 + 1, py - desiredH * 0.12);
        writeF32(bonePosOutPtr, bone * 3 + 2, pz);
      }
    }
  }

  // Compute per-vertex skinIndices & skinWeights
  const blend = Mathf.max(0.0, Mathf.min(1.0, smoothBlend));
  for (let g = 0; g < groupCount; g++) {
    const start = readI32(groupStartsPtr, g);
    const count = readI32(groupCountsPtr, g);
    if (count <= 0) continue;

    const primaryBone = readI32(groupBonesOutPtr, g);
    const parentBone = getParentBone(primaryBone);
    const kind = readU8(groupKindsPtr, g);
    const base = g * GROUP_STRIDE_F32;
    const gMinY = readF32(aabbPtr, base + 2);
    const gMaxY = readF32(aabbPtr, base + 3);
    const gHeight = Mathf.max(0.001, gMaxY - gMinY);
    const blendDist = blend * 0.28 * gHeight;
    const allowBlend =
      blend > 0.005 &&
      kind == KIND_BODY &&
      parentBone > BONE_ROOT &&
      rigMode > 1;

    // Joint boundary height: top of limbs/head, bottom of upper torso
    const seamY: f32 = primaryBone == BONE_UPPER_TORSO ? gMinY : gMaxY;

    for (let i = 0; i < count; i++) {
      const vGlobal = start + i;
      const outIdx4 = vGlobal * 4;

      if (!allowBlend) {
        writeU16(skinIndicesOutPtr, outIdx4 + 0, primaryBone as u16);
        writeU16(skinIndicesOutPtr, outIdx4 + 1, 0);
        writeU16(skinIndicesOutPtr, outIdx4 + 2, 0);
        writeU16(skinIndicesOutPtr, outIdx4 + 3, 0);

        writeF32(skinWeightsOutPtr, outIdx4 + 0, 1.0);
        writeF32(skinWeightsOutPtr, outIdx4 + 1, 0.0);
        writeF32(skinWeightsOutPtr, outIdx4 + 2, 0.0);
        writeF32(skinWeightsOutPtr, outIdx4 + 3, 0.0);
      } else {
        const vy = readF32(positionsPtr, vGlobal * 3 + 1);
        const dist = Mathf.abs(vy - seamY);
        let wParent: f32 = 0.0;
        if (dist < blendDist) {
          const t: f32 = (1.0 as f32) - dist / blendDist;
          // Smoothstep 0..0.48 parent weight at the exact joint seam
          wParent = t * t * ((3.0 as f32) - (2.0 as f32) * t) * (0.48 as f32);
        }
        const wPrimary: f32 = 1.0 - wParent;

        writeU16(skinIndicesOutPtr, outIdx4 + 0, primaryBone as u16);
        writeU16(skinIndicesOutPtr, outIdx4 + 1, (wParent > 0.0 ? parentBone : 0) as u16);
        writeU16(skinIndicesOutPtr, outIdx4 + 2, 0);
        writeU16(skinIndicesOutPtr, outIdx4 + 3, 0);

        writeF32(skinWeightsOutPtr, outIdx4 + 0, wPrimary);
        writeF32(skinWeightsOutPtr, outIdx4 + 1, wParent);
        writeF32(skinWeightsOutPtr, outIdx4 + 2, 0.0);
        writeF32(skinWeightsOutPtr, outIdx4 + 3, 0.0);
      }
    }
  }

  freeBytes(boneGroup);
  freeBytes(centerIndices);
  freeBytes(leftIndices);
  freeBytes(rightIndices);
  freeBytes(aabbPtr);

  return rigMode;
}

// Texture Atlas Compositor (RGBA8888 pixel buffer manipulation in WebAssembly)

export function clearAtlasRGBA(
  atlasPtr: usize,
  atlasW: i32,
  atlasH: i32,
  r: u8,
  g: u8,
  b: u8,
  a: u8
): void {
  const total = atlasW * atlasH;
  const packed: u32 =
    ((r as u32)) |
    ((g as u32) << 8) |
    ((b as u32) << 16) |
    ((a as u32) << 24);
  for (let i = 0; i < total; i++) {
    store<u32>(atlasPtr + ((i as usize) << 2), packed);
  }
}

@inline
function clampI32(v: i32, lo: i32, hi: i32): i32 {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

/**
 * Resamples srcPtr (srcW x srcH RGBA) into dst rect (dstX, dstY, tileW, tileH)
 * inside atlasPtr (atlasW x atlasH RGBA) with clamped gutterPx border bleeding
 * so mipmaps / bilinear filtering never bleed adjacent atlas tiles.
 * If forceOpaque != 0, sets output alpha to 255 (fixing Roblox map_d alpha issues).
 */
export function blitAtlasTileRGBA(
  srcPtr: usize,
  srcW: i32,
  srcH: i32,
  atlasPtr: usize,
  atlasW: i32,
  atlasH: i32,
  dstX: i32,
  dstY: i32,
  tileW: i32,
  tileH: i32,
  gutterPx: i32,
  forceOpaque: i32
): void {
  if (srcW <= 0 || srcH <= 0 || tileW <= 0 || tileH <= 0) return;

  const yStart = -gutterPx;
  const yEnd = tileH + gutterPx;
  const xStart = -gutterPx;
  const xEnd = tileW + gutterPx;

  for (let ty = yStart; ty < yEnd; ty++) {
    const ay = dstY + ty;
    if (ay < 0 || ay >= atlasH) continue;

    const clampedTy = clampI32(ty, 0, tileH - 1);
    const fy = (((clampedTy as f32) + 0.5) / (tileH as f32)) * (srcH as f32) - 0.5;
    const sy0 = clampI32(Mathf.floor(fy) as i32, 0, srcH - 1);
    const sy1 = clampI32(sy0 + 1, 0, srcH - 1);
    const wy = Mathf.max(0.0, Mathf.min(1.0, fy - (sy0 as f32)));

    for (let tx = xStart; tx < xEnd; tx++) {
      const ax = dstX + tx;
      if (ax < 0 || ax >= atlasW) continue;

      const clampedTx = clampI32(tx, 0, tileW - 1);
      const fx = (((clampedTx as f32) + 0.5) / (tileW as f32)) * (srcW as f32) - 0.5;
      const sx0 = clampI32(Mathf.floor(fx) as i32, 0, srcW - 1);
      const sx1 = clampI32(sx0 + 1, 0, srcW - 1);
      const wx = Mathf.max(0.0, Mathf.min(1.0, fx - (sx0 as f32)));

      const i00 = ((sy0 * srcW + sx0) as usize) << 2;
      const i10 = ((sy0 * srcW + sx1) as usize) << 2;
      const i01 = ((sy1 * srcW + sx0) as usize) << 2;
      const i11 = ((sy1 * srcW + sx1) as usize) << 2;

      const w00 = (1.0 - wx) * (1.0 - wy);
      const w10 = wx * (1.0 - wy);
      const w01 = (1.0 - wx) * wy;
      const w11 = wx * wy;

      const dstOff = ((ay * atlasW + ax) as usize) << 2;

      for (let c: usize = 0; c < 4; c++) {
        if (c == 3 && forceOpaque != 0) {
          store<u8>(atlasPtr + dstOff + 3, 255);
        } else {
          const v00 = load<u8>(srcPtr + i00 + c) as f32;
          const v10 = load<u8>(srcPtr + i10 + c) as f32;
          const v01 = load<u8>(srcPtr + i01 + c) as f32;
          const v11 = load<u8>(srcPtr + i11 + c) as f32;
          const blended = v00 * w00 + v10 * w10 + v01 * w01 + v11 * w11 + 0.5;
          store<u8>(atlasPtr + dstOff + c, clampI32(blended as i32, 0, 255) as u8);
        }
      }
    }
  }
}

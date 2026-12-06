// Three.js OBJ + MTL + Texture loader, WebAssembly Rig Compiler,
// Texture Atlas Combiner, Procedural BrickColor R15 Fallback, and GLB Exporter.

import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  BONE_DEFS,
  classifyGroupKind,
  createHierarchicalSkeleton,
} from './wasmRigger.js';

const BRICK_COLORS = {
  1: [242, 243, 243],
  5: [215, 197, 154],
  9: [232, 186, 200],
  11: [128, 187, 219],
  18: [204, 142, 105],
  21: [196, 40, 28],
  23: [13, 105, 172],
  24: [245, 205, 48],
  26: [27, 42, 53],
  28: [40, 127, 71],
  37: [75, 151, 75],
  102: [110, 153, 202],
  104: [107, 50, 124],
  105: [226, 155, 64],
  106: [218, 133, 65],
  119: [164, 189, 71],
  125: [234, 184, 146],
  135: [116, 134, 157],
  141: [39, 70, 45],
  151: [120, 144, 130],
  153: [149, 121, 119],
  192: [105, 64, 40],
  194: [163, 162, 165],
  199: [99, 95, 98],
  208: [229, 228, 223],
  217: [124, 92, 70],
  226: [253, 234, 141],
  301: [80, 109, 84],
  305: [82, 124, 174],
  310: [91, 154, 76],
  316: [123, 47, 123],
  327: [151, 0, 0],
  330: [255, 152, 220],
  347: [253, 234, 141],
  1001: [248, 248, 248],
  1002: [205, 205, 205],
  1003: [17, 17, 17],
  1004: [255, 0, 0],
  1006: [180, 128, 255],
  1007: [163, 75, 75],
  1008: [193, 190, 66],
  1009: [255, 255, 0],
  1010: [0, 0, 255],
  1011: [0, 32, 96],
  1012: [33, 84, 185],
  1013: [4, 175, 236],
  1014: [170, 85, 0],
  1016: [255, 102, 204],
  1017: [255, 175, 0],
  1020: [0, 255, 0],
  1022: [127, 142, 100],
  1023: [140, 91, 159],
  1024: [175, 221, 255],
  1028: [204, 255, 204],
  1029: [255, 255, 204],
  1030: [255, 204, 153],
};

function brickColorToRgb(colorId, fallback = [163, 162, 165]) {
  return BRICK_COLORS[colorId] || fallback;
}

function rgbToHex(rgb) {
  return (
    '#' +
    rgb
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

function parseMtlMaterials(mtlText) {
  const materials = new Map();
  if (!mtlText) return materials;

  let current = null;
  for (const rawLine of mtlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const spaceIdx = line.search(/\s+/);
    const key = spaceIdx >= 0 ? line.slice(0, spaceIdx) : line;
    const val = spaceIdx >= 0 ? line.slice(spaceIdx).trim() : '';

    if (key === 'newmtl') {
      current = {
        name: val,
        kd: [1, 1, 1],
        mapKd: null,
      };
      materials.set(val, current);
    } else if (current) {
      if (key === 'Kd') {
        const parts = val.split(/\s+/).map(Number);
        if (parts.length >= 3 && parts.every(Number.isFinite)) {
          current.kd = [parts[0], parts[1], parts[2]];
        }
      } else if (key === 'map_Kd') {
        // Take basename in case path has directories
        const tokens = val.split(/\s+/);
        const fileToken = tokens[tokens.length - 1];
        current.mapKd = fileToken.split('/').pop().split('\\').pop();
      }
      // Deliberately ignore map_d and map_Ns which break Three.js / Prisma3D alpha & roughness
    }
  }
  return materials;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode texture image: ${src.slice(0, 64)}`));
    img.src = src;
  });
}

export async function loadBundleFromSample(sample) {
  const objRes = await fetch(`./${sample.obj}`);
  if (!objRes.ok) throw new Error(`Unable to fetch ${sample.obj}`);
  const objText = await objRes.text();

  let mtlText = '';
  if (sample.mtl) {
    const mtlRes = await fetch(`./${sample.mtl}`);
    if (mtlRes.ok) mtlText = await mtlRes.text();
  }

  const textures = await Promise.all(
    (sample.textures || []).map(async (texPath) => {
      const name = texPath.split('/').pop();
      const image = await loadImage(`./${texPath}`);
      return { name, image, previewUrl: `./${texPath}` };
    })
  );

  return {
    name: sample.name,
    source: 'cdn-sample',
    objText,
    mtlText,
    textures,
  };
}

export async function loadBundleFromBackendData(data, fallbackName) {
  const textures = await Promise.all(
    (data.textures || []).map(async (tex) => {
      const image = await loadImage(tex.dataUrl);
      return { name: tex.name, image, previewUrl: tex.dataUrl };
    })
  );

  return {
    name: data.canonicalName || fallbackName || 'RobloxAvatar',
    source: data.source || 'backend',
    objText: data.objText,
    mtlText: data.mtlText || '',
    textures,
    detail: data.detail || null,
    avatar: data.avatar || null,
  };
}

export async function loadBundleFromFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) throw new Error('No files provided.');

  const zipFile = files.find((f) => f.name.toLowerCase().endsWith('.zip'));
  if (zipFile) {
    if (typeof window.JSZip === 'undefined') {
      throw new Error('JSZip library not loaded.');
    }
    const zip = await window.JSZip.loadAsync(await zipFile.arrayBuffer());
    let objEntry = null;
    let mtlEntry = null;
    const texEntries = [];

    zip.forEach((relativePath, entry) => {
      if (entry.dir) return;
      const lower = relativePath.toLowerCase();
      if (lower.endsWith('.obj') && !objEntry) objEntry = entry;
      else if (lower.endsWith('.mtl') && !mtlEntry) mtlEntry = entry;
      else if (/\.(png|jpe?g|webp)$/i.test(lower)) texEntries.push(entry);
    });

    if (!objEntry) {
      throw new Error('ZIP archive does not contain an .obj file.');
    }

    const objText = await objEntry.async('string');
    const mtlText = mtlEntry ? await mtlEntry.async('string') : '';
    const textures = await Promise.all(
      texEntries.map(async (entry) => {
        const blob = await entry.async('blob');
        const url = URL.createObjectURL(blob);
        const image = await loadImage(url);
        return {
          name: entry.name.split('/').pop(),
          image,
          previewUrl: url,
        };
      })
    );

    const baseName = objEntry.name.split('/').pop().replace(/\.obj$/i, '');
    return {
      name: baseName || 'UploadedAvatar',
      source: 'local-zip',
      objText,
      mtlText,
      textures,
    };
  }

  const objFile = files.find((f) => f.name.toLowerCase().endsWith('.obj'));
  if (!objFile) {
    throw new Error('Please drop an .obj file (with optional .mtl/.png) or a .zip archive.');
  }
  const mtlFile = files.find((f) => f.name.toLowerCase().endsWith('.mtl'));
  const imgFiles = files.filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name));

  const objText = await objFile.text();
  const mtlText = mtlFile ? await mtlFile.text() : '';
  const textures = await Promise.all(
    imgFiles.map(async (file) => {
      const url = URL.createObjectURL(file);
      const image = await loadImage(url);
      return {
        name: file.name,
        image,
        previewUrl: url,
      };
    })
  );

  return {
    name: objFile.name.replace(/\.obj$/i, ''),
    source: 'local-files',
    objText,
    mtlText,
    textures,
  };
}

/**
 * Generates an accurate parametric R15/R6 Roblox OBJ + MTL + face texture
 * from Roblox's public avatar metadata (scales + bodyColors + playerAvatarType)
 * when live 3D OBJ endpoints are gated by Roblox authentication.
 */
export async function buildProceduralAvatarBundle(username, avatarProfile, detail = null) {
  const scales = avatarProfile?.scales || {};
  const bodyColors = avatarProfile?.bodyColors || {};
  const isR6 = avatarProfile?.playerAvatarType === 'R6';

  const hScale = Number(scales.height) || 1.0;
  const wScale = Number(scales.width) || 1.0;
  const dScale = Number(scales.depth) || 1.0;
  const headScale = Number(scales.head) || 1.0;

  const headRgb = brickColorToRgb(bodyColors.headColorId, [245, 205, 48]);
  const torsoRgb = brickColorToRgb(bodyColors.torsoColorId, [13, 105, 172]);
  const lArmRgb = brickColorToRgb(bodyColors.leftArmColorId, headRgb);
  const rArmRgb = brickColorToRgb(bodyColors.rightArmColorId, headRgb);
  const lLegRgb = brickColorToRgb(bodyColors.leftLegColorId, [164, 189, 71]);
  const rLegRgb = brickColorToRgb(bodyColors.rightLegColorId, [164, 189, 71]);

  // Paint crisp Roblox classic smiley face texture on canvas
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = 256;
  faceCanvas.height = 256;
  const fctx = faceCanvas.getContext('2d');
  fctx.fillStyle = rgbToHex(headRgb);
  fctx.fillRect(0, 0, 256, 256);
  // Eyes & classic smile in front-UV center
  fctx.fillStyle = '#18191c';
  fctx.beginPath();
  fctx.ellipse(98, 106, 10, 17, 0, 0, Math.PI * 2);
  fctx.ellipse(158, 106, 10, 17, 0, 0, Math.PI * 2);
  fctx.fill();
  fctx.strokeStyle = '#18191c';
  fctx.lineWidth = 10;
  fctx.lineCap = 'round';
  fctx.beginPath();
  fctx.arc(128, 132, 42, 0.2 * Math.PI, 0.8 * Math.PI);
  fctx.stroke();

  const faceUrl = faceCanvas.toDataURL('image/png');
  const faceImage = await loadImage(faceUrl);

  const makeBoxPart = (name, matName, cx, cy, cz, sx, sy, sz, isHead = false) => {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const corners = [
      [cx - hx, cy - hy, cz + hz],
      [cx + hx, cy - hy, cz + hz],
      [cx + hx, cy + hy, cz + hz],
      [cx - hx, cy + hy, cz + hz],
      [cx - hx, cy - hy, cz - hz],
      [cx + hx, cy - hy, cz - hz],
      [cx + hx, cy + hy, cz - hz],
      [cx - hx, cy + hy, cz - hz],
    ];
    // Roblox OBJ faces -Z, so front face is -Z (indices 5,4,7,6)
    const faces = [
      { idx: [5, 4, 7, 6], uv: isHead ? [[0, 0], [1, 0], [1, 1], [0, 1]] : [[0, 0], [1, 0], [1, 1], [0, 1]] }, // Front (-Z)
      { idx: [0, 1, 2, 3], uv: [[0.02, 0.02], [0.08, 0.02], [0.08, 0.08], [0.02, 0.08]] }, // Back (+Z)
      { idx: [4, 0, 3, 7], uv: [[0.02, 0.02], [0.08, 0.02], [0.08, 0.08], [0.02, 0.08]] }, // Left (-X)
      { idx: [1, 5, 6, 2], uv: [[0.02, 0.02], [0.08, 0.02], [0.08, 0.08], [0.02, 0.08]] }, // Right (+X)
      { idx: [3, 2, 6, 7], uv: [[0.02, 0.02], [0.08, 0.02], [0.08, 0.08], [0.02, 0.08]] }, // Top (+Y)
      { idx: [4, 5, 1, 0], uv: [[0.02, 0.02], [0.08, 0.02], [0.08, 0.08], [0.02, 0.08]] }, // Bottom (-Y)
    ];
    return { name, matName, corners, faces };
  };

  // Build R15 (or R6) segments standing around Y=100 facing -Z (native Roblox layout)
  const baseY = 100.0;
  const legH = 2.0 * hScale;
  const torsoH = 2.0 * hScale;
  const armW = 1.0 * wScale;
  const torsoW = 2.0 * wScale;
  const depth = 1.0 * dScale;
  const headSize = 1.2 * headScale;

  const parts = [];
  if (isR6) {
    parts.push(makeBoxPart('Player1', 'HeadMtl', 0, baseY + legH + torsoH + headSize * 0.5, 0, headSize, headSize, headSize, true));
    parts.push(makeBoxPart('Player2', 'TorsoMtl', 0, baseY + legH + torsoH * 0.5, 0, torsoW, torsoH, depth));
    parts.push(makeBoxPart('Player3', 'LArmMtl', -(torsoW * 0.5 + armW * 0.5), baseY + legH + torsoH * 0.5, 0, armW, torsoH, depth));
    parts.push(makeBoxPart('Player4', 'RArmMtl', torsoW * 0.5 + armW * 0.5, baseY + legH + torsoH * 0.5, 0, armW, torsoH, depth));
    parts.push(makeBoxPart('Player5', 'LLegMtl', -torsoW * 0.25, baseY + legH * 0.5, 0, torsoW * 0.48, legH, depth));
    parts.push(makeBoxPart('Player6', 'RLegMtl', torsoW * 0.25, baseY + legH * 0.5, 0, torsoW * 0.48, legH, depth));
  } else {
    const legSegH = legH / 3;
    const armSegH = torsoH / 3;
    // LowerTorso + UpperTorso + Head
    parts.push(makeBoxPart('Player1', 'TorsoMtl', 0, baseY + legH + torsoH * 0.175, 0, torsoW, torsoH * 0.35, depth));
    parts.push(makeBoxPart('Player2', 'TorsoMtl', 0, baseY + legH + torsoH * 0.675, 0, torsoW, torsoH * 0.65, depth));
    parts.push(makeBoxPart('Player3', 'HeadMtl', 0, baseY + legH + torsoH + headSize * 0.5, 0, headSize, headSize, headSize, true));
    // Left arm (on -X in -Z-facing Roblox coords)
    const lx = -(torsoW * 0.5 + armW * 0.5);
    parts.push(makeBoxPart('Player4', 'LArmMtl', lx, baseY + legH + armSegH * 2.5, 0, armW, armSegH * 0.96, depth));
    parts.push(makeBoxPart('Player5', 'LArmMtl', lx, baseY + legH + armSegH * 1.5, 0, armW, armSegH * 0.96, depth));
    parts.push(makeBoxPart('Player6', 'LArmMtl', lx, baseY + legH + armSegH * 0.5, 0, armW, armSegH * 0.96, depth));
    // Right arm (on +X in -Z-facing Roblox coords)
    const rx = torsoW * 0.5 + armW * 0.5;
    parts.push(makeBoxPart('Player7', 'RArmMtl', rx, baseY + legH + armSegH * 2.5, 0, armW, armSegH * 0.96, depth));
    parts.push(makeBoxPart('Player8', 'RArmMtl', rx, baseY + legH + armSegH * 1.5, 0, armW, armSegH * 0.96, depth));
    parts.push(makeBoxPart('Player9', 'RArmMtl', rx, baseY + legH + armSegH * 0.5, 0, armW, armSegH * 0.96, depth));
    // Left leg (-X)
    parts.push(makeBoxPart('Player10', 'LLegMtl', -torsoW * 0.25, baseY + legSegH * 2.5, 0, torsoW * 0.48, legSegH * 0.96, depth));
    parts.push(makeBoxPart('Player11', 'LLegMtl', -torsoW * 0.25, baseY + legSegH * 1.5, 0, torsoW * 0.48, legSegH * 0.96, depth));
    parts.push(makeBoxPart('Player12', 'LLegMtl', -torsoW * 0.25, baseY + legSegH * 0.5, 0, torsoW * 0.48, legSegH * 0.96, depth));
    // Right leg (+X)
    parts.push(makeBoxPart('Player13', 'RLegMtl', torsoW * 0.25, baseY + legSegH * 2.5, 0, torsoW * 0.48, legSegH * 0.96, depth));
    parts.push(makeBoxPart('Player14', 'RLegMtl', torsoW * 0.25, baseY + legSegH * 1.5, 0, torsoW * 0.48, legSegH * 0.96, depth));
    parts.push(makeBoxPart('Player15', 'RLegMtl', torsoW * 0.25, baseY + legSegH * 0.5, 0, torsoW * 0.48, legSegH * 0.96, depth));
  }

  let vOffset = 1;
  let vtOffset = 1;
  const objLines = [];
  for (const part of parts) {
    objLines.push(`g ${part.name}`);
    for (const [x, y, z] of part.corners) {
      objLines.push(`v ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)}`);
    }
    for (const face of part.faces) {
      for (const [u, v] of face.uv) {
        objLines.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`);
      }
    }
    objLines.push(`usemtl ${part.matName}`);
    let localVt = 0;
    for (const face of part.faces) {
      const a = vOffset + face.idx[0];
      const b = vOffset + face.idx[1];
      const c = vOffset + face.idx[2];
      const d = vOffset + face.idx[3];
      const t0 = vtOffset + localVt;
      const t1 = vtOffset + localVt + 1;
      const t2 = vtOffset + localVt + 2;
      const t3 = vtOffset + localVt + 3;
      objLines.push(`f ${a}/${t0} ${b}/${t1} ${c}/${t2}`);
      objLines.push(`f ${a}/${t0} ${c}/${t2} ${d}/${t3}`);
      localVt += 4;
    }
    vOffset += 8;
    vtOffset += 24;
  }

  const fmtKd = (rgb) => `Kd ${(rgb[0] / 255).toFixed(4)} ${(rgb[1] / 255).toFixed(4)} ${(rgb[2] / 255).toFixed(4)}`;
  const mtlText = [
    'newmtl HeadMtl',
    'Kd 1 1 1',
    `map_Kd ${username}_Face.png`,
    'newmtl TorsoMtl',
    fmtKd(torsoRgb),
    'newmtl LArmMtl',
    fmtKd(lArmRgb),
    'newmtl RArmMtl',
    fmtKd(rArmRgb),
    'newmtl LLegMtl',
    fmtKd(lLegRgb),
    'newmtl RLegMtl',
    fmtKd(rLegRgb),
  ].join('\n');

  return {
    name: username || 'RobloxAvatar',
    source: 'procedural-profile',
    objText: objLines.join('\n'),
    mtlText,
    textures: [{ name: `${username}_Face.png`, image: faceImage, previewUrl: faceUrl }],
    detail,
    avatar: avatarProfile,
  };
}

function normalizeNormalsArray(arr) {
  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i];
    const y = arr[i + 1];
    const z = arr[i + 2];
    const len = Math.hypot(x, y, z);
    if (len > 1e-6) {
      arr[i] = x / len;
      arr[i + 1] = y / len;
      arr[i + 2] = z / len;
    } else {
      arr[i] = 0;
      arr[i + 1] = 1;
      arr[i + 2] = 0;
    }
  }
  return arr;
}

function splitGeometryByMaterial(mesh) {
  const nonIndexed = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  const posAttr = nonIndexed.getAttribute('position');
  if (!posAttr || posAttr.count === 0) return [];

  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }
  normalizeNormalsArray(nonIndexed.getAttribute('normal').array);
  if (!nonIndexed.getAttribute('uv')) {
    const uvs = new Float32Array(posAttr.count * 2).fill(0.5);
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  const normAttr = nonIndexed.getAttribute('normal');
  const uvAttr = nonIndexed.getAttribute('uv');
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const groups =
    nonIndexed.groups && nonIndexed.groups.length > 0
      ? nonIndexed.groups
      : [{ start: 0, count: posAttr.count, materialIndex: 0 }];

  const result = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (!g.count) continue;
    const mat = materials[g.materialIndex] || materials[0];
    const subGeo = new THREE.BufferGeometry();
    subGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(posAttr.array.subarray(g.start * 3, (g.start + g.count) * 3)), 3)
    );
    subGeo.setAttribute(
      'normal',
      new THREE.BufferAttribute(new Float32Array(normAttr.array.subarray(g.start * 3, (g.start + g.count) * 3)), 3)
    );
    subGeo.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array(uvAttr.array.subarray(g.start * 2, (g.start + g.count) * 2)), 2)
    );
    result.push({
      name: mesh.name || `Group_${i + 1}`,
      groupKind: classifyGroupKind(mesh.name),
      materialName: (mat && mat.name) || 'DefaultMtl',
      geometry: subGeo,
    });
  }
  return result;
}

/**
 * Compiles a raw OBJ/MTL/PNG bundle into a fully normalized, WebAssembly-rigged,
 * texture-atlas-combined Three.js scene ready for live posing and Prisma3D .glb export.
 */
export async function compileRiggedScene(bundle, wasmRigger, options = {}) {
  const mtlMap = parseMtlMaterials(bundle.mtlText);
  const texByName = new Map();
  for (const tex of bundle.textures || []) {
    texByName.set(tex.name.toLowerCase(), tex);
  }

  // Parse OBJ with clean blank materials (we handle MTL + textures cleanly without map_d bugs)
  const objLoader = new OBJLoader();
  const parsedRoot = objLoader.parse(bundle.objText);

  const groupEntries = [];
  parsedRoot.traverse((child) => {
    if (child.isMesh) {
      const subParts = splitGeometryByMaterial(child);
      for (const sp of subParts) {
        groupEntries.push(sp);
      }
    }
  });

  if (groupEntries.length === 0) {
    throw new Error('OBJ file contains no renderable mesh geometry.');
  }

  // Step 1: Run WebAssembly Auto-Rigger (normalize, ground at Y=0, rotate +Z, classify bones, solve weights)
  const rigResult = await wasmRigger.rigObjectGroups(groupEntries, {
    targetHeight: options.targetHeight ?? 2.2,
    rotateY180: options.rotateY180 ?? true,
    smoothBlend: options.smoothBlend ?? 0.25,
  });

  // Step 2: Collect unique material slots and run WebAssembly Texture Atlas Compositor
  const slotMap = new Map();
  const materialSlots = [];
  for (const entry of groupEntries) {
    const matName = entry.materialName || 'DefaultMtl';
    if (slotMap.has(matName)) continue;

    const mtlInfo = mtlMap.get(matName) || { name: matName, kd: [0.85, 0.87, 0.9], mapKd: null };
    let tex = null;
    if (mtlInfo.mapKd) {
      tex = texByName.get(mtlInfo.mapKd.toLowerCase()) || null;
      if (!tex && bundle.textures?.length === 1) {
        tex = bundle.textures[0];
      }
    } else if (!bundle.mtlText && bundle.textures?.length > 0) {
      tex = bundle.textures[0];
    }

    const kd = mtlInfo.kd || [1, 1, 1];
    const cssColor = rgbToHex([kd[0] * 255, kd[1] * 255, kd[2] * 255]);
    const slot = {
      key: matName,
      image: tex ? tex.image : null,
      kd,
      cssColor,
    };
    slotMap.set(matName, slot);
    materialSlots.push(slot);
  }

  const atlasResult = await wasmRigger.composeTextureAtlasInWasm(materialSlots, {
    atlasSize: options.atlasSize ?? 1024,
    gutterPx: 4,
    forceOpaque: true,
  });

  // Step 3: Build output Three.js hierarchy according to selected export mode
  const exportMode = options.exportMode || 'skinned-atlas';
  const rootGroup = new THREE.Group();
  rootGroup.name = (bundle.name || 'RobloxAvatar').replace(/[^A-Za-z0-9_-]/g, '_');

  const unifiedMaterial = new THREE.MeshStandardMaterial({
    name: `${rootGroup.name}_AtlasMat`,
    map: atlasResult.atlasTexture,
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.04,
  });

  const remapUvsForAtlas = (uvAttr, matName) => {
    const tr = atlasResult.uvTransforms.get(matName);
    const out = new Float32Array(uvAttr.count * 2);
    for (let i = 0; i < uvAttr.count; i++) {
      const u = Math.max(0, Math.min(1, uvAttr.getX(i)));
      const v = Math.max(0, Math.min(1, uvAttr.getY(i)));
      // With flipY = false: v=1 (OBJ top) maps to vOffset (top of tile), v=0 maps to vOffset+vScale
      out[i * 2] = tr.uOffset + u * tr.uScale;
      out[i * 2 + 1] = tr.vOffset + (1.0 - v) * tr.vScale;
    }
    return new THREE.BufferAttribute(out, 2);
  };

  let skeleton = null;
  let bones = null;
  let primaryMesh = null;

  if (exportMode === 'static-atlas' || rigResult.rigMode === 1) {
    const mergedParts = groupEntries.map((entry, idx) => {
      const r = rigResult.groupResults[idx];
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
      if (r.normals) geo.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3));
      else geo.computeVertexNormals();
      geo.setAttribute('uv', remapUvsForAtlas(entry.geometry.getAttribute('uv'), entry.materialName));
      return geo;
    });
    const mergedGeo = mergeGeometries(mergedParts, false);
    const mesh = new THREE.Mesh(mergedGeo, unifiedMaterial);
    mesh.name = `${rootGroup.name}_Mesh`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    rootGroup.add(mesh);
    primaryMesh = mesh;
  } else if (exportMode === 'rigid-hierarchy') {
    const skel = createHierarchicalSkeleton(rigResult.boneWorldPositions, rigResult.rigMode);
    bones = skel.bones;
    skeleton = skel.skeleton;

    groupEntries.forEach((entry, idx) => {
      const r = rigResult.groupResults[idx];
      const bone = bones[r.boneIndex] || bones[0];
      const boneWorld = rigResult.boneWorldPositions[r.boneIndex] || new THREE.Vector3();

      // Convert vertices into assigned bone's local coordinate frame
      const localPos = new Float32Array(r.positions.length);
      for (let i = 0; i < r.positions.length; i += 3) {
        localPos[i] = r.positions[i] - boneWorld.x;
        localPos[i + 1] = r.positions[i + 1] - boneWorld.y;
        localPos[i + 2] = r.positions[i + 2] - boneWorld.z;
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(localPos, 3));
      if (r.normals) geo.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3));
      else geo.computeVertexNormals();
      geo.setAttribute('uv', remapUvsForAtlas(entry.geometry.getAttribute('uv'), entry.materialName));

      const partMesh = new THREE.Mesh(geo, unifiedMaterial);
      partMesh.name = `${entry.name}_${r.boneName}`;
      partMesh.castShadow = true;
      partMesh.receiveShadow = true;
      bone.add(partMesh);
    });

    rootGroup.add(bones[0]);
    primaryMesh = rootGroup;
  } else {
    // Default: 'skinned-atlas' (Single Unified SkinnedMesh + Combined Atlas Texture -> Best for Prisma3D!)
    const skel = createHierarchicalSkeleton(rigResult.boneWorldPositions, rigResult.rigMode);
    bones = skel.bones;
    skeleton = skel.skeleton;

    const mergedParts = groupEntries.map((entry, idx) => {
      const r = rigResult.groupResults[idx];
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
      if (r.normals) geo.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3));
      else geo.computeVertexNormals();
      geo.setAttribute('uv', remapUvsForAtlas(entry.geometry.getAttribute('uv'), entry.materialName));
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(r.skinIndices, 4));
      geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(r.skinWeights, 4));
      return geo;
    });

    const mergedGeo = mergeGeometries(mergedParts, false);
    const skinnedMesh = new THREE.SkinnedMesh(mergedGeo, unifiedMaterial);
    skinnedMesh.name = `${rootGroup.name}_RiggedMesh`;
    skinnedMesh.castShadow = true;
    skinnedMesh.receiveShadow = true;
    skinnedMesh.bind(skeleton);

    // CRITICAL for GLTFExporter & Prisma3D: add BOTH SkinnedMesh AND Root Bone to rootGroup
    rootGroup.add(skinnedMesh);
    rootGroup.add(bones[0]);
    primaryMesh = skinnedMesh;
  }

  rootGroup.updateMatrixWorld(true);

  return {
    rootGroup,
    primaryMesh,
    skeleton,
    bones,
    boneDefs: BONE_DEFS,
    rigResult,
    atlasResult,
    exportMode,
    materialCount: materialSlots.length,
    groupCount: groupEntries.length,
    vertexCount: rigResult.totalVerts,
    triangleCount: Math.round(rigResult.totalVerts / 3),
  };
}

export async function exportSceneToGLB(compiled, options = {}) {
  const { rootGroup, skeleton, bones } = compiled;
  const savedRotations = [];

  // Export clean Rest/T-Pose unless user explicitly chooses to bake current live pose
  if (bones && !options.keepCurrentPose) {
    for (const bone of bones) {
      savedRotations.push(bone.quaternion.clone());
      bone.quaternion.identity();
    }
    if (skeleton) skeleton.pose();
  }

  rootGroup.updateMatrixWorld(true);

  try {
    const exporter = new GLTFExporter();
    const glbBuffer = await exporter.parseAsync(rootGroup, {
      binary: true,
      maxTextureSize: 4096,
    });
    const blob = new Blob([glbBuffer], { type: 'model/gltf-binary' });
    return {
      blob,
      arrayBuffer: glbBuffer,
      byteLength: glbBuffer.byteLength,
    };
  } finally {
    if (bones && savedRotations.length === bones.length) {
      for (let i = 0; i < bones.length; i++) {
        bones[i].quaternion.copy(savedRotations[i]);
      }
      rootGroup.updateMatrixWorld(true);
    }
  }
}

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

function hex3ToRgb(hex, fallback) {
  if (!hex || typeof hex !== 'string') return fallback;
  const clean = hex.replace(/^#/, '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rectToUvQuad(px, py, pw, ph, vBotFrac = 0, vTopFrac = 1) {
  const W = 585;
  const H = 559;
  const u0 = px / W;
  const u1 = (px + pw) / W;
  // OBJ UV v=1 is top of image (py=0), v=0 is bottom (py=559)
  const yTopFull = 1.0 - py / H;
  const yBotFull = 1.0 - (py + ph) / H;
  const v0 = yBotFull + (yTopFull - yBotFull) * vBotFrac;
  const v1 = yBotFull + (yTopFull - yBotFull) * vTopFrac;
  return [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ];
}

async function paintTemplateSheet(bgLeftHex, bgRightHex, layers) {
  const canvas = document.createElement('canvas');
  canvas.width = 585;
  canvas.height = 559;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bgLeftHex;
  ctx.fillRect(0, 0, 293, 559);
  ctx.fillStyle = bgRightHex || bgLeftHex;
  ctx.fillRect(293, 0, 292, 559);
  for (const layer of layers) {
    if (!layer || !layer.image) continue;
    if (layer.rect) {
      ctx.drawImage(layer.image, layer.rect[0], layer.rect[1], layer.rect[2], layer.rect[3]);
    } else {
      ctx.drawImage(layer.image, 0, 0, 585, 559);
    }
  }
  const url = canvas.toDataURL('image/png');
  const image = await loadImage(url);
  return { image, url };
}

/**
 * Generates an accurate R15/R6 Roblox OBJ + MTL + composited Shirt/Pants/Face/Head/Accessory bundle
 * from Roblox's live avatar metadata (bodyColor3s, scales, playerAvatarType, worn textures & accessories).
 */
export async function buildProceduralAvatarBundle(username, avatarProfile, detail = null, liveAssets = {}, options = {}) {
  const scales = avatarProfile?.scales || {};
  const bodyColors = avatarProfile?.bodyColors || {};
  const color3s = avatarProfile?.bodyColor3s || {};
  const requestedRig = options.rigType || 'auto';
  const isR6 =
    requestedRig === 'R6'
      ? true
      : requestedRig === 'R15'
        ? false
        : avatarProfile?.playerAvatarType === 'R6';

  const hScale = Number(scales.height) || 1.0;
  const wScale = Number(scales.width) || 1.0;
  const dScale = Number(scales.depth) || 1.0;
  const headScale = Number(scales.head) || 1.0;

  const headRgb = hex3ToRgb(color3s.headColor3, brickColorToRgb(bodyColors.headColorId, [245, 205, 48]));
  const torsoRgb = hex3ToRgb(color3s.torsoColor3, brickColorToRgb(bodyColors.torsoColorId, [13, 105, 172]));
  const lArmRgb = hex3ToRgb(color3s.leftArmColor3, brickColorToRgb(bodyColors.leftArmColorId, headRgb));
  const rArmRgb = hex3ToRgb(color3s.rightArmColor3, brickColorToRgb(bodyColors.rightArmColorId, headRgb));
  const lLegRgb = hex3ToRgb(color3s.leftLegColor3, brickColorToRgb(bodyColors.leftLegColorId, [164, 189, 71]));
  const rLegRgb = hex3ToRgb(color3s.rightLegColor3, brickColorToRgb(bodyColors.rightLegColorId, [164, 189, 71]));

  const { shirtTex, pantsTex, tshirtTex, faceTex, headMesh, accessories = [] } = liveAssets || {};

  // 1. Paint Head Face Texture (real worn Face decal over headColor3, or classic smile)
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = 256;
  faceCanvas.height = 256;
  const fctx = faceCanvas.getContext('2d');
  fctx.fillStyle = rgbToHex(headRgb);
  fctx.fillRect(0, 0, 256, 256);
  if (faceTex?.image) {
    fctx.drawImage(faceTex.image, 16, 16, 224, 224);
  } else {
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
  }
  const faceUrl = faceCanvas.toDataURL('image/png');
  const faceImage = await loadImage(faceUrl);

  // 2. Paint 585x559 Roblox clothing sheets for Torso, Arms, and Legs
  const [torsoSheet, armsSheet, legsSheet] = await Promise.all([
    paintTemplateSheet(rgbToHex(torsoRgb), rgbToHex(torsoRgb), [
      pantsTex,
      shirtTex,
      tshirtTex ? { image: tshirtTex.image, rect: [231, 74, 128, 128] } : null,
    ]),
    paintTemplateSheet(rgbToHex(rArmRgb), rgbToHex(lArmRgb), [shirtTex]),
    paintTemplateSheet(rgbToHex(rLegRgb), rgbToHex(lLegRgb), [pantsTex]),
  ]);

  const makeBoxPart = (name, matName, cx, cy, cz, sx, sy, sz, uvMap) => {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const corners = [
      [cx - hx, cy - hy, cz + hz], // 0: -X -Y +Z
      [cx + hx, cy - hy, cz + hz], // 1: +X -Y +Z
      [cx + hx, cy + hy, cz + hz], // 2: +X +Y +Z
      [cx - hx, cy + hy, cz + hz], // 3: -X +Y +Z
      [cx - hx, cy - hy, cz - hz], // 4: -X -Y -Z
      [cx + hx, cy - hy, cz - hz], // 5: +X -Y -Z
      [cx + hx, cy + hy, cz - hz], // 6: +X +Y -Z
      [cx - hx, cy + hy, cz - hz], // 7: -X +Y -Z
    ];
    // Roblox OBJ faces -Z as Front (+X is character's Right, -X is character's Left before 180Y rotation)
    const fallbackQuad = [[0.01, 0.01], [0.06, 0.01], [0.06, 0.06], [0.01, 0.06]];
    const faces = [
      { idx: [5, 4, 7, 6], uv: uvMap.front || fallbackQuad },  // Front (-Z)
      { idx: [0, 1, 2, 3], uv: uvMap.back || fallbackQuad },   // Back (+Z)
      { idx: [4, 0, 3, 7], uv: uvMap.left || fallbackQuad },   // Left (-X)
      { idx: [1, 5, 6, 2], uv: uvMap.right || fallbackQuad },  // Right (+X)
      { idx: [3, 2, 6, 7], uv: uvMap.top || fallbackQuad },    // Top (+Y)
      { idx: [4, 5, 1, 0], uv: uvMap.bottom || fallbackQuad }, // Bottom (-Y)
    ];
    return { name, matName, corners, faces };
  };

  // Standard 585x559 Roblox Shirt/Pants UV islands
  const torsoUvs = (v0, v1) => ({
    front: rectToUvQuad(231, 74, 128, 128, v0, v1),
    back: rectToUvQuad(427, 74, 128, 128, v0, v1),
    right: rectToUvQuad(165, 74, 64, 128, v0, v1),
    left: rectToUvQuad(361, 74, 64, 128, v0, v1),
    top: rectToUvQuad(231, 8, 128, 64, 0, 1),
    bottom: rectToUvQuad(231, 204, 128, 64, 0, 1),
  });
  const rightLimbUvs = (v0, v1) => ({
    front: rectToUvQuad(217, 355, 64, 128, v0, v1),
    left: rectToUvQuad(19, 355, 64, 128, v0, v1),
    back: rectToUvQuad(85, 355, 64, 128, v0, v1),
    right: rectToUvQuad(151, 355, 64, 128, v0, v1),
    top: rectToUvQuad(217, 289, 64, 64, 0, 1),
    bottom: rectToUvQuad(217, 485, 64, 64, 0, 1),
  });
  const leftLimbUvs = (v0, v1) => ({
    front: rectToUvQuad(308, 355, 64, 128, v0, v1),
    left: rectToUvQuad(374, 355, 64, 128, v0, v1),
    back: rectToUvQuad(440, 355, 64, 128, v0, v1),
    right: rectToUvQuad(506, 355, 64, 128, v0, v1),
    top: rectToUvQuad(308, 289, 64, 64, 0, 1),
    bottom: rectToUvQuad(308, 485, 64, 64, 0, 1),
  });
  // Build R15 (or R6) segments standing around Y=100 facing -Z (native Roblox layout)
  const baseY = 100.0;
  const legH = 2.0 * hScale;
  const torsoH = 2.0 * hScale;
  const armW = 1.0 * wScale;
  const torsoW = 2.0 * wScale;
  const depth = 1.0 * dScale;
  const headSize = 1.2 * headScale;
  const torsoTopY = baseY + legH + torsoH;
  const headCenterY = torsoTopY + headSize * 0.5;
  const upperTorsoCenterY = isR6 ? (baseY + legH + torsoH * 0.5) : (baseY + legH + torsoH * 0.675);
  const lowerTorsoCenterY = isR6 ? (baseY + legH + torsoH * 0.2) : (baseY + legH + torsoH * 0.175);

  const boxParts = [];
  if (isR6) {
    boxParts.push(makeBoxPart('Player2', 'TorsoMtl', 0, baseY + legH + torsoH * 0.5, 0, torsoW, torsoH, depth, torsoUvs(0, 1)));
    boxParts.push(makeBoxPart('Player3', 'ArmsMtl', -(torsoW * 0.5 + armW * 0.5), baseY + legH + torsoH * 0.5, 0, armW, torsoH, depth, leftLimbUvs(0, 1)));
    boxParts.push(makeBoxPart('Player4', 'ArmsMtl', torsoW * 0.5 + armW * 0.5, baseY + legH + torsoH * 0.5, 0, armW, torsoH, depth, rightLimbUvs(0, 1)));
    boxParts.push(makeBoxPart('Player5', 'LegsMtl', -torsoW * 0.25, baseY + legH * 0.5, 0, torsoW * 0.48, legH, depth, leftLimbUvs(0, 1)));
    boxParts.push(makeBoxPart('Player6', 'LegsMtl', torsoW * 0.25, baseY + legH * 0.5, 0, torsoW * 0.48, legH, depth, rightLimbUvs(0, 1)));
  } else {
    const legSegH = legH / 3;
    const armSegH = torsoH / 3;
    // LowerTorso + UpperTorso
    boxParts.push(makeBoxPart('Player1', 'TorsoMtl', 0, lowerTorsoCenterY, 0, torsoW, torsoH * 0.35, depth, torsoUvs(0, 0.35)));
    boxParts.push(makeBoxPart('Player2', 'TorsoMtl', 0, upperTorsoCenterY, 0, torsoW, torsoH * 0.65, depth, torsoUvs(0.35, 1)));
    // Left arm (-X in -Z-facing Roblox coords -> rotates to +X Left in +Z glTF coords)
    const lx = -(torsoW * 0.5 + armW * 0.5);
    boxParts.push(makeBoxPart('Player4', 'ArmsMtl', lx, baseY + legH + armSegH * 2.5, 0, armW, armSegH * 0.97, depth, leftLimbUvs(0.67, 1)));
    boxParts.push(makeBoxPart('Player5', 'ArmsMtl', lx, baseY + legH + armSegH * 1.5, 0, armW, armSegH * 0.97, depth, leftLimbUvs(0.33, 0.67)));
    boxParts.push(makeBoxPart('Player6', 'ArmsMtl', lx, baseY + legH + armSegH * 0.5, 0, armW, armSegH * 0.97, depth, leftLimbUvs(0, 0.33)));
    // Right arm (+X in -Z-facing Roblox coords -> rotates to -X Right in +Z glTF coords)
    const rx = torsoW * 0.5 + armW * 0.5;
    boxParts.push(makeBoxPart('Player7', 'ArmsMtl', rx, baseY + legH + armSegH * 2.5, 0, armW, armSegH * 0.97, depth, rightLimbUvs(0.67, 1)));
    boxParts.push(makeBoxPart('Player8', 'ArmsMtl', rx, baseY + legH + armSegH * 1.5, 0, armW, armSegH * 0.97, depth, rightLimbUvs(0.33, 0.67)));
    boxParts.push(makeBoxPart('Player9', 'ArmsMtl', rx, baseY + legH + armSegH * 0.5, 0, armW, armSegH * 0.97, depth, rightLimbUvs(0, 0.33)));
    // Left leg (-X)
    boxParts.push(makeBoxPart('Player10', 'LegsMtl', -torsoW * 0.25, baseY + legSegH * 2.5, 0, torsoW * 0.48, legSegH * 0.97, depth, leftLimbUvs(0.67, 1)));
    boxParts.push(makeBoxPart('Player11', 'LegsMtl', -torsoW * 0.25, baseY + legSegH * 1.5, 0, torsoW * 0.48, legSegH * 0.97, depth, leftLimbUvs(0.33, 0.67)));
    boxParts.push(makeBoxPart('Player12', 'LegsMtl', -torsoW * 0.25, baseY + legSegH * 0.5, 0, torsoW * 0.48, legSegH * 0.97, depth, leftLimbUvs(0, 0.33)));
    // Right leg (+X)
    boxParts.push(makeBoxPart('Player13', 'LegsMtl', torsoW * 0.25, baseY + legSegH * 2.5, 0, torsoW * 0.48, legSegH * 0.97, depth, rightLimbUvs(0.67, 1)));
    boxParts.push(makeBoxPart('Player14', 'LegsMtl', torsoW * 0.25, baseY + legSegH * 1.5, 0, torsoW * 0.48, legSegH * 0.97, depth, rightLimbUvs(0.33, 0.67)));
    boxParts.push(makeBoxPart('Player15', 'LegsMtl', torsoW * 0.25, baseY + legSegH * 0.5, 0, torsoW * 0.48, legSegH * 0.97, depth, rightLimbUvs(0, 0.33)));
  }

  let vOffset = 1;
  let vtOffset = 1;
  const objLines = [];

  // Emit Head — either downloaded classic Head .mesh or smooth beveled Roblox Head
  objLines.push(isR6 ? 'g Player1' : 'g Player3');
  if (headMesh?.meshData?.positions?.length >= 9) {
    const [hsx, hsy, hsz] = headMesh.scale || [1, 1, 1];
    const { positions, uvs } = headMesh.meshData;
    const count = Math.floor(positions.length / 3);
    for (let i = 0; i < count; i++) {
      const vx = positions[i * 3 + 0] * hsx * headScale;
      const vy = positions[i * 3 + 1] * hsy * headScale + headCenterY;
      const vz = positions[i * 3 + 2] * hsz * headScale;
      objLines.push(`v ${vx.toFixed(4)} ${vy.toFixed(4)} ${vz.toFixed(4)}`);
      objLines.push(`vt ${(uvs[i * 2] ?? 0.5).toFixed(4)} ${(uvs[i * 2 + 1] ?? 0.5).toFixed(4)}`);
    }
    objLines.push('usemtl HeadMtl');
    for (let i = 0; i + 2 < count; i += 3) {
      objLines.push(`f ${vOffset + i}/${vtOffset + i} ${vOffset + i + 1}/${vtOffset + i + 1} ${vOffset + i + 2}/${vtOffset + i + 2}`);
    }
    vOffset += count;
    vtOffset += count;
  } else {
    const R = 0.58 * headScale;
    const rings = [
      { y: -0.50 * headSize, r: 0.70 * R },
      { y: -0.43 * headSize, r: 0.94 * R },
      { y: -0.26 * headSize, r: 1.00 * R },
      { y: 0.26 * headSize, r: 1.00 * R },
      { y: 0.43 * headSize, r: 0.94 * R },
      { y: 0.50 * headSize, r: 0.70 * R },
    ];
    const SEG = 24;
    const ringVerts = [];
    for (let ri = 0; ri < rings.length; ri++) {
      const row = [];
      for (let s = 0; s <= SEG; s++) {
        const theta = (s / SEG) * Math.PI * 2;
        const x = rings[ri].r * Math.sin(theta);
        const z = -rings[ri].r * Math.cos(theta);
        const y = headCenterY + rings[ri].y;
        objLines.push(`v ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)}`);
        row.push({ idx: vOffset++, x, y, z });
      }
      ringVerts.push(row);
    }
    objLines.push(`v 0.0000 ${(headCenterY - 0.50 * headSize).toFixed(4)} 0.0000`);
    const botPole = vOffset++;
    objLines.push(`v 0.0000 ${(headCenterY + 0.50 * headSize).toFixed(4)} 0.0000`);
    const topPole = vOffset++;

    const headTris = [];
    const emitHeadTri = (va, vb, vc, isSideFront) => {
      const frontQuad =
        isSideFront &&
        va.z < -0.22 * R &&
        vb.z < -0.22 * R &&
        vc.z < -0.22 * R &&
        Math.abs(va.x) < 0.85 * R &&
        Math.abs(vb.x) < 0.85 * R &&
        Math.abs(vc.x) < 0.85 * R;

      const uvs = [va, vb, vc].map((p) => {
        if (!frontQuad) return [0.02, 0.02];
        const u = Math.max(0.02, Math.min(0.98, 0.5 - p.x / (1.58 * R)));
        const v = Math.max(0.02, Math.min(0.98, 0.5 + (p.y - headCenterY) / (0.94 * headSize)));
        return [u, v];
      });
      headTris.push({ idx: [va.idx, vb.idx, vc.idx], uvs });
    };

    for (let ri = 0; ri < rings.length - 1; ri++) {
      for (let s = 0; s < SEG; s++) {
        const a = ringVerts[ri][s];
        const b = ringVerts[ri][s + 1];
        const c = ringVerts[ri + 1][s + 1];
        const d = ringVerts[ri + 1][s];
        const isFacialBand = ri >= 1 && ri <= 3;
        emitHeadTri(a, d, c, isFacialBand);
        emitHeadTri(a, c, b, isFacialBand);
      }
    }
    for (let s = 0; s < SEG; s++) {
      emitHeadTri({ idx: botPole, z: 0, x: 0, y: 0 }, ringVerts[0][s], ringVerts[0][s + 1], false);
      emitHeadTri({ idx: topPole, z: 0, x: 0, y: 0 }, ringVerts[rings.length - 1][s + 1], ringVerts[rings.length - 1][s], false);
    }

    for (const tri of headTris) {
      for (const [u, v] of tri.uvs) {
        objLines.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`);
      }
    }
    objLines.push('usemtl HeadMtl');
    for (const tri of headTris) {
      objLines.push(`f ${tri.idx[0]}/${vtOffset} ${tri.idx[1]}/${vtOffset + 1} ${tri.idx[2]}/${vtOffset + 2}`);
      vtOffset += 3;
    }
  }

  for (const part of boxParts) {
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

  const safePrefix = (username || 'RobloxAvatar').replace(/[^A-Za-z0-9_-]/g, '_');
  const textures = [
    { name: `${safePrefix}_Head.png`, image: faceImage, previewUrl: faceUrl },
    { name: `${safePrefix}_Torso.png`, image: torsoSheet.image, previewUrl: torsoSheet.url },
    { name: `${safePrefix}_Arms.png`, image: armsSheet.image, previewUrl: armsSheet.url },
    { name: `${safePrefix}_Legs.png`, image: legsSheet.image, previewUrl: legsSheet.url },
  ];

  const mtlLines = [
    'newmtl HeadMtl',
    'Kd 1 1 1',
    `map_Kd ${safePrefix}_Head.png`,
    'newmtl TorsoMtl',
    'Kd 1 1 1',
    `map_Kd ${safePrefix}_Torso.png`,
    'newmtl ArmsMtl',
    'Kd 1 1 1',
    `map_Kd ${safePrefix}_Arms.png`,
    'newmtl LegsMtl',
    'Kd 1 1 1',
    `map_Kd ${safePrefix}_Legs.png`,
  ];

  // Exact Roblox attachment world anchors (native -Z-facing space)
  const attachmentAnchors = {
    HatAttachment: [0, headCenterY + headSize * 0.5, 0],
    HairAttachment: [0, headCenterY + headSize * 0.5, 0],
    FaceFrontAttachment: [0, headCenterY, -headSize * 0.48],
    FaceCenterAttachment: [0, headCenterY, 0],
    NeckAttachment: [0, torsoTopY, 0],
    BodyFrontAttachment: [0, upperTorsoCenterY, -depth * 0.5],
    BodyBackAttachment: [0, upperTorsoCenterY, depth * 0.5],
    LeftCollarAttachment: [-(torsoW * 0.42), torsoTopY, 0],
    RightCollarAttachment: [torsoW * 0.42, torsoTopY, 0],
    LeftShoulderAttachment: [-(torsoW * 0.5 + armW * 0.5), torsoTopY - 0.15, 0],
    RightShoulderAttachment: [torsoW * 0.5 + armW * 0.5, torsoTopY - 0.15, 0],
    WaistCenterAttachment: [0, lowerTorsoCenterY, 0],
    WaistFrontAttachment: [0, lowerTorsoCenterY, -depth * 0.5],
    WaistBackAttachment: [0, lowerTorsoCenterY, depth * 0.5],
  };

  const resolveAccessoryAnchor = (acc) => {
    if (acc.attachName && attachmentAnchors[acc.attachName]) {
      return { key: acc.attachName, pos: attachmentAnchors[acc.attachName] };
    }
    const tn = acc.assetTypeName || '';
    if (/Back/i.test(tn)) return { key: 'BodyBackAttachment', pos: attachmentAnchors.BodyBackAttachment };
    if (/Front/i.test(tn)) return { key: 'BodyFrontAttachment', pos: attachmentAnchors.BodyFrontAttachment };
    if (/Neck/i.test(tn)) return { key: 'NeckAttachment', pos: attachmentAnchors.NeckAttachment };
    if (/Waist/i.test(tn)) return { key: 'WaistCenterAttachment', pos: attachmentAnchors.WaistCenterAttachment };
    if (/Shoulder/i.test(tn)) return { key: 'RightShoulderAttachment', pos: attachmentAnchors.RightShoulderAttachment };
    if (/Face/i.test(tn)) return { key: 'FaceFrontAttachment', pos: attachmentAnchors.FaceFrontAttachment };
    return { key: 'HatAttachment', pos: attachmentAnchors.HatAttachment };
  };

  // Append any fetched classic 3D Accessories (Handle1..HandleN)
  accessories.forEach((acc, idx) => {
    const handleName = `Handle${idx + 1}`;
    const matName = `${handleName}Mtl`;
    const texName = `${safePrefix}_Acc${idx + 1}.png`;
    const resolved = resolveAccessoryAnchor(acc);
    const isHeadAcc = /Hat|Hair|Face/i.test(resolved.key);
    const scaleMult = isHeadAcc ? headScale : 1.0;

    const ax = resolved.pos[0] - (acc.attachPoint?.x || 0) * scaleMult;
    const ay = resolved.pos[1] - (acc.attachPoint?.y || 0) * scaleMult;
    const az = resolved.pos[2] - (acc.attachPoint?.z || 0) * scaleMult;
    const [sx, sy, sz] = acc.meshScale || [1, 1, 1];
    const { positions, uvs } = acc.meshData;
    const vertCount = Math.floor(positions.length / 3);
    if (vertCount < 3) return;

    objLines.push(`g ${handleName}`);
    for (let i = 0; i < vertCount; i++) {
      const vx = positions[i * 3 + 0] * sx * scaleMult + ax;
      const vy = positions[i * 3 + 1] * sy * scaleMult + ay;
      const vz = positions[i * 3 + 2] * sz * scaleMult + az;
      objLines.push(`v ${vx.toFixed(4)} ${vy.toFixed(4)} ${vz.toFixed(4)}`);
      const u = uvs[i * 2 + 0] ?? 0.5;
      const v = uvs[i * 2 + 1] ?? 0.5;
      objLines.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`);
    }
    objLines.push(`usemtl ${matName}`);
    for (let i = 0; i + 2 < vertCount; i += 3) {
      const a = vOffset + i;
      const b = vOffset + i + 1;
      const c = vOffset + i + 2;
      const ta = vtOffset + i;
      const tb = vtOffset + i + 1;
      const tc = vtOffset + i + 2;
      objLines.push(`f ${a}/${ta} ${b}/${tb} ${c}/${tc}`);
    }
    vOffset += vertCount;
    vtOffset += vertCount;

    mtlLines.push(`newmtl ${matName}`, 'Kd 1 1 1');
    if (acc.tex?.image) {
      mtlLines.push(`map_Kd ${texName}`);
      textures.push({ name: texName, image: acc.tex.image, previewUrl: acc.tex.url });
    }
  });

  return {
    name: detail?.name || username || 'RobloxAvatar',
    source: 'live-roblox-profile',
    rigType: isR6 ? 'R6' : 'R15',
    objText: objLines.join('\n'),
    mtlText: mtlLines.join('\n'),
    textures,
    detail,
    avatar: avatarProfile,
    liveParams: { username, avatarProfile, detail, liveAssets },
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
    rigType: options.rigType || 'auto',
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
    const skel = createHierarchicalSkeleton(rigResult.boneWorldPositions, rigResult.rigMode, rigResult.boneDefs);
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
    const skel = createHierarchicalSkeleton(rigResult.boneWorldPositions, rigResult.rigMode, rigResult.boneDefs);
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
    boneDefs: rigResult.boneDefs || BONE_DEFS,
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

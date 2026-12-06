// Direct CORS-enabled Roblox API client for static GitHub Pages & client-side builds.
// Resolves any Roblox username/ID, fetches live Avatar v2 (colors, scales, R15/R6, assets),
// worn classic Shirt/Pants/T-Shirt/Face textures, classic Heads, and XML + RBXM accessories (.mesh v1..v4).

const RO_USERS = 'https://users.roproxy.com';
const RO_AVATAR = 'https://avatar.roproxy.com';
const RO_THUMBS = 'https://thumbnails.roproxy.com';
const RO_ASSETS = 'https://assetdelivery.roproxy.com';
const RO_CATALOG = 'https://catalog.roproxy.com';
const RO_GROUPS = 'https://groups.roproxy.com';
const RO_GAMES = 'https://games.roproxy.com';

const CACHE_PREFIX = 'ae_uid_cache_v1_';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJsonWithRetry(url, options = {}, retries = 1) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, options);
    if (res.status === 429 && attempt < retries) {
      await sleep(1400);
      continue;
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = null;
    }
    if (!res.ok) {
      const msg = json?.errors?.[0]?.message || json?.message || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return json;
  }
}

export function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve({ image: img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode asset image'));
    };
    img.src = url;
  });
}

function extractAssetIdFromStr(str) {
  if (!str) return null;
  const m = String(str).match(/(?:id=|rbxassetid:\/\/)(\d+)/i);
  if (m) return m[1];
  const digits = String(str).trim().match(/^\d+$/);
  return digits ? digits[0] : null;
}

// ---------- RBXM Binary Decoder (<roblox! + LZ4 Block) ----------

function lz4DecompressBlock(src, ulen) {
  const out = new Uint8Array(ulen);
  let i = 0;
  let o = 0;
  const n = src.length;
  while (i < n && o < ulen) {
    const token = src[i++];
    let lit = token >>> 4;
    if (lit === 15) {
      while (i < n) {
        const b = src[i++];
        lit += b;
        if (b !== 255) break;
      }
    }
    for (let k = 0; k < lit && i < n && o < ulen; k++) {
      out[o++] = src[i++];
    }
    if (i >= n || o >= ulen) break;
    const off = src[i] | (src[i + 1] << 8);
    i += 2;
    if (off === 0) break;
    let mlen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      while (i < n) {
        const b = src[i++];
        mlen += b;
        if (b !== 255) break;
      }
    }
    let ref = o - off;
    for (let k = 0; k < mlen && o < ulen; k++) {
      out[o++] = out[ref++];
    }
  }
  return out;
}

function readRblxFloat32(dv, offset) {
  const u = dv.getUint32(offset, false); // big-endian
  const ieee = ((u >>> 1) | ((u & 1) << 31)) >>> 0;
  const buf = new ArrayBuffer(4);
  const tmp = new DataView(buf);
  tmp.setUint32(0, ieee, true);
  return tmp.getFloat32(0, true);
}

/**
 * Parses binary RBXM (<roblox!) chunks (INST + PROP) to extract
 * SpecialMesh/MeshPart MeshId, TextureId, Scale, and Attachment/AttachmentPoint transforms.
 */
export function parseRbxmBinary(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 32) return null;
  const magic = new TextDecoder().decode(bytes.subarray(0, 8));
  if (magic !== '<roblox!') return null;

  const dv = new DataView(arrayBuffer);
  const numTypes = dv.getUint32(16, true);
  const types = new Map(); // tid -> { className, count, props: {} }

  let pos = 32;
  while (pos + 16 <= bytes.length) {
    const cname = new TextDecoder().decode(bytes.subarray(pos, pos + 4)).replace(/\0+$/, '');
    const clen = dv.getUint32(pos + 4, true);
    const ulen = dv.getUint32(pos + 8, true);
    pos += 16;

    const payloadLen = clen === 0 ? ulen : clen;
    if (pos + payloadLen > bytes.length) break;
    const raw = bytes.subarray(pos, pos + payloadLen);
    pos += payloadLen;

    if (cname === 'END') break;
    if (clen > 0 && raw.length >= 4 && raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd) {
      // Zstd compressed chunk not supported in pure minimal decoder
      continue;
    }

    const chunk = clen === 0 ? raw : lz4DecompressBlock(raw, ulen);
    const cdv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);

    if (cname === 'INST' && chunk.length >= 13) {
      const tid = cdv.getUint32(0, true);
      const nlen = cdv.getUint32(4, true);
      if (8 + nlen + 5 <= chunk.length) {
        const className = new TextDecoder().decode(chunk.subarray(8, 8 + nlen));
        const count = cdv.getUint32(9 + nlen, true);
        if (types.size <= numTypes + 10) {
          types.set(tid, { className, count, props: {} });
        }
      }
    } else if (cname === 'PROP' && chunk.length >= 10) {
      const tid = cdv.getUint32(0, true);
      const nlen = cdv.getUint32(4, true);
      const entry = types.get(tid);
      if (!entry || 9 + nlen > chunk.length) continue;
      const pname = new TextDecoder().decode(chunk.subarray(8, 8 + nlen));
      const ptype = chunk[8 + nlen];
      const val = chunk.subarray(9 + nlen);
      const vdv = new DataView(val.buffer, val.byteOffset, val.byteLength);
      const n = entry.count;

      if (ptype === 1) {
        // String array
        const arr = [];
        let p = 0;
        for (let i = 0; i < n && p + 4 <= val.length; i++) {
          const sl = vdv.getUint32(p, true);
          p += 4;
          const s = p + sl <= val.length ? new TextDecoder().decode(val.subarray(p, p + sl)) : '';
          p += sl;
          arr.push(s);
        }
        entry.props[pname] = arr;
      } else if (ptype === 14 && val.length >= n * 12) {
        // Vector3 transposed stream
        const arr = [];
        for (let i = 0; i < n; i++) {
          arr.push([
            readRblxFloat32(vdv, i * 4),
            readRblxFloat32(vdv, n * 4 + i * 4),
            readRblxFloat32(vdv, n * 8 + i * 4),
          ]);
        }
        entry.props[pname] = arr;
      } else if (ptype === 16 && val.length >= n) {
        // CFrame orientations followed by transposed X,Y,Z
        let p = 0;
        for (let i = 0; i < n && p < val.length; i++) {
          const rotId = val[p++];
          if (rotId === 0) p += 36;
        }
        if (p + n * 12 <= val.length) {
          const arr = [];
          for (let i = 0; i < n; i++) {
            arr.push({
              x: readRblxFloat32(vdv, p + i * 4),
              y: readRblxFloat32(vdv, p + n * 4 + i * 4),
              z: readRblxFloat32(vdv, p + n * 8 + i * 4),
            });
          }
          entry.props[pname] = arr;
        }
      }
    }
  }

  let meshId = null;
  let texId = null;
  let scale = [1, 1, 1];
  let attachName = null;
  let attachPoint = null;

  for (const entry of types.values()) {
    if (entry.className === 'SpecialMesh' || entry.className === 'FileMesh' || entry.className === 'MeshPart') {
      const mStr = entry.props.MeshId?.[0] || entry.props.MeshID?.[0];
      const tStr = entry.props.TextureId?.[0] || entry.props.TextureID?.[0];
      if (mStr && !meshId) meshId = extractAssetIdFromStr(mStr);
      if (tStr && !texId) texId = extractAssetIdFromStr(tStr);
      if (entry.props.Scale?.[0]) scale = entry.props.Scale[0];
    } else if (entry.className === 'Attachment') {
      const names = entry.props.Name || [];
      const cfs = entry.props.CFrame || [];
      for (let i = 0; i < names.length; i++) {
        if (/Attachment$/i.test(names[i]) && !/RigAttachment$/i.test(names[i])) {
          attachName = names[i];
          if (cfs[i]) attachPoint = cfs[i];
          break;
        }
      }
    } else if (entry.className === 'Accessory' && !attachPoint) {
      if (entry.props.AttachmentPoint?.[0]) {
        attachPoint = entry.props.AttachmentPoint[0];
      }
    }
  }

  return { meshId, texId, scale, attachName, attachPoint };
}

// ---------- XML Asset Helpers ----------

function parseXmlTextTag(doc, tagNames, propName) {
  for (const tag of tagNames) {
    const els = doc.getElementsByTagName(tag);
    for (const el of els) {
      if (el.getAttribute('name') === propName) {
        const urlEl = el.getElementsByTagName('url')[0];
        if (urlEl && urlEl.textContent) return urlEl.textContent.trim();
        if (el.textContent) return el.textContent.trim();
      }
    }
  }
  return null;
}

function parseVector3Tag(parentEl, propName, fallback = [1, 1, 1]) {
  if (!parentEl) return fallback;
  const vecs = parentEl.getElementsByTagName('Vector3');
  for (const el of vecs) {
    if (el.getAttribute('name') === propName) {
      const x = parseFloat(el.getElementsByTagName('X')[0]?.textContent);
      const y = parseFloat(el.getElementsByTagName('Y')[0]?.textContent);
      const z = parseFloat(el.getElementsByTagName('Z')[0]?.textContent);
      if ([x, y, z].every(Number.isFinite)) return [x, y, z];
    }
  }
  return fallback;
}

function parseCFrameTag(parentEl, propName) {
  if (!parentEl) return null;
  const cfs = parentEl.getElementsByTagName('CoordinateFrame');
  for (const el of cfs) {
    if (el.getAttribute('name') === propName) {
      const getNum = (t, def) => {
        const v = parseFloat(el.getElementsByTagName(t)[0]?.textContent);
        return Number.isFinite(v) ? v : def;
      };
      return {
        x: getNum('X', 0),
        y: getNum('Y', 0),
        z: getNum('Z', 0),
      };
    }
  }
  return null;
}

// ---------- Roblox .mesh Decoder (v1.00, v1.01, v2.00, v3.00, v4.00, v4.01) ----------

export function parseRobloxMeshBinary(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const headerProbe = new TextDecoder().decode(bytes.subarray(0, Math.min(64, bytes.length)));
  const nlIdx = headerProbe.indexOf('\n');
  if (nlIdx < 0) return null;
  const versionLine = headerProbe.slice(0, nlIdx).trim();

  if (versionLine.startsWith('version 1.')) {
    const text = new TextDecoder().decode(bytes);
    const lines = text.split(/\r?\n/);
    const faceCount = parseInt((lines[1] || '0').trim(), 10);
    const body = lines.slice(2).join('');
    const numMatches = body.match(/\[[^\]]+\]/g);
    if (!numMatches || numMatches.length < 3 || !faceCount) return null;

    const scaleFix = versionLine === 'version 1.00' ? 0.5 : 1.0;
    const positions = [];
    const normals = [];
    const uvs = [];
    const totalTriplets = Math.min(faceCount * 3, Math.floor(numMatches.length / 3));

    for (let i = 0; i < totalTriplets; i++) {
      const p = numMatches[i * 3].slice(1, -1).split(',').map(Number);
      const n = numMatches[i * 3 + 1].slice(1, -1).split(',').map(Number);
      const t = numMatches[i * 3 + 2].slice(1, -1).split(',').map(Number);
      positions.push(p[0] * scaleFix, p[1] * scaleFix, p[2] * scaleFix);
      normals.push(n[0] || 0, n[1] || 1, n[2] || 0);
      uvs.push(t[0] || 0, 1.0 - (t[1] || 0));
    }

    return { positions, normals, uvs };
  }

  if (versionLine.startsWith('version 2.') || versionLine.startsWith('version 3.')) {
    const dataOffset = nlIdx + 1;
    const dv = new DataView(arrayBuffer, dataOffset);
    const headerSize = dv.getUint16(0, true);
    const vertexSize = dv.getUint8(2);
    const faceSize = dv.getUint8(3);
    const numVerts = versionLine.startsWith('version 2.')
      ? dv.getUint32(4, true)
      : dv.getUint32(8, true);
    const numFaces = versionLine.startsWith('version 2.')
      ? dv.getUint32(8, true)
      : dv.getUint32(12, true);

    if (numVerts <= 0 || numFaces <= 0 || vertexSize < 36 || faceSize < 12) return null;
    const vertBase = dataOffset + headerSize;
    const faceBase = vertBase + numVerts * vertexSize;
    if (faceBase + numFaces * faceSize > arrayBuffer.byteLength) return null;

    const fullDv = new DataView(arrayBuffer);
    const rawPos = [];
    const rawNorm = [];
    const rawUv = [];
    for (let v = 0; v < numVerts; v++) {
      const off = vertBase + v * vertexSize;
      rawPos.push([
        fullDv.getFloat32(off + 0, true),
        fullDv.getFloat32(off + 4, true),
        fullDv.getFloat32(off + 8, true),
      ]);
      rawNorm.push([
        fullDv.getFloat32(off + 12, true),
        fullDv.getFloat32(off + 16, true),
        fullDv.getFloat32(off + 20, true),
      ]);
      rawUv.push([
        fullDv.getFloat32(off + 24, true),
        1.0 - fullDv.getFloat32(off + 28, true),
      ]);
    }

    const positions = [];
    const normals = [];
    const uvs = [];
    for (let f = 0; f < numFaces; f++) {
      const fOff = faceBase + f * faceSize;
      const a = fullDv.getUint32(fOff + 0, true);
      const b = fullDv.getUint32(fOff + 4, true);
      const c = fullDv.getUint32(fOff + 8, true);
      if (a >= numVerts || b >= numVerts || c >= numVerts) continue;
      for (const idx of [a, b, c]) {
        positions.push(rawPos[idx][0], rawPos[idx][1], rawPos[idx][2]);
        normals.push(rawNorm[idx][0], rawNorm[idx][1], rawNorm[idx][2]);
        uvs.push(rawUv[idx][0], rawUv[idx][1]);
      }
    }

    return { positions, normals, uvs };
  }

  if (versionLine.startsWith('version 4.')) {
    const dataOffset = nlIdx + 1;
    if (dataOffset + 24 > arrayBuffer.byteLength) return null;
    const dv = new DataView(arrayBuffer, dataOffset);
    const headerSize = dv.getUint16(0, true);
    const numVerts = dv.getUint32(4, true);
    const numFaces = dv.getUint32(8, true);
    const numLODs = dv.getUint16(12, true);
    const numBones = dv.getUint16(14, true);
    const szBoneNames = dv.getUint32(16, true);
    const numSubsets = dv.getUint16(20, true);

    const vertexSize = 40;
    const envelopeSize = numBones > 0 ? 8 : 0;
    const vertBase = dataOffset + headerSize;
    const faceBase = vertBase + numVerts * (vertexSize + envelopeSize);
    if (numVerts <= 0 || numFaces <= 0 || faceBase + numFaces * 12 > arrayBuffer.byteLength) {
      return null;
    }

    const fullDv = new DataView(arrayBuffer);
    const rawPos = [];
    const rawNorm = [];
    const rawUv = [];
    for (let v = 0; v < numVerts; v++) {
      const off = vertBase + v * vertexSize;
      rawPos.push([
        fullDv.getFloat32(off + 0, true),
        fullDv.getFloat32(off + 4, true),
        fullDv.getFloat32(off + 8, true),
      ]);
      rawNorm.push([
        fullDv.getFloat32(off + 12, true),
        fullDv.getFloat32(off + 16, true),
        fullDv.getFloat32(off + 20, true),
      ]);
      rawUv.push([
        fullDv.getFloat32(off + 24, true),
        1.0 - fullDv.getFloat32(off + 28, true),
      ]);
    }

    // Read LOD 0 face count if LOD offsets exist
    let lod0Faces = numFaces;
    const lodBase = faceBase + numFaces * 12;
    if (numLODs >= 2 && lodBase + 8 <= arrayBuffer.byteLength) {
      const end0 = fullDv.getUint32(lodBase + 4, true);
      if (end0 > 0 && end0 <= numFaces) lod0Faces = end0;
    }
    void szBoneNames;
    void numSubsets;

    const positions = [];
    const normals = [];
    const uvs = [];
    for (let f = 0; f < lod0Faces; f++) {
      const fOff = faceBase + f * 12;
      const a = fullDv.getUint32(fOff + 0, true);
      const b = fullDv.getUint32(fOff + 4, true);
      const c = fullDv.getUint32(fOff + 8, true);
      if (a >= numVerts || b >= numVerts || c >= numVerts) continue;
      for (const idx of [a, b, c]) {
        positions.push(rawPos[idx][0], rawPos[idx][1], rawPos[idx][2]);
        normals.push(rawNorm[idx][0], rawNorm[idx][1], rawNorm[idx][2]);
        uvs.push(rawUv[idx][0], rawUv[idx][1]);
      }
    }

    return { positions, normals, uvs };
  }

  return null;
}

// ---------- Asset Delivery Helpers ----------

async function fetchAssetBuffer(assetId) {
  const res = await fetch(`${RO_ASSETS}/v1/asset/?id=${encodeURIComponent(assetId)}`);
  if (!res.ok) return null;
  return res.arrayBuffer();
}

async function fetchAssetImage(assetId) {
  const res = await fetch(`${RO_ASSETS}/v1/asset/?id=${encodeURIComponent(assetId)}`);
  if (!res.ok) return null;
  const blob = await res.blob();
  if (blob.size < 64) return null;
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const isPng = head[0] === 0x89 && head[1] === 0x50;
  const isJpg = head[0] === 0xff && head[1] === 0xd8;
  const isWebp = head[0] === 0x52 && head[1] === 0x49;
  if (!isPng && !isJpg && !isWebp) return null;
  return loadImageFromBlob(blob);
}

async function fetchTemplateTexture(assetId, propNames) {
  try {
    const buf = await fetchAssetBuffer(assetId);
    if (!buf) return null;
    const head = new TextDecoder().decode(new Uint8Array(buf).subarray(0, 16));
    if (head.startsWith('<roblox!')) return null;
    const xmlText = new TextDecoder().decode(buf);
    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    for (const prop of propNames) {
      const val = parseXmlTextTag(doc, ['Content'], prop);
      const texId = extractAssetIdFromStr(val);
      if (texId) {
        const img = await fetchAssetImage(texId);
        if (img) return img;
      }
    }
  } catch (_) {}
  return null;
}

function parseAccessoryFromXml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  const accEl = doc.getElementsByTagName('Item')[0];
  if (!accEl) return null;

  const meshIdStr = parseXmlTextTag(doc, ['Content'], 'MeshId');
  const texIdStr = parseXmlTextTag(doc, ['Content'], 'TextureId');
  const meshId = extractAssetIdFromStr(meshIdStr);
  if (!meshId) return null;

  let scale = [1, 1, 1];
  let attachName = null;
  let attachPoint = null;

  const items = doc.getElementsByTagName('Item');
  for (const item of items) {
    const cls = item.getAttribute('class');
    if ((cls === 'SpecialMesh' || cls === 'FileMesh') && scale[0] === 1) {
      scale = parseVector3Tag(item, 'Scale', [1, 1, 1]);
    } else if (cls === 'Attachment' && !attachName) {
      const nameEls = item.getElementsByTagName('string');
      let foundName = '';
      for (const s of nameEls) {
        if (s.getAttribute('name') === 'Name') foundName = s.textContent.trim();
      }
      if (/Attachment$/i.test(foundName)) {
        attachName = foundName;
        attachPoint = parseCFrameTag(item, 'CFrame');
      }
    }
  }

  if (!attachPoint) {
    attachPoint = parseCFrameTag(accEl, 'AttachmentPoint') || { x: 0, y: 0, z: 0 };
  }

  return {
    meshId,
    texId: extractAssetIdFromStr(texIdStr),
    scale,
    attachName,
    attachPoint,
  };
}

async function fetchClassicAccessory(asset) {
  try {
    const buf = await fetchAssetBuffer(asset.id);
    if (!buf) return null;
    const head = new TextDecoder().decode(new Uint8Array(buf).subarray(0, 16));

    const parsed = head.startsWith('<roblox!')
      ? parseRbxmBinary(buf)
      : parseAccessoryFromXml(new TextDecoder().decode(buf));

    if (!parsed || !parsed.meshId) return null;

    const meshBuf = await fetchAssetBuffer(parsed.meshId);
    if (!meshBuf) return null;
    const meshData = parseRobloxMeshBinary(meshBuf);
    if (!meshData || meshData.positions.length === 0) return null;

    const tex = parsed.texId ? await fetchAssetImage(parsed.texId) : null;

    return {
      id: asset.id,
      name: asset.name || `Accessory_${asset.id}`,
      assetTypeName: asset.assetType?.name || '',
      attachName: parsed.attachName,
      attachPoint: parsed.attachPoint || { x: 0, y: 0, z: 0 },
      meshScale: parsed.scale || [1, 1, 1],
      meshData,
      tex,
    };
  } catch (_) {
    return null;
  }
}

async function fetchCustomHeadMesh(headAsset) {
  if (!headAsset) return null;
  try {
    const buf = await fetchAssetBuffer(headAsset.id);
    if (!buf) return null;
    const head = new TextDecoder().decode(new Uint8Array(buf).subarray(0, 16));
    const parsed = head.startsWith('<roblox!')
      ? parseRbxmBinary(buf)
      : parseAccessoryFromXml(new TextDecoder().decode(buf));

    if (!parsed || !parsed.meshId) return null;
    const meshBuf = await fetchAssetBuffer(parsed.meshId);
    if (!meshBuf) return null;
    const meshData = parseRobloxMeshBinary(meshBuf);
    if (!meshData || meshData.positions.length === 0) return null;

    return {
      name: headAsset.name || 'CustomHead',
      scale: parsed.scale || [1, 1, 1],
      meshData,
    };
  } catch (_) {
    return null;
  }
}

// ---------- Public Exports ----------

export async function resolveUserIdDirect(usernameOrId) {
  const clean = String(usernameOrId || '').trim();
  if (!clean) throw new Error('Please enter a Roblox username or User ID.');

  if (/^\d+$/.test(clean)) {
    return Number(clean);
  }

  const cacheKey = CACHE_PREFIX + clean.toLowerCase();
  try {
    const cached = sessionStorage.getItem(cacheKey);
    if (cached && /^\d+$/.test(cached)) return Number(cached);
  } catch (_) {}

  try {
    const data = await fetchJsonWithRetry(
      `${RO_USERS}/v1/usernames/users`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usernames: [clean], excludeBannedUsers: false }),
      },
      1
    );
    if (data?.data?.length > 0) {
      const uid = data.data[0].id;
      try { sessionStorage.setItem(cacheKey, String(uid)); } catch (_) {}
      return uid;
    }
  } catch (_) {}

  const searchData = await fetchJsonWithRetry(
    `${RO_USERS}/v1/users/search?keyword=${encodeURIComponent(clean)}&limit=10`,
    {},
    1
  );
  const rows = searchData?.data || [];
  const exact = rows.find((u) => u.name.toLowerCase() === clean.toLowerCase());
  const match = exact || rows[0];
  if (!match) {
    throw new Error(`Roblox user "${clean}" was not found.`);
  }
  try { sessionStorage.setItem(cacheKey, String(match.id)); } catch (_) {}
  return match.id;
}

export async function fetchLiveUserBundleDirect(usernameOrId) {
  const uid = await resolveUserIdDirect(usernameOrId);

  const [detail, avatarV2, thumbRes] = await Promise.all([
    fetchJsonWithRetry(`${RO_USERS}/v1/users/${uid}`),
    fetchJsonWithRetry(`${RO_AVATAR}/v2/avatar/users/${uid}/avatar`).catch(() =>
      fetchJsonWithRetry(`${RO_AVATAR}/v1/users/${uid}/avatar`)
    ),
    fetchJsonWithRetry(`${RO_THUMBS}/v1/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          requestId: `${uid}::Avatar:352x352:png:regular`,
          type: 'Avatar',
          targetId: uid,
          token: '',
          format: 'Png',
          size: '352x352',
        },
      ]),
    }).catch(() => null),
  ]);

  if (thumbRes?.data?.[0]?.imageUrl) {
    detail.imageUrl = thumbRes.data[0].imageUrl;
  }

  const assets = Array.isArray(avatarV2?.assets) ? avatarV2.assets : [];
  const shirtAsset = assets.find((a) => a.assetType?.id === 11 || a.assetType?.name === 'Shirt');
  const pantsAsset = assets.find((a) => a.assetType?.id === 12 || a.assetType?.name === 'Pants');
  const tshirtAsset = assets.find((a) => a.assetType?.id === 2 || a.assetType?.name === 'TShirt');
  const faceAsset = assets.find((a) => a.assetType?.id === 18 || a.assetType?.name === 'Face');
  const headAsset =
    assets.find((a) => a.assetType?.id === 17 || a.assetType?.name === 'Head') ||
    assets.find((a) => a.assetType?.id === 79 || a.assetType?.name === 'DynamicHead');

  const accessoryTypes = new Set([8, 41, 42, 43, 44, 45, 46, 47]);
  const accAssets = assets.filter((a) => accessoryTypes.has(a.assetType?.id)).slice(0, 10);

  const [shirtTex, pantsTex, tshirtTex, faceTex, headMesh, ...accResults] = await Promise.all([
    shirtAsset ? fetchTemplateTexture(shirtAsset.id, ['ShirtTemplate']) : Promise.resolve(null),
    pantsAsset ? fetchTemplateTexture(pantsAsset.id, ['PantsTemplate']) : Promise.resolve(null),
    tshirtAsset ? fetchTemplateTexture(tshirtAsset.id, ['Graphic']) : Promise.resolve(null),
    faceAsset ? fetchTemplateTexture(faceAsset.id, ['Texture']) : Promise.resolve(null),
    headAsset ? fetchCustomHeadMesh(headAsset) : Promise.resolve(null),
    ...accAssets.map((a) => fetchClassicAccessory(a)),
  ]);

  const accessories = accResults.filter(Boolean);

  return {
    uid,
    detail,
    avatar: avatarV2,
    shirtTex,
    pantsTex,
    tshirtTex,
    faceTex,
    headMesh,
    accessories,
  };
}

export async function fetchGroupDirect(gid) {
  const id = parseInt(gid, 10);
  if (!id) throw new Error('Invalid Group ID');
  const [group, thumb] = await Promise.all([
    fetchJsonWithRetry(`${RO_GROUPS}/v1/groups/${id}`),
    fetchJsonWithRetry(`${RO_THUMBS}/v1/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          requestId: `${id}:undefined:GroupIcon:150x150:webp:regular`,
          type: 'GroupIcon',
          targetId: id,
          format: 'webp',
          size: '150x150',
        },
      ]),
    }).catch(() => null),
  ]);
  if (thumb?.data?.[0]?.imageUrl) group.groupIcon = thumb.data[0].imageUrl;
  return group;
}

export async function fetchGameDirect(univId) {
  const id = parseInt(univId, 10);
  if (!id) throw new Error('Invalid Universe ID');
  const [gameRes, thumb] = await Promise.all([
    fetchJsonWithRetry(`${RO_GAMES}/v1/games?universeIds=${id}`),
    fetchJsonWithRetry(`${RO_THUMBS}/v1/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          requestId: `${id}::GameIcon:150x150:webp:regular`,
          type: 'GameIcon',
          targetId: id,
          format: 'webp',
          size: '150x150',
        },
      ]),
    }).catch(() => null),
  ]);
  const game = gameRes?.data?.[0];
  if (!game) throw new Error('Game not found');
  if (thumb?.data?.[0]?.imageUrl) game.gameIcon = thumb.data[0].imageUrl;
  return game;
}

export async function fetchItemDirect(itemId) {
  const id = parseInt(itemId, 10);
  if (!id) throw new Error('Invalid Item ID');
  const [item, thumb] = await Promise.all([
    fetchJsonWithRetry(`${RO_CATALOG}/v1/catalog/items/${id}/details?itemType=Asset`),
    fetchJsonWithRetry(`${RO_THUMBS}/v1/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          requestId: `${id}::Asset:420x420:png:regular`,
          type: 'Asset',
          targetId: id,
          token: '',
          format: 'Png',
          size: '420x420',
        },
      ]),
    }).catch(() => null),
  ]);
  return {
    id: item.id,
    imageUrl: thumb?.data?.[0]?.imageUrl || null,
    item_name: item.name,
    item_about: item.description,
    price: item.price,
    creator: {
      creator_id: item.creatorTargetId,
      creator_type: item.creatorType,
      creator_name: item.creatorName,
    },
  };
}

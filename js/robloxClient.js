// Direct CORS-enabled Roblox API client for static GitHub Pages & client-side builds.
// Resolves any Roblox username/ID, fetches live Avatar v2 (colors, scales, R15/R6, assets),
// worn classic Shirt/Pants/T-Shirt/Face textures, and classic accessory .mesh + textures.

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

/**
 * Decodes Roblox ASCII (version 1.00 / 1.01) or binary (version 2.00 / 3.00) .mesh files
 * into flat vertex/normal/uv/index arrays.
 */
function parseRobloxMeshBinary(arrayBuffer) {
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
      // Roblox mesh v1 UV V is inverted relative to OBJ (1 - v)
      uvs.push(t[0] || 0, 1.0 - (t[1] || 0));
    }

    return { positions, normals, uvs, indices: null };
  }

  if (versionLine.startsWith('version 2.') || versionLine.startsWith('version 3.')) {
    const dataOffset = nlIdx + 1;
    const dv = new DataView(arrayBuffer, dataOffset);
    const headerSize = dv.getUint16(0, true);
    const vertexSize = dv.getUint8(2);
    const faceSize = dv.getUint8(3);
    let numVerts = 0;
    let numFaces = 0;

    if (versionLine.startsWith('version 2.')) {
      numVerts = dv.getUint32(4, true);
      numFaces = dv.getUint32(8, true);
    } else {
      // v3 has sizeof_LOD (2) + numLODs (2) at bytes 4..7
      numVerts = dv.getUint32(8, true);
      numFaces = dv.getUint32(12, true);
    }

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

    return { positions, normals, uvs, indices: null };
  }

  return null;
}

async function fetchAssetTextOrXml(assetId) {
  const res = await fetch(`${RO_ASSETS}/v1/asset/?id=${encodeURIComponent(assetId)}`);
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const head = new TextDecoder().decode(bytes.subarray(0, 16));
  if (head.startsWith('<roblox!')) return null; // Binary RBXM
  return new TextDecoder().decode(bytes);
}

async function fetchAssetImage(assetId) {
  const res = await fetch(`${RO_ASSETS}/v1/asset/?id=${encodeURIComponent(assetId)}`);
  if (!res.ok) return null;
  const blob = await res.blob();
  if (blob.size < 64) return null;
  // Check PNG/JPEG/WEBP header or let browser decode
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const isPng = head[0] === 0x89 && head[1] === 0x50;
  const isJpg = head[0] === 0xff && head[1] === 0xd8;
  const isWebp = head[0] === 0x52 && head[1] === 0x49;
  if (!isPng && !isJpg && !isWebp) return null;
  return loadImageFromBlob(blob);
}

async function fetchTemplateTexture(assetId, propNames) {
  try {
    const xmlText = await fetchAssetTextOrXml(assetId);
    if (!xmlText) return null;
    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    for (const prop of propNames) {
      const val = parseXmlTextTag(doc, ['Content'], prop);
      const texId = extractAssetIdFromStr(val);
      if (texId) {
        const img = await fetchAssetImage(texId);
        if (img) return img;
      }
    }
  } catch (_) {
    // Graceful fallback if asset is private or unavailable
  }
  return null;
}

async function fetchClassicAccessory(asset) {
  try {
    const xmlText = await fetchAssetTextOrXml(asset.id);
    if (!xmlText) return null;
    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    const accEl = doc.getElementsByTagName('Item')[0];
    if (!accEl) return null;

    const attachPoint = parseCFrameTag(accEl, 'AttachmentPoint') || { x: 0, y: 0, z: 0 };
    const meshIdStr = parseXmlTextTag(doc, ['Content'], 'MeshId');
    const texIdStr = parseXmlTextTag(doc, ['Content'], 'TextureId');
    const meshId = extractAssetIdFromStr(meshIdStr);
    const texId = extractAssetIdFromStr(texIdStr);
    if (!meshId) return null;

    let meshScale = [1, 1, 1];
    const items = doc.getElementsByTagName('Item');
    for (const item of items) {
      const cls = item.getAttribute('class');
      if (cls === 'SpecialMesh' || cls === 'FileMesh') {
        meshScale = parseVector3Tag(item, 'Scale', [1, 1, 1]);
        break;
      }
    }

    const meshRes = await fetch(`${RO_ASSETS}/v1/asset/?id=${encodeURIComponent(meshId)}`);
    if (!meshRes.ok) return null;
    const meshData = parseRobloxMeshBinary(await meshRes.arrayBuffer());
    if (!meshData || meshData.positions.length === 0) return null;

    const tex = texId ? await fetchAssetImage(texId) : null;

    // Determine target anchor based on assetType name
    const typeName = asset.assetType?.name || '';
    const anchor = /Back|Front|Shoulder|Waist|Neck/i.test(typeName) ? 'Torso' : 'Head';

    return {
      id: asset.id,
      name: asset.name || `Accessory_${asset.id}`,
      anchor,
      attachPoint,
      meshScale,
      meshData,
      tex,
    };
  } catch (_) {
    return null;
  }
}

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

  // Primary: POST /v1/usernames/users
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
  } catch (err) {
    if (err.status !== 429 && err.status !== 403) {
      // Continue to search fallback
    }
  }

  // Fallback: GET /v1/users/search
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

  // Fetch worn Shirt, Pants, T-Shirt, Face, and up to 6 classic accessories in parallel
  const assets = Array.isArray(avatarV2?.assets) ? avatarV2.assets : [];
  const shirtAsset = assets.find((a) => a.assetType?.id === 11 || a.assetType?.name === 'Shirt');
  const pantsAsset = assets.find((a) => a.assetType?.id === 12 || a.assetType?.name === 'Pants');
  const tshirtAsset = assets.find((a) => a.assetType?.id === 2 || a.assetType?.name === 'TShirt');
  const faceAsset = assets.find((a) => a.assetType?.id === 18 || a.assetType?.name === 'Face');

  const accessoryTypes = new Set([8, 41, 42, 43, 44, 45, 46, 47]);
  const accAssets = assets.filter((a) => accessoryTypes.has(a.assetType?.id)).slice(0, 6);

  const [shirtTex, pantsTex, tshirtTex, faceTex, ...accResults] = await Promise.all([
    shirtAsset ? fetchTemplateTexture(shirtAsset.id, ['ShirtTemplate']) : Promise.resolve(null),
    pantsAsset ? fetchTemplateTexture(pantsAsset.id, ['PantsTemplate']) : Promise.resolve(null),
    tshirtAsset ? fetchTemplateTexture(tshirtAsset.id, ['Graphic']) : Promise.resolve(null),
    faceAsset ? fetchTemplateTexture(faceAsset.id, ['Texture']) : Promise.resolve(null),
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

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const JSZip = require("jszip");

const app = require("../app.js");

const BONE_NAMES = [
  "Root",
  "LowerTorso",
  "UpperTorso",
  "Head",
  "LeftUpperArm",
  "LeftLowerArm",
  "LeftHand",
  "RightUpperArm",
  "RightLowerArm",
  "RightHand",
  "LeftUpperLeg",
  "LeftLowerLeg",
  "LeftFoot",
  "RightUpperLeg",
  "RightLowerLeg",
  "RightFoot",
];

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function parseObjGroups(objText) {
  const groups = [];
  const allVerts = [];
  let cur = null;
  for (const line of objText.split(/\r?\n/)) {
    if (line.startsWith("g ")) {
      const name = line.slice(2).trim();
      cur = { name, start: allVerts.length / 3, count: 0 };
      groups.push(cur);
    } else if (line.startsWith("v ")) {
      const p = line.trim().split(/\s+/);
      allVerts.push(parseFloat(p[1]), parseFloat(p[2]), parseFloat(p[3]));
      if (cur) cur.count++;
    }
  }
  return { groups, allVerts };
}

test("Backend HTTP endpoints, static assets, error handling, and live Roblox APIs", async () => {
  const { server, baseUrl } = await startServer();
  try {
    // 1. Frontend & WASM & Vendor static serving
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    const html = await rootRes.text();
    assert.match(html, /Avatar Enacted/);

    const wasmRes = await fetch(`${baseUrl}/wasm/rblx_rigger.wasm`);
    assert.equal(wasmRes.status, 200);
    const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
    assert.equal(wasmBytes[0], 0x00);
    assert.equal(wasmBytes[1], 0x61);
    assert.equal(wasmBytes[2], 0x73);
    assert.equal(wasmBytes[3], 0x6d);

    const threeRes = await fetch(`${baseUrl}/vendor/three/three.module.js`);
    assert.equal(threeRes.status, 200);

    // 2. Health & Samples
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.data.status, "ok");

    const samplesRes = await fetch(`${baseUrl}/api/v1/samples`);
    assert.equal(samplesRes.status, 200);
    const samplesJson = await samplesRes.json();
    assert.ok(samplesJson.data.users.some((u) => u.name === "Roblox"));
    assert.ok(samplesJson.data.items.some((i) => i.name === "13385995765"));

    // 3. Cached 3D User Bundle JSON + ZIP
    const obj3dRes = await fetch(`${baseUrl}/api/v1/user/obj3d?u=Roblox`);
    assert.equal(obj3dRes.status, 200);
    const obj3dJson = await obj3dRes.json();
    assert.ok(obj3dJson.data.objText.includes("g Player1"));
    assert.ok(obj3dJson.data.textures.length >= 3);
    assert.ok(obj3dJson.data.textures[0].dataUrl.startsWith("data:image/png;base64,"));

    const zipRes = await fetch(`${baseUrl}/api/v1/user/download3D?u=Faizdzn_3D`);
    assert.equal(zipRes.status, 200);
    const zip = await JSZip.loadAsync(await zipRes.arrayBuffer());
    assert.ok(zip.file("Faizdzn_3D.obj"));
    assert.ok(zip.file("Faizdzn_3D.mtl"));

    // 4. Cached Item 3D Bundle JSON
    const itemRes = await fetch(`${baseUrl}/api/v1/item/obj3d?i=13385995765`);
    assert.equal(itemRes.status, 200);
    const itemJson = await itemRes.json();
    assert.ok(itemJson.data.objText.includes("v "));

    // 5. Live Roblox public APIs (user detail, avatar scales/colors, group, game)
    const userDetailRes = await fetch(`${baseUrl}/api/v1/user/detail?u=Roblox`);
    assert.equal(userDetailRes.status, 200);
    const userDetailJson = await userDetailRes.json();
    assert.equal(userDetailJson.data.id, 1);

    const userAvatarRes = await fetch(`${baseUrl}/api/v1/user/avatar?u=Roblox`);
    assert.equal(userAvatarRes.status, 200);
    const userAvatarJson = await userAvatarRes.json();
    assert.ok(userAvatarJson.data.avatar.bodyColors);

    const groupRes = await fetch(`${baseUrl}/api/v1/group/detail?g=17283984`);
    assert.equal(groupRes.status, 200);
    const groupJson = await groupRes.json();
    assert.equal(groupJson.data.id, 17283984);

    const itemDetailRes = await fetch(`${baseUrl}/api/v1/item/detail?i=13385995765`);
    assert.equal(itemDetailRes.status, 200);
    const itemDetailJson = await itemDetailRes.json();
    assert.equal(itemDetailJson.data.id, 13385995765);

    const gameRes = await fetch(`${baseUrl}/api/v1/game/detail?u=383310974`);
    assert.equal(gameRes.status, 200);
    const gameJson = await gameRes.json();
    assert.ok(gameJson.data && typeof gameJson.data.name === "string");

    // 6. Error handling tests (regression for fixed app.js resp.error.status & input validation)
    const emptyRes = await fetch(`${baseUrl}/api/v1/user/detail`);
    assert.equal(emptyRes.status, 400);
    const emptyJson = await emptyRes.json();
    assert.equal(emptyJson.error.code, "E_FIELDEMPTY");

    const badInputRes = await fetch(`${baseUrl}/api/v1/user/obj3d?u=../etc`);
    assert.equal(badInputRes.status, 400);

    const notFoundRes = await fetch(`${baseUrl}/nonexistent-route`);
    assert.equal(notFoundRes.status, 404);
    const notFoundJson = await notFoundRes.json();
    assert.equal(notFoundJson.error.code, "E_PAGENOTFOUND");
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test("WebAssembly auto-rigger classifies R15 parts, grounds Y=0, normalizes skin weights, and packs RGBA atlas", async () => {
  const bytes = fs.readFileSync(path.resolve(__dirname, "../wasm/rblx_rigger.wasm"));
  const { instance } = await WebAssembly.instantiate(bytes, { env: { abort() {} } });
  const w = instance.exports;

  for (const relPath of [
    "cdn/user/Roblox/Roblox.obj",
    "cdn/user/Faizdzn_3D/Faizdzn_3D.obj",
    "cdn/user/KrikGT/KrikGT.obj",
  ]) {
    const objText = fs.readFileSync(path.resolve(__dirname, "..", relPath), "utf8");
    const { groups, allVerts } = parseObjGroups(objText);
    const totalVerts = allVerts.length / 3;
    const gCount = groups.length;

    const posPtr = w.allocBytes(totalVerts * 12);
    const gsPtr = w.allocBytes(gCount * 4);
    const gcPtr = w.allocBytes(gCount * 4);
    const gkPtr = w.allocBytes(gCount);
    const gBonesPtr = w.allocBytes(gCount * 4);
    const bonePosPtr = w.allocBytes(16 * 12);
    const boneParentPtr = w.allocBytes(16 * 4);
    const skinIdxPtr = w.allocBytes(totalVerts * 8);
    const skinWtPtr = w.allocBytes(totalVerts * 16);

    new Float32Array(w.memory.buffer, posPtr, totalVerts * 3).set(allVerts);
    const gsArr = new Int32Array(w.memory.buffer, gsPtr, gCount);
    const gcArr = new Int32Array(w.memory.buffer, gcPtr, gCount);
    const gkArr = new Uint8Array(w.memory.buffer, gkPtr, gCount);
    groups.forEach((g, i) => {
      gsArr[i] = g.start;
      gcArr[i] = g.count;
      gkArr[i] = g.name.startsWith("Player") ? 0 : g.name.startsWith("Handle") ? 1 : 2;
    });

    const mode = w.rigRobloxAvatar(
      posPtr,
      0,
      0,
      totalVerts,
      gsPtr,
      gcPtr,
      gkPtr,
      gCount,
      2.2,
      1,
      0.25,
      gBonesPtr,
      bonePosPtr,
      boneParentPtr,
      skinIdxPtr,
      skinWtPtr
    );

    assert.equal(mode, 15, `${relPath} must detect R15 mode`);

    const gBones = new Int32Array(w.memory.buffer, gBonesPtr, gCount);
    const bodyBoneSet = new Set();
    groups.forEach((g, i) => {
      const bName = BONE_NAMES[gBones[i]];
      if (g.name.startsWith("Player")) bodyBoneSet.add(bName);
      if (g.name.startsWith("Handle")) {
        assert.equal(bName, "Head", `${relPath} ${g.name} should attach to Head`);
      }
    });
    assert.equal(bodyBoneSet.size, 15, `${relPath} must map all 15 unique R15 body parts`);

    // Check grounded Y >= ~0 on body verts & normalized weights sum to 1.0
    const outPos = new Float32Array(w.memory.buffer, posPtr, totalVerts * 3);
    const outWt = new Float32Array(w.memory.buffer, skinWtPtr, totalVerts * 4);
    let minY = Infinity;
    for (let i = 0; i < totalVerts; i++) {
      if (outPos[i * 3 + 1] < minY) minY = outPos[i * 3 + 1];
      const wSum = outWt[i * 4] + outWt[i * 4 + 1] + outWt[i * 4 + 2] + outWt[i * 4 + 3];
      assert.ok(Math.abs(wSum - 1.0) < 1e-4, "Vertex skin weights must sum to 1.0");
    }
    assert.ok(Math.abs(minY) < 1e-3, `Expected feet grounded at Y=0, got ${minY}`);

    [posPtr, gsPtr, gcPtr, gkPtr, gBonesPtr, bonePosPtr, boneParentPtr, skinIdxPtr, skinWtPtr].forEach((p) =>
      w.freeBytes(p)
    );
  }

  // Test WASM RGBA texture atlas compositor
  const atlasW = 64;
  const atlasPtr = w.allocBytes(atlasW * atlasW * 4);
  const srcPtr = w.allocBytes(8 * 8 * 4);
  w.clearAtlasRGBA(atlasPtr, atlasW, atlasW, 10, 20, 30, 255);
  const srcView = new Uint8Array(w.memory.buffer, srcPtr, 8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    srcView[i * 4 + 0] = 200;
    srcView[i * 4 + 1] = 100;
    srcView[i * 4 + 2] = 50;
    srcView[i * 4 + 3] = 0; // simulate transparent alpha that forceOpaque repairs
  }
  w.blitAtlasTileRGBA(srcPtr, 8, 8, atlasPtr, atlasW, atlasW, 4, 4, 16, 16, 2, 1);
  const outAtlas = new Uint8Array(w.memory.buffer, atlasPtr, atlasW * atlasW * 4);
  const pixelIdx = (6 * atlasW + 6) * 4;
  assert.equal(outAtlas[pixelIdx + 0], 200);
  assert.equal(outAtlas[pixelIdx + 1], 100);
  assert.equal(outAtlas[pixelIdx + 2], 50);
  assert.equal(outAtlas[pixelIdx + 3], 255);
  w.freeBytes(srcPtr);
  w.freeBytes(atlasPtr);
});

test("Three.js OBJ -> WASM Skeleton -> Binary .glb compilation produces valid rigged glTF 2.0", async () => {
  const THREE = await import("three");
  const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
  const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");
  const { mergeGeometries } = await import("three/examples/jsm/utils/BufferGeometryUtils.js");

  // Provide minimal FileReader shim in Node for GLTFExporter binary Buffer serialization
  if (typeof globalThis.FileReader === "undefined") {
    globalThis.FileReader = class FileReader {
      readAsArrayBuffer(blob) {
        blob.arrayBuffer().then((buf) => {
          this.result = buf;
          if (this.onloadend) this.onloadend({ target: this });
        });
      }
      readAsDataURL(blob) {
        blob.arrayBuffer().then((buf) => {
          this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(buf).toString("base64")}`;
          if (this.onloadend) this.onloadend({ target: this });
        });
      }
    };
  }

  const objText = fs.readFileSync(path.resolve(__dirname, "../cdn/user/Roblox/Roblox.obj"), "utf8");
  const parsed = new OBJLoader().parse(objText);
  const meshes = [];
  parsed.traverse((c) => {
    if (c.isMesh) {
      const geo = c.geometry.index ? c.geometry.toNonIndexed() : c.geometry.clone();
      if (!geo.getAttribute("normal")) geo.computeVertexNormals();
      const na = geo.getAttribute("normal").array;
      for (let i = 0; i < na.length; i += 3) {
        const l = Math.hypot(na[i], na[i + 1], na[i + 2]);
        if (l > 1e-6) { na[i] /= l; na[i + 1] /= l; na[i + 2] /= l; }
        else { na[i] = 0; na[i + 1] = 1; na[i + 2] = 0; }
      }
      meshes.push({ name: c.name, geo });
    }
  });

  const bytes = fs.readFileSync(path.resolve(__dirname, "../wasm/rblx_rigger.wasm"));
  const { instance } = await WebAssembly.instantiate(bytes, { env: { abort() {} } });
  const w = instance.exports;

  const totalVerts = meshes.reduce((acc, m) => acc + m.geo.getAttribute("position").count, 0);
  const gCount = meshes.length;
  const posPtr = w.allocBytes(totalVerts * 12);
  const normPtr = w.allocBytes(totalVerts * 12);
  const gsPtr = w.allocBytes(gCount * 4);
  const gcPtr = w.allocBytes(gCount * 4);
  const gkPtr = w.allocBytes(gCount);
  const gBonesPtr = w.allocBytes(gCount * 4);
  const bonePosPtr = w.allocBytes(16 * 12);
  const boneParentPtr = w.allocBytes(16 * 4);
  const skinIdxPtr = w.allocBytes(totalVerts * 8);
  const skinWtPtr = w.allocBytes(totalVerts * 16);

  const posView = new Float32Array(w.memory.buffer, posPtr, totalVerts * 3);
  const normView = new Float32Array(w.memory.buffer, normPtr, totalVerts * 3);
  const gsView = new Int32Array(w.memory.buffer, gsPtr, gCount);
  const gcView = new Int32Array(w.memory.buffer, gcPtr, gCount);
  const gkView = new Uint8Array(w.memory.buffer, gkPtr, gCount);

  let off = 0;
  meshes.forEach((m, i) => {
    const cnt = m.geo.getAttribute("position").count;
    gsView[i] = off;
    gcView[i] = cnt;
    gkView[i] = m.name.startsWith("Player") ? 0 : 1;
    posView.set(m.geo.getAttribute("position").array.subarray(0, cnt * 3), off * 3);
    normView.set(m.geo.getAttribute("normal").array.subarray(0, cnt * 3), off * 3);
    off += cnt;
  });

  w.rigRobloxAvatar(
    posPtr, normPtr, 1, totalVerts,
    gsPtr, gcPtr, gkPtr, gCount,
    2.2, 1, 0.25,
    gBonesPtr, bonePosPtr, boneParentPtr, skinIdxPtr, skinWtPtr
  );

  const outPos = new Float32Array(w.memory.buffer, posPtr, totalVerts * 3);
  const outNorm = new Float32Array(w.memory.buffer, normPtr, totalVerts * 3);
  const outBonePos = new Float32Array(w.memory.buffer, bonePosPtr, 48);
  const outSkinIdx = new Uint16Array(w.memory.buffer, skinIdxPtr, totalVerts * 4);
  const outSkinWt = new Float32Array(w.memory.buffer, skinWtPtr, totalVerts * 4);

  const parts = meshes.map((m, i) => {
    const start = gsView[i];
    const cnt = gcView[i];
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(outPos.subarray(start * 3, (start + cnt) * 3)), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(outNorm.subarray(start * 3, (start + cnt) * 3)), 3));
    g.setAttribute("uv", m.geo.getAttribute("uv").clone());
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(outSkinIdx.subarray(start * 4, (start + cnt) * 4)), 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Float32Array(outSkinWt.subarray(start * 4, (start + cnt) * 4)), 4));
    return g;
  });

  const mergedGeo = mergeGeometries(parts, false);
  const bones = BONE_NAMES.map((name) => {
    const b = new THREE.Bone();
    b.name = name;
    return b;
  });
  const parents = [-1, 0, 1, 2, 2, 4, 5, 2, 7, 8, 1, 10, 11, 1, 13, 14];
  for (let i = 0; i < 16; i++) {
    const wp = new THREE.Vector3(outBonePos[i * 3], outBonePos[i * 3 + 1], outBonePos[i * 3 + 2]);
    if (parents[i] >= 0) {
      const pp = new THREE.Vector3(
        outBonePos[parents[i] * 3],
        outBonePos[parents[i] * 3 + 1],
        outBonePos[parents[i] * 3 + 2]
      );
      bones[parents[i]].add(bones[i]);
      bones[i].position.copy(wp).sub(pp);
    } else {
      bones[i].position.copy(wp);
    }
  }
  bones[0].updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78 });
  const skinnedMesh = new THREE.SkinnedMesh(mergedGeo, mat);
  skinnedMesh.bind(skeleton);

  const exportRoot = new THREE.Group();
  exportRoot.name = "Roblox";
  exportRoot.add(skinnedMesh);
  exportRoot.add(bones[0]);
  exportRoot.updateMatrixWorld(true);

  const glbBuffer = await new GLTFExporter().parseAsync(exportRoot, { binary: true });
  const view = new DataView(glbBuffer);
  // Check GLB magic "glTF" (0x46546C67) and version 2
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);

  // Parse JSON chunk from GLB to verify skin, 16 joints, JOINTS_0, WEIGHTS_0, TEXCOORD_0
  const jsonLen = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a); // "JSON"
  const gltfJson = JSON.parse(Buffer.from(glbBuffer, 20, jsonLen).toString("utf8"));

  assert.equal(gltfJson.skins.length, 1);
  assert.equal(gltfJson.skins[0].joints.length, 16);
  const prim = gltfJson.meshes[0].primitives[0];
  assert.ok(prim.attributes.POSITION !== undefined);
  assert.ok(prim.attributes.NORMAL !== undefined);
  assert.ok(prim.attributes.TEXCOORD_0 !== undefined);
  assert.ok(prim.attributes.JOINTS_0 !== undefined);
  assert.ok(prim.attributes.WEIGHTS_0 !== undefined);
  assert.ok(gltfJson.nodes.some((n) => n.name === "Head"));
  assert.ok(gltfJson.nodes.some((n) => n.name === "LeftUpperArm"));
  assert.ok(gltfJson.nodes.some((n) => n.name === "RightFoot"));

  [posPtr, normPtr, gsPtr, gcPtr, gkPtr, gBonesPtr, bonePosPtr, boneParentPtr, skinIdxPtr, skinWtPtr].forEach((p) =>
    w.freeBytes(p)
  );
});

test("Direct client username lookup resolves Builderman & Kyugivj and decodes RBXM + v2/v4 Roblox .mesh assets", async () => {
  const { resolveUserIdDirect, parseRobloxMeshBinary, parseRbxmBinary } = await import("../js/robloxClient.js");
  const uid = await resolveUserIdDirect("Builderman");
  assert.equal(uid, 156);

  const kyUid = await resolveUserIdDirect("Kyugivj");
  assert.equal(kyUid, 8256568097);

  const numericUid = await resolveUserIdDirect("156");
  assert.equal(numericUid, 156);

  // Verify RBXM decoder on Hair (6445270994) & Classic Man Head (86498048) + v4.01/v2.00 .mesh binary
  const [hairRbxmRes, headRbxmRes, hairMeshRes, headMeshRes] = await Promise.all([
    fetch("https://assetdelivery.roproxy.com/v1/asset/?id=6445270994"),
    fetch("https://assetdelivery.roproxy.com/v1/asset/?id=86498048"),
    fetch("https://assetdelivery.roproxy.com/v1/asset/?id=6445088973"),
    fetch("https://assetdelivery.roproxy.com/v1/asset/?id=8635368147"),
  ]);
  assert.equal(hairRbxmRes.status, 200);
  assert.equal(headRbxmRes.status, 200);
  assert.equal(hairMeshRes.status, 200);
  assert.equal(headMeshRes.status, 200);

  const hairRbxm = parseRbxmBinary(await hairRbxmRes.arrayBuffer());
  assert.equal(hairRbxm.meshId, "6445088973");
  assert.equal(hairRbxm.texId, "6445072073");
  assert.equal(hairRbxm.attachName, "HairAttachment");

  const headRbxm = parseRbxmBinary(await headRbxmRes.arrayBuffer());
  assert.equal(headRbxm.meshId, "8635368147");

  const hairMesh = parseRobloxMeshBinary(await hairMeshRes.arrayBuffer());
  const headMesh = parseRobloxMeshBinary(await headMeshRes.arrayBuffer());
  assert.equal(hairMesh.positions.length, 2005 * 3 * 3);
  assert.equal(headMesh.positions.length, 216 * 3 * 3);
});

test("WebAssembly auto-rigger classifies 6-part R6 avatars cleanly", async () => {
  const bytes = fs.readFileSync(path.resolve(__dirname, "../wasm/rblx_rigger.wasm"));
  const { instance } = await WebAssembly.instantiate(bytes, { env: { abort() {} } });
  const w = instance.exports;

  // 6 synthetic R6 boxes centered around Y=100 facing -Z
  const makeBox = (cx, cy, cz, sx, sy, sz) => {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    return [
      cx - hx, cy - hy, cz - hz, cx + hx, cy - hy, cz - hz,
      cx + hx, cy + hy, cz - hz, cx - hx, cy + hy, cz - hz,
      cx - hx, cy - hy, cz + hz, cx + hx, cy - hy, cz + hz,
      cx + hx, cy + hy, cz + hz, cx - hx, cy + hy, cz + hz,
    ];
  };
  const r6Groups = [
    { name: "Player1", verts: makeBox(0, 104.6, 0, 1.16, 1.2, 1.16) },      // Head
    { name: "Player2", verts: makeBox(0, 103.0, 0, 2.0, 2.0, 1.0) },        // Torso
    { name: "Player3", verts: makeBox(-1.5, 103.0, 0, 1.0, 2.0, 1.0) },     // LeftArm (after 180Y -> +X)
    { name: "Player4", verts: makeBox(1.5, 103.0, 0, 1.0, 2.0, 1.0) },      // RightArm (after 180Y -> -X)
    { name: "Player5", verts: makeBox(-0.5, 101.0, 0, 0.96, 2.0, 1.0) },    // LeftLeg
    { name: "Player6", verts: makeBox(0.5, 101.0, 0, 0.96, 2.0, 1.0) },     // RightLeg
  ];

  const totalVerts = 6 * 8;
  const posPtr = w.allocBytes(totalVerts * 12);
  const gsPtr = w.allocBytes(6 * 4);
  const gcPtr = w.allocBytes(6 * 4);
  const gkPtr = w.allocBytes(6);
  const gBonesPtr = w.allocBytes(6 * 4);
  const bonePosPtr = w.allocBytes(16 * 12);
  const boneParentPtr = w.allocBytes(16 * 4);
  const skinIdxPtr = w.allocBytes(totalVerts * 8);
  const skinWtPtr = w.allocBytes(totalVerts * 16);

  const posView = new Float32Array(w.memory.buffer, posPtr, totalVerts * 3);
  const gsArr = new Int32Array(w.memory.buffer, gsPtr, 6);
  const gcArr = new Int32Array(w.memory.buffer, gcPtr, 6);
  const gkArr = new Uint8Array(w.memory.buffer, gkPtr, 6);
  r6Groups.forEach((g, i) => {
    posView.set(g.verts, i * 24);
    gsArr[i] = i * 8;
    gcArr[i] = 8;
    gkArr[i] = 0;
  });

  const mode = w.rigRobloxAvatar(
    posPtr, 0, 0, totalVerts,
    gsPtr, gcPtr, gkPtr, 6,
    2.2, 1, 0.0,
    gBonesPtr, bonePosPtr, boneParentPtr, skinIdxPtr, skinWtPtr
  );
  assert.equal(mode, 6);
  const gBones = Array.from(new Int32Array(w.memory.buffer, gBonesPtr, 6));
  // Expected WASM bone indices: Head=3, UpperTorso=2, LeftUpperArm=4, RightUpperArm=7, LeftUpperLeg=10, RightUpperLeg=13
  assert.deepEqual(gBones, [3, 2, 4, 7, 10, 13]);

  [posPtr, gsPtr, gcPtr, gkPtr, gBonesPtr, bonePosPtr, boneParentPtr, skinIdxPtr, skinWtPtr].forEach((p) =>
    w.freeBytes(p)
  );
});

const path = require("path");
const axios = require("axios");
const JSZip = require("jszip");
const fs = require("fs").promises;

const { getHashUrl, str_replace } = require("./global.js");
const RBXException = require("./error.js");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function resolveCdnDir(dir) {
  if (!dir || typeof dir !== "string") {
    return path.resolve(PROJECT_ROOT, "cdn");
  }
  if (path.isAbsolute(dir)) {
    return dir;
  }
  if (dir.startsWith("../") || dir.startsWith("..\\")) {
    return path.resolve(__dirname, dir);
  }
  return path.resolve(PROJECT_ROOT, dir);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class RBX {
  constructor(dir = "../cdn", auth = {}) {
    this.dir = resolveCdnDir(dir);
    this.auth = auth || {};
    this.http = axios.create({
      timeout: 20000,
      headers: {
        Accept: "application/json",
      },
    });
  }

  _sanitizeUsername(username) {
    const clean = String(username || "").trim();
    if (!clean) {
      throw new RBXException("E_FIELDEMPTY");
    }
    if (!/^[A-Za-z0-9_]{1,50}$/.test(clean)) {
      throw new RBXException("E_INVALID_INPUT");
    }
    return clean;
  }

  _parsePositiveInt(value, errorCode = "E_INVALID_INPUT") {
    const clean = String(value == null ? "" : value).trim();
    if (!clean) {
      throw new RBXException("E_FIELDEMPTY");
    }
    if (!/^\d+$/.test(clean)) {
      throw new RBXException(errorCode);
    }
    const id = Number(clean);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new RBXException(errorCode);
    }
    return id;
  }

  _buildAuthHeaders(authOverride = {}) {
    const apiKey = (
      authOverride.apiKey ||
      this.auth.apiKey ||
      process.env.ROBLOX_API_KEY ||
      ""
    ).trim();
    const oauthToken = (
      authOverride.oauthToken ||
      this.auth.oauthToken ||
      process.env.ROBLOX_OAUTH_TOKEN ||
      ""
    ).trim();
    const cookie = (
      authOverride.cookie ||
      this.auth.cookie ||
      process.env.ROBLOX_COOKIE ||
      ""
    ).trim();

    const headers = {};
    if (apiKey) {
      headers["x-api-key"] = apiKey;
    }
    if (oauthToken) {
      headers["Authorization"] = `Bearer ${oauthToken.replace(/^Bearer\s+/i, "")}`;
    }
    if (cookie) {
      headers["Cookie"] = cookie.includes(".ROBLOSECURITY=")
        ? cookie
        : `.ROBLOSECURITY=${cookie}`;
    }
    return headers;
  }

  hasAuthConfigured(authOverride = {}) {
    return Object.keys(this._buildAuthHeaders(authOverride)).length > 0;
  }

  // Group Section
  async getGroupDetail(gid) {
    const id = this._parsePositiveInt(gid, "E_GROUPNOTFOUND");
    const groupApi = `https://groups.roblox.com/v1/groups/${id}`;

    try {
      const { data } = await this.http.get(groupApi);
      if (!data || !data.id) {
        throw new RBXException("E_GROUPNOTFOUND");
      }
      data.groupIcon = await this.getGroupIcon(id);
      return data;
    } catch (err) {
      if (err instanceof RBXException) throw err;
      if (err.response && (err.response.status === 404 || err.response.status === 400)) {
        throw new RBXException("E_GROUPNOTFOUND");
      }
      throw err;
    }
  }

  async getGroupGames(gid) {
    const id = this._parsePositiveInt(gid, "E_GROUPNOTFOUND");
    const gameApi = `https://games.roblox.com/v2/groups/${id}/games?accessFilter=Public&cursor=&limit=50&sortOrder=Desc`;

    const { data } = await this.http.get(gameApi);
    if (!data || !Array.isArray(data.data) || data.data.length < 1) {
      return [];
    }

    return Promise.all(data.data.map((game) => this.getGameDetail(game.id)));
  }

  async getGroupIcon(gid) {
    const id = this._parsePositiveInt(gid, "E_GROUPNOTFOUND");
    const api = "https://thumbnails.roblox.com/v1/batch";
    const payload = [
      {
        requestId: `${id}:undefined:GroupIcon:150x150:webp:regular`,
        type: "GroupIcon",
        targetId: id,
        format: "webp",
        size: "150x150",
      },
    ];

    const { data } = await this.http.post(api, payload);
    return data?.data?.[0]?.imageUrl || null;
  }

  // Game Section
  async getGameDetail(univ_id) {
    const id = this._parsePositiveInt(univ_id, "E_GAMENOTFOUND");
    const gameApi = `https://games.roblox.com/v1/games?universeIds=${id}`;

    try {
      const { data } = await this.http.get(gameApi);
      if (!data || !Array.isArray(data.data) || data.data.length < 1) {
        throw new RBXException("E_GAMENOTFOUND");
      }
      const res = data.data[0];
      res.gameIcon = (res.id > 0 ? await this.getGameIcon(res.id) : null) || null;
      return res;
    } catch (err) {
      if (err instanceof RBXException) throw err;
      if (err.response && (err.response.status === 404 || err.response.status === 400)) {
        throw new RBXException("E_GAMENOTFOUND");
      }
      throw err;
    }
  }

  async getGameIcon(univ_id) {
    const id = this._parsePositiveInt(univ_id, "E_GAMENOTFOUND");
    const api = "https://thumbnails.roblox.com/v1/batch";
    const payload = [
      {
        requestId: `${id}::GameIcon:150x150:webp:regular`,
        type: "GameIcon",
        targetId: id,
        format: "webp",
        size: "150x150",
      },
    ];

    const { data } = await this.http.post(api, payload);
    return data?.data?.[0]?.imageUrl || null;
  }

  // User Section
  async getUIDbyUsername(username) {
    const clean = this._sanitizeUsername(username);
    const apiSearch = "https://users.roblox.com/v1/usernames/users";
    const payload = {
      usernames: [clean],
      excludeBannedUsers: false,
    };

    const { data } = await this.http.post(apiSearch, payload);
    if (!data || !Array.isArray(data.data) || data.data.length < 1) {
      throw new RBXException("E_USERNOTFOUND");
    }
    return data.data[0].id;
  }

  async uidDetail(uid) {
    const id = this._parsePositiveInt(uid, "E_USERNOTFOUND");
    const userApi = `https://users.roblox.com/v1/users/${id}`;

    try {
      const { data } = await this.http.get(userApi);
      if (!data || !data.id) {
        throw new RBXException("E_USERNOTFOUND");
      }
      data.imageUrl = await this.getUserShot(data.id);
      return data;
    } catch (err) {
      if (err instanceof RBXException) throw err;
      if (err.response && (err.response.status === 404 || err.response.status === 400)) {
        throw new RBXException("E_USERNOTFOUND");
      }
      throw err;
    }
  }

  async getUserShot(uid) {
    const id = this._parsePositiveInt(uid, "E_USERNOTFOUND");
    const batchApi = "https://thumbnails.roblox.com/v1/batch";
    const bodyBatch = [
      {
        requestId: `${id}::Avatar:352x352:webp:regular`,
        type: "Avatar",
        targetId: id,
        token: "",
        format: "webp",
        size: "352x352",
      },
    ];

    const { data } = await this.http.post(batchApi, bodyBatch);
    return data?.data?.[0]?.imageUrl || null;
  }

  async getUserAvatarProfile(uid) {
    const id = this._parsePositiveInt(uid, "E_USERNOTFOUND");
    const avatarApi = `https://avatar.roblox.com/v1/users/${id}/avatar`;
    const { data } = await this.http.get(avatarApi);
    return data;
  }

  async _fetch3DDescriptor(endpointUrl, authOverride = {}) {
    const headers = this._buildAuthHeaders(authOverride);
    let descriptorMeta = null;

    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const res = await this.http.get(endpointUrl, { headers });
        descriptorMeta = res.data;
      } catch (err) {
        if (err.response && (err.response.status === 401 || err.response.status === 403)) {
          throw new RBXException("E_ROBLOX_AUTH");
        }
        throw err;
      }

      if (descriptorMeta && descriptorMeta.state === "Completed" && descriptorMeta.imageUrl) {
        break;
      }
      if (descriptorMeta && descriptorMeta.state === "Pending") {
        await sleep(750);
        continue;
      }
      if (descriptorMeta && descriptorMeta.imageUrl) {
        break;
      }
      throw new RBXException("E_SERVER");
    }

    if (!descriptorMeta || !descriptorMeta.imageUrl) {
      throw new RBXException("E_SERVER");
    }

    const { data } = await this.http.get(descriptorMeta.imageUrl);
    const hashes = Array.isArray(data.textures) ? data.textures : [];
    return {
      obj: getHashUrl(data.obj),
      mtl: getHashUrl(data.mtl),
      tex: {
        hash: hashes,
        url: hashes.map((h) => getHashUrl(h)),
      },
    };
  }

  async getUserObj(uid, authOverride = {}) {
    const id = this._parsePositiveInt(uid, "E_USERNOTFOUND");
    const batchApi = `https://thumbnails.roblox.com/v1/users/avatar-3d?userId=${id}`;
    return this._fetch3DDescriptor(batchApi, authOverride);
  }

  async _downloadObjBundle(prefix, objMeta) {
    const [objRes, mtlRes] = await Promise.all([
      this.http.get(objMeta.obj, { responseType: "text" }),
      this.http.get(objMeta.mtl, { responseType: "text" }),
    ]);

    const deHashTex = objMeta.tex.hash.map((_, index) => `${prefix}_Tex${index + 1}.png`);
    const objText = typeof objRes.data === "string" ? objRes.data : String(objRes.data);
    const mtlRaw = typeof mtlRes.data === "string" ? mtlRes.data : String(mtlRes.data);
    const mtlText = str_replace(objMeta.tex.hash, deHashTex, mtlRaw);

    const textures = await Promise.all(
      objMeta.tex.url.map(async (url, index) => {
        const texRes = await this.http.get(url, { responseType: "arraybuffer" });
        return {
          name: deHashTex[index],
          buffer: Buffer.from(texRes.data),
          mimeType: "image/png",
        };
      })
    );

    return {
      source: "roblox-live",
      canonicalName: prefix,
      objName: `${prefix}.obj`,
      mtlName: `${prefix}.mtl`,
      objText,
      mtlText,
      textures,
    };
  }

  async _readCachedBundle(kind, key) {
    const parentDir = path.join(this.dir, kind);
    let entries = [];
    try {
      entries = await fs.readdir(parentDir, { withFileTypes: true });
    } catch (_) {
      return null;
    }

    const lower = String(key).toLowerCase();
    const match = entries.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === lower);
    if (!match) {
      return null;
    }

    const folder = path.join(parentDir, match.name);
    const files = await fs.readdir(folder);
    const objFile = files.find((f) => f.toLowerCase() === `${lower}.obj`) || files.find((f) => f.endsWith(".obj"));
    const mtlFile = files.find((f) => f.toLowerCase() === `${lower}.mtl`) || files.find((f) => f.endsWith(".mtl"));
    if (!objFile) {
      return null;
    }

    const objText = await fs.readFile(path.join(folder, objFile), "utf8");
    const mtlText = mtlFile ? await fs.readFile(path.join(folder, mtlFile), "utf8") : "";
    const pngFiles = files.filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort();

    const textures = await Promise.all(
      pngFiles.map(async (name) => ({
        name,
        buffer: await fs.readFile(path.join(folder, name)),
        mimeType: name.toLowerCase().endsWith(".webp") ? "image/webp" : "image/png",
      }))
    );

    return {
      source: "cdn-cache",
      canonicalName: match.name,
      objName: objFile,
      mtlName: mtlFile || `${match.name}.mtl`,
      objText,
      mtlText,
      textures,
    };
  }

  async getUserObjBundle(username, authOverride = {}) {
    const clean = this._sanitizeUsername(username);
    const hasAuth = this.hasAuthConfigured(authOverride);

    if (!hasAuth) {
      const cached = await this._readCachedBundle("user", clean);
      if (cached) {
        return cached;
      }
    }

    let uid;
    try {
      uid = await this.getUIDbyUsername(clean);
    } catch (err) {
      const cached = await this._readCachedBundle("user", clean);
      if (cached) return cached;
      throw err;
    }

    try {
      const userObj = await this.getUserObj(uid, authOverride);
      return await this._downloadObjBundle(clean, userObj);
    } catch (err) {
      const cached = await this._readCachedBundle("user", clean);
      if (cached) return cached;
      throw err;
    }
  }

  async saveUserObj(username, authOverride = {}) {
    const clean = this._sanitizeUsername(username);
    const uid = await this.getUIDbyUsername(clean);
    await this.uidDetail(uid);

    const userObj = await this.getUserObj(uid, authOverride);
    const bundle = await this._downloadObjBundle(clean, userObj);

    const targetDir = path.join(this.dir, "user", clean);
    await fs.mkdir(targetDir, { recursive: true });

    await Promise.all([
      ...bundle.textures.map((tex) => fs.writeFile(path.join(targetDir, tex.name), tex.buffer)),
      fs.writeFile(path.join(targetDir, bundle.objName), bundle.objText),
      fs.writeFile(path.join(targetDir, bundle.mtlName), bundle.mtlText),
    ]);

    return {
      message: `Successfully saved ${clean}'s avatar to CDN Directory!`,
      data: {
        obj: `/cdn/user/${clean}/${bundle.objName}`,
        mtl: `/cdn/user/${clean}/${bundle.mtlName}`,
        tex: bundle.textures.map((t) => `/cdn/user/${clean}/${t.name}`),
      },
    };
  }

  async zipUserObjtoBuffer(username, authOverride = {}) {
    const bundle = await this.getUserObjBundle(username, authOverride);
    const zip = new JSZip();

    for (const tex of bundle.textures) {
      zip.file(tex.name, tex.buffer);
    }
    zip.file(bundle.objName, bundle.objText);
    if (bundle.mtlText) {
      zip.file(bundle.mtlName, bundle.mtlText);
    }

    return zip.generateAsync({ type: "nodebuffer" });
  }

  // Item Section
  async itemDetail(id) {
    const itemId = this._parsePositiveInt(id, "E_ITEMNOTFOUND");
    const itemApi = `https://catalog.roblox.com/v1/catalog/items/${itemId}/details?itemType=Asset`;

    try {
      const { data } = await this.http.get(itemApi);
      const thumb = await this.getItemShot(data.id);

      return {
        id: data.id,
        imageUrl: thumb,
        item_name: data.name,
        item_about: data.description,
        price: data.price,
        creator: {
          creator_id: data.creatorTargetId,
          creator_type: data.creatorType,
          creator_name: data.creatorName,
        },
      };
    } catch (err) {
      if (err instanceof RBXException) throw err;
      throw new RBXException("E_ITEMNOTFOUND");
    }
  }

  async getItemShot(id) {
    const itemId = this._parsePositiveInt(id, "E_ITEMNOTFOUND");
    const batchApi = "https://thumbnails.roblox.com/v1/batch";
    const bodyBatch = [
      {
        requestId: `${itemId}::Asset:420x420:webp:regular`,
        type: "Asset",
        targetId: itemId,
        token: "",
        format: "webp",
        size: "420x420",
      },
    ];

    const { data } = await this.http.post(batchApi, bodyBatch);
    return data?.data?.[0]?.imageUrl || null;
  }

  async getItemObj(id, authOverride = {}) {
    const itemId = this._parsePositiveInt(id, "E_ITEMNOTFOUND");
    const batchApi = `https://thumbnails.roblox.com/v1/assets-thumbnail-3d?assetId=${itemId}`;
    return this._fetch3DDescriptor(batchApi, authOverride);
  }

  async getItemObjBundle(id, authOverride = {}) {
    const itemId = this._parsePositiveInt(id, "E_ITEMNOTFOUND");
    const hasAuth = this.hasAuthConfigured(authOverride);

    if (!hasAuth) {
      const cached = await this._readCachedBundle("item", String(itemId));
      if (cached) {
        return cached;
      }
    }

    await this.itemDetail(itemId);
    try {
      const itemObj = await this.getItemObj(itemId, authOverride);
      return await this._downloadObjBundle(String(itemId), itemObj);
    } catch (err) {
      const cached = await this._readCachedBundle("item", String(itemId));
      if (cached) return cached;
      throw err;
    }
  }

  async saveItemObj(id, authOverride = {}) {
    const file = this._parsePositiveInt(id, "E_ITEMNOTFOUND");
    await this.itemDetail(file);

    const itemObj = await this.getItemObj(file, authOverride);
    const bundle = await this._downloadObjBundle(String(file), itemObj);

    const targetDir = path.join(this.dir, "item", String(file));
    await fs.mkdir(targetDir, { recursive: true });

    await Promise.all([
      ...bundle.textures.map((tex) => fs.writeFile(path.join(targetDir, tex.name), tex.buffer)),
      fs.writeFile(path.join(targetDir, bundle.objName), bundle.objText),
      fs.writeFile(path.join(targetDir, bundle.mtlName), bundle.mtlText),
    ]);

    return {
      message: `Successfully saved ${file} asset to CDN Directory!`,
      data: {
        obj: `/cdn/item/${file}/${bundle.objName}`,
        mtl: `/cdn/item/${file}/${bundle.mtlName}`,
        tex: bundle.textures.map((t) => `/cdn/item/${file}/${t.name}`),
      },
    };
  }

  async zipItemObjtoBuffer(id, authOverride = {}) {
    const bundle = await this.getItemObjBundle(id, authOverride);
    const zip = new JSZip();

    for (const tex of bundle.textures) {
      zip.file(tex.name, tex.buffer);
    }
    zip.file(bundle.objName, bundle.objText);
    if (bundle.mtlText) {
      zip.file(bundle.mtlName, bundle.mtlText);
    }

    return zip.generateAsync({ type: "nodebuffer" });
  }

  async listCachedSamples() {
    const scanKind = async (kind) => {
      const dir = path.join(this.dir, kind);
      let entries = [];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (_) {
        return [];
      }

      const items = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const files = await fs.readdir(path.join(dir, entry.name));
        const objFile = files.find((f) => f.endsWith(".obj"));
        const mtlFile = files.find((f) => f.endsWith(".mtl"));
        if (!objFile) continue;
        const textures = files.filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort();
        items.push({
          name: entry.name,
          obj: `cdn/${kind}/${entry.name}/${objFile}`,
          mtl: mtlFile ? `cdn/${kind}/${entry.name}/${mtlFile}` : null,
          textures: textures.map((t) => `cdn/${kind}/${entry.name}/${t}`),
        });
      }
      return items.sort((a, b) => a.name.localeCompare(b.name));
    };

    const [users, items] = await Promise.all([scanKind("user"), scanKind("item")]);
    return { users, items };
  }

  // Global
  async clearCDN() {
    const cleanSubdir = async (sub) => {
      const dir = path.join(this.dir, sub);
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      await Promise.all(
        entries.map((entry) =>
          fs.rm(path.join(dir, entry.name), { recursive: true, force: true })
        )
      );
    };

    await Promise.all([cleanSubdir("user"), cleanSubdir("item")]);
    return {
      message: "Successfully clearing cdn storage!",
    };
  }
}

module.exports = RBX;

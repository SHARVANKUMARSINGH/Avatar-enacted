const RBX = require("./rblx.js");
const RBXException = require("./error.js");

const sharedRbx = new RBX(process.env.CDNDIR || "../cdn");

function extractAuthFromReq(req) {
  return {
    apiKey: req.get("x-roblox-api-key") || req.query.apiKey || "",
    oauthToken: req.get("x-roblox-oauth") || req.query.oauthToken || "",
    cookie: req.get("x-roblox-cookie") || req.query.cookie || "",
  };
}

function requireField(val) {
  if (val == null || String(val).trim().length < 1) {
    throw new RBXException("E_FIELDEMPTY");
  }
  return String(val).trim();
}

function formatBundleForJson(bundle) {
  return {
    source: bundle.source,
    canonicalName: bundle.canonicalName,
    objName: bundle.objName,
    mtlName: bundle.mtlName,
    objText: bundle.objText,
    mtlText: bundle.mtlText,
    textures: bundle.textures.map((tex) => ({
      name: tex.name,
      mimeType: tex.mimeType || "image/png",
      dataUrl: `data:${tex.mimeType || "image/png"};base64,${tex.buffer.toString("base64")}`,
    })),
  };
}

function sendOk(res, message, data) {
  return res.json({
    message,
    data,
  });
}

module.exports = {
  rbx: sharedRbx,
  extractAuthFromReq,
  requireField,
  formatBundleForJson,
  sendOk,
};

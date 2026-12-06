const {
  rbx,
  extractAuthFromReq,
  requireField,
  formatBundleForJson,
  sendOk,
} = require("../lib/controllerUtils.js");

class userController {
  async getUserAvatar(req, res, next) {
    try {
      const username = requireField(req.query.u);
      const auth = extractAuthFromReq(req);
      const zipData = await rbx.zipUserObjtoBuffer(username, auth);

      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename=user_${username}.zip`);
      res.send(zipData);
    } catch (err) {
      next(err);
    }
  }

  async getUserDetail(req, res, next) {
    try {
      const username = requireField(req.query.u);
      const uid = await rbx.getUIDbyUsername(username);
      const detail = await rbx.uidDetail(uid);
      return sendOk(res, `Successfully fetched ${username}'s detail!`, detail);
    } catch (err) {
      next(err);
    }
  }

  async getUserAvatarProfile(req, res, next) {
    try {
      const username = requireField(req.query.u);
      const uid = await rbx.getUIDbyUsername(username);
      const [detail, avatar] = await Promise.all([
        rbx.uidDetail(uid),
        rbx.getUserAvatarProfile(uid),
      ]);
      return sendOk(res, `Successfully fetched ${username}'s avatar profile!`, {
        detail,
        avatar,
      });
    } catch (err) {
      next(err);
    }
  }

  async getUserObj3D(req, res, next) {
    try {
      const username = requireField(req.query.u);
      const auth = extractAuthFromReq(req);
      const bundle = await rbx.getUserObjBundle(username, auth);

      let detail = null;
      let avatar = null;
      try {
        const uid = await rbx.getUIDbyUsername(bundle.canonicalName || username);
        [detail, avatar] = await Promise.all([
          rbx.uidDetail(uid),
          rbx.getUserAvatarProfile(uid),
        ]);
      } catch (_) {
        // Optional metadata enrichment if offline or custom cached username
      }

      return sendOk(res, `Successfully loaded 3D OBJ bundle for ${username}!`, {
        ...formatBundleForJson(bundle),
        detail,
        avatar,
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new userController();

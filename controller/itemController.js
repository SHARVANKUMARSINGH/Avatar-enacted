const {
  rbx,
  extractAuthFromReq,
  requireField,
  formatBundleForJson,
  sendOk,
} = require("../lib/controllerUtils.js");

class itemController {
  async getItem3D(req, res, next) {
    try {
      const itemId = requireField(req.query.i);
      const auth = extractAuthFromReq(req);
      const zipData = await rbx.zipItemObjtoBuffer(itemId, auth);

      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename=item_${itemId}.zip`);
      res.send(zipData);
    } catch (err) {
      next(err);
    }
  }

  async getItemDetail(req, res, next) {
    try {
      const itemId = requireField(req.query.i);
      const detail = await rbx.itemDetail(itemId);
      return sendOk(res, `Successfully fetched ${itemId} asset detail!`, detail);
    } catch (err) {
      next(err);
    }
  }

  async getItemObj3D(req, res, next) {
    try {
      const itemId = requireField(req.query.i);
      const auth = extractAuthFromReq(req);
      const bundle = await rbx.getItemObjBundle(itemId, auth);

      let detail = null;
      try {
        detail = await rbx.itemDetail(itemId);
      } catch (_) {
        // Optional metadata enrichment
      }

      return sendOk(res, `Successfully loaded 3D OBJ bundle for item ${itemId}!`, {
        ...formatBundleForJson(bundle),
        detail,
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new itemController();

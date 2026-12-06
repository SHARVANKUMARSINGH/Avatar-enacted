const { rbx, requireField, sendOk } = require("../lib/controllerUtils.js");

class groupController {
  async getDetail(req, res, next) {
    try {
      const gid = requireField(req.query.g);
      const groupDT = await rbx.getGroupDetail(gid);
      return sendOk(res, `Successfully fetched ${gid} group detail!`, groupDT);
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new groupController();

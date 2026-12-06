const { rbx, requireField, sendOk } = require("../lib/controllerUtils.js");

class gameController {
  async getDetail(req, res, next) {
    try {
      const univId = requireField(req.query.u);
      const gameDT = await rbx.getGameDetail(univId);
      return sendOk(res, `Successfully fetched ${univId} game detail!`, gameDT);
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new gameController();

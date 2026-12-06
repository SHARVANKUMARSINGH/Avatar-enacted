const express = require("express");
const app = express.Router();
const { rbx, extractAuthFromReq, sendOk } = require("../../lib/controllerUtils.js");

app.use("/user", require("./user.js"));
app.use("/item", require("./item.js"));
app.use("/group", require("./group.js"));
app.use("/game", require("./game.js"));

app.get("/health", (req, res) => {
  const auth = extractAuthFromReq(req);
  return sendOk(res, "Avatar Enacted API is running", {
    status: "ok",
    robloxAuthConfigured: rbx.hasAuthConfigured(auth),
  });
});

app.get("/samples", async (req, res, next) => {
  try {
    const samples = await rbx.listCachedSamples();
    return sendOk(res, "Loaded cached CDN samples", samples);
  } catch (err) {
    next(err);
  }
});

module.exports = app;

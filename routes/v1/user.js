const express = require("express");
const app = express.Router();

const userController = require("../../controller/userController.js");

app.get("/download3D", userController.getUserAvatar);
app.get("/detail", userController.getUserDetail);
app.get("/avatar", userController.getUserAvatarProfile);
app.get("/obj3d", userController.getUserObj3D);

module.exports = app;

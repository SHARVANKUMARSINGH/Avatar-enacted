require("dotenv").config();

const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");

const RBXException = require("./lib/error.js");
const errorConfig = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "./lib/json/errorCode.json"), "utf8")
);

const PORT = Number(process.env.PORT) || 3000;
const APIORIGIN = process.env.APIORIGIN || "*";
const SERVERNAME = process.env.SERVERNAME || "Avatar Enacted (rblxapi_backend)";

const app = express();

app.set("json spaces", 2);
app.use(
  cors({
    origin: APIORIGIN,
    allowedHeaders: [
      "Origin",
      "X-Requested-With",
      "Content-Type",
      "Accept",
      "x-roblox-api-key",
      "x-roblox-cookie",
      "x-roblox-oauth",
    ],
  })
);

// Explicit static routes for frontend assets & CDN (keeps server source files private)
app.get("/", (req, res) => {
  res.sendFile(path.resolve(__dirname, "./index.html"));
});
app.use("/css", express.static(path.resolve(__dirname, "./css")));
app.use("/js", express.static(path.resolve(__dirname, "./js")));
app.use("/wasm", express.static(path.resolve(__dirname, "./wasm")));
app.use("/vendor", express.static(path.resolve(__dirname, "./vendor")));
app.use("/cdn", express.static(path.resolve(__dirname, "./cdn")));

app.use("/api", require("./routes/api.js"));

app.all("/*", (req, res, next) => {
  next(new RBXException("E_PAGENOTFOUND"));
});

app.use((err, req, res, next) => {
  if (err && err.json != null) {
    return res.status(err.json.error.status).json(err.json);
  }

  const code = "E_SERVER";
  const resp = {
    error: {
      code,
      message: errorConfig.error.code[code][0],
      status: errorConfig.error.code[code][1],
    },
  };
  console.error(err);
  return res.status(resp.error.status).json(resp);
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`${SERVERNAME} running on http://localhost:${PORT}`);
  });
}

module.exports = app;

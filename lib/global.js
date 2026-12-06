function getHashUrl(hash) {
  if (!hash || typeof hash !== "string") {
    return "";
  }
  let st = 31;
  for (let ii = 0; ii < hash.length; ii++) {
    st ^= hash[ii].charCodeAt(0);
  }
  return `https://t${(st % 8).toString()}.rbxcdn.com/${hash}`;
}

function str_replace(find, replace, w) {
  if (typeof w !== "string") {
    return w;
  }
  let out = w;
  for (let i = 0; i < find.length; i++) {
    if (find[i] != null && replace[i] != null) {
      out = out.split(String(find[i])).join(String(replace[i]));
    }
  }
  return out;
}

module.exports = { getHashUrl, str_replace };

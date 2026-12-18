import http from "node:http";

const original = http.Server.prototype.listen;
http.Server.prototype.listen = function patchedListen() {
  globalThis.__vercelCapturedServer = this;
  http.Server.prototype.listen = original;
  return this;
};

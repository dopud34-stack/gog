"use strict";

/* Just enough of Express's Router API to exercise server/routes.js in tests
   (the real `express` package is installed on Railway; this shim only exists for offline testing). */
function Router() {
  const stack = [];
  const add = (method) => (path, ...handlers) => stack.push({ method, path, handlers: handlers.flat() });
  const router = {
    stack,
    get: add("GET"), post: add("POST"), delete: add("DELETE"),
    use(...args) { const handlers = typeof args[0] === "function" ? args : args.slice(1); stack.push({ method: "*", path: null, handlers }); },
  };
  return router;
}
const express = () => { throw new Error("shim"); };
express.Router = Router;
express.json = () => (req, res, next) => next();

function match(route, method, path) {
  if (route.method !== "*" && route.method !== method) return null;
  if (route.path === null) return {};
  const a = route.path.split("/");
  const b = path.split("/");
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(":")) params[a[i].slice(1)] = b[i];
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

async function request(router, method, path, { body, token, ip = "1.1.1.1", headers = {} } = {}) {
  const req = { method, path, body, ip, headers: { ...headers, ...(token ? { authorization: "Bearer " + token } : {}) }, params: {} };
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headersSent: false, headers: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.headers[k] = v; },
      json(b) { this.headersSent = true; resolve({ status: this.statusCode, body: b, headers: this.headers }); return this; },
      sendStatus(c) { this.headersSent = true; resolve({ status: c, body: null }); },
    };
    const handlers = [];
    for (const route of router.stack) {
      const params = match(route, method, path);
      if (params) for (const h of route.handlers) handlers.push({ h, params });
    }
    let i = 0;
    const next = () => {
      const item = handlers[i++];
      if (!item) return resolve({ status: 404, body: null });
      req.params = item.params;
      try { item.h(req, res, next); } catch (e) { resolve({ status: 500, body: { error: String(e) } }); }
    };
    next();
  });
}
module.exports = express;
module.exports.request = request;

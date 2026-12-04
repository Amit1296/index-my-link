const http = require("http");
const fs = require("fs");
const path = require("path");
const { rateLimit } = require("./lib/limits");

const PORT = Number(process.env.PORT || 8123);
const PUBLIC = path.join(__dirname, "public");
const MAX_BODY = 2 * 1024 * 1024;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
const handlers = {
  "/api/settings": require("./api/settings"),
  "/api/submit": require("./api/submit"),
  "/api/check": require("./api/check"),
  "/api/google": require("./api/google"),
  "/api/google-sitemaps": require("./api/google-sitemaps"),
  "/api/indexing": require("./api/indexing"),
  "/api/index-now": require("./api/index-now"),
  "/api/sitemap": require("./api/sitemap"),
  "/api/validate": require("./api/validate"),
  "/api/updates": require("./api/updates"),
};

function readBody(req, res) {
  return new Promise((resolve) => {
    let raw = "";
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        res.setHeader("Connection", "close");
        res.status(413).json({ error: "Request body too large (limit 2 MB)." });
        req.resume();
        resolve(null);
        return;
      }
      raw += chunk;
    });
    req.on("end", () => {
      if (tooLarge) return;
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function decorate(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (value) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(value));
    return res;
  };
}

async function handleRequest(req, res) {
  const url = new URL(req.url, "http://localhost");
  decorate(res);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");

  if (url.pathname === "/api/health") {
    return res.status(200).json({
      ok: true,
      uptimeSeconds: Math.round(process.uptime()),
      now: new Date().toISOString(),
      commit: process.env.RENDER_GIT_COMMIT || null,
    });
  }

  const handler = handlers[url.pathname];
  if (handler) {
    res.setHeader("Cache-Control", "no-store");
    const gate = rateLimit(req, url.pathname);
    if (!gate.ok) {
      res.setHeader("Retry-After", String(gate.retryAfter || 60));
      return res.status(429).json({ error: "Too many requests — wait a minute and try again." });
    }
    const body = await readBody(req, res);
    if (body === null) return;
    req.body = body;
    return handler(req, res).catch((err) => {
      if (!res.headersSent) res.status(500).json({ error: err.message });
    });
  }

  if (req.method === "GET" || req.method === "HEAD") {
    let rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    try {
      rel = decodeURIComponent(rel);
    } catch {
      /* keep the raw path; it will simply 404 */
    }
    const file = path.resolve(PUBLIC, rel);
    const inside = file === PUBLIC || file.startsWith(PUBLIC + path.sep);
    if (inside && TYPES[path.extname(file)] && fs.existsSync(file)) {
      const type = TYPES[path.extname(file)];
      const headers = { "Content-Type": type, "Cache-Control": "no-store" };
      // This console is a private tool, never a page for Google to index.
      if (type.startsWith("text/html")) headers["X-Robots-Tag"] = "noindex, nofollow";
      res.writeHead(200, headers);
      return res.end(req.method === "HEAD" ? undefined : fs.readFileSync(file));
    }
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error("Request failed:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Internal server error" }));
    } else if (!res.writableEnded) {
      res.end();
    }
  });
});

process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err));
process.on("uncaughtException", (err) => console.error("Uncaught exception:", err));

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.log("Already running — open http://127.0.0.1:" + PORT);
    process.exit(0);
  }
  throw err;
});

server.listen(PORT, process.env.RENDER ? "0.0.0.0" : "127.0.0.1", () => {
  console.log("Index My Link listening on port " + PORT);
});

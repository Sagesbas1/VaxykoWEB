const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const port = Number(process.env.PORT) || 3000;
const webRoot = path.join(__dirname, "pag");
const dataDirectory = path.join(__dirname, "data");
const scoresFile = path.join(dataDirectory, "scores.json");
const maxSavedScores = 100;
const maxAcceptedScore = 150;
const pageRoutes = {
  "/sobre-vaxyko": "/html/SobreVaxyko.html",
  "/reliquias": "/html/Reliquias.html",
  "/atrapa-tazas": "/html/AtrapaTazas.html"
};
const canonicalRoutes = {
  "/html/index.html": "/",
  "/html/sobrevaxyko.html": "/sobre-vaxyko",
  "/html/reliquias.html": "/reliquias",
  "/html/atrapatazas.html": "/atrapa-tazas"
};

fs.mkdirSync(dataDirectory, { recursive: true });
if (!fs.existsSync(scoresFile)) fs.writeFileSync(scoresFile, "[]\n", { flag: "wx" });

let scores = JSON.parse(fs.readFileSync(scoresFile, "utf8"));
if (!Array.isArray(scores)) throw new Error("data/scores.json debe contener una lista.");
if (scores.some((entry) =>
  !entry ||
  typeof entry.name !== "string" ||
  !Number.isInteger(entry.score) ||
  typeof entry.createdAt !== "string"
)) {
  throw new Error("data/scores.json contiene una puntuación no válida.");
}

function rankedScores() {
  return [...scores]
    .sort((a, b) => b.score - a.score || a.createdAt.localeCompare(b.createdAt))
    .slice(0, 10);
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 4096) {
      const error = new Error("El cuerpo de la solicitud es demasiado grande.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("El cuerpo debe ser JSON válido.");
    error.statusCode = 400;
    throw error;
  }
}

function saveScores(nextScores) {
  const temporaryFile = scoresFile + ".tmp";
  fs.writeFileSync(temporaryFile, JSON.stringify(nextScores, null, 2) + "\n");
  fs.renameSync(temporaryFile, scoresFile);
}

async function handleScores(request, response) {
  if (request.method === "GET") {
    sendJson(response, 200, { scores: rankedScores() });
    return;
  }

  if (request.method !== "POST") {
    response.setHeader("Allow", "GET, POST");
    sendJson(response, 405, { error: "Método no permitido." });
    return;
  }

  let entry;
  try {
    const body = await readJsonBody(request);
    const name = body && typeof body.name === "string" ? body.name.trim() : "";
    const nameLength = Array.from(name).length;
    const score = body && body.score;

    if (!nameLength || nameLength > 16 || /[\u0000-\u001f]/.test(name)) {
      sendJson(response, 400, { error: "El nombre debe tener entre 1 y 16 caracteres." });
      return;
    }
    if (!Number.isInteger(score) || score < 0 || score > maxAcceptedScore) {
      sendJson(response, 400, { error: "La puntuación no es válida." });
      return;
    }

    entry = { id: randomUUID(), name, score, createdAt: new Date().toISOString() };
  } catch (error) {
    if (error.statusCode) {
      sendJson(response, error.statusCode, { error: error.message });
      return;
    }
    throw error;
  }

  const nextScores = [...scores, entry]
    .sort((a, b) => b.score - a.score || a.createdAt.localeCompare(b.createdAt))
    .slice(0, maxSavedScores);
  saveScores(nextScores);
  scores = nextScores;
  sendJson(response, 201, { score: entry, scores: rankedScores() });
}

function serveStatic(request, response, pathname) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    sendJson(response, 405, { error: "Método no permitido." });
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(response, 400, { error: "La ruta no es válida." });
    return;
  }
  decodedPath = pageRoutes[decodedPath.toLowerCase()] || decodedPath;
  if (decodedPath === "/") decodedPath = "/html/index.html";

  const filePath = path.resolve(webRoot, "." + decodedPath);
  if (filePath !== webRoot && !filePath.startsWith(webRoot + path.sep)) {
    sendJson(response, 403, { error: "Acceso denegado." });
    return;
  }

  let fileInfo;
  try {
    fileInfo = fs.statSync(filePath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      sendJson(response, 404, { error: "No se encontró el recurso." });
      return;
    }
    throw error;
  }
  if (!fileInfo.isFile()) {
    sendJson(response, 404, { error: "No se encontró el recurso." });
    return;
  }

  const contentTypes = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".webp": "image/webp"
  };
  response.writeHead(200, {
    "Content-Type": contentTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    "Content-Length": fileInfo.size,
    "X-Content-Type-Options": "nosniff"
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }

  fs.createReadStream(filePath).pipe(response);
}

const server = http.createServer((request, response) => {
  let requestUrl;
  try {
    requestUrl = new URL(request.url, "http://localhost");
  } catch {
    sendJson(response, 400, { error: "La solicitud no es válida." });
    return;
  }

  const canonicalPath = canonicalRoutes[requestUrl.pathname.toLowerCase()];
  if (canonicalPath && (request.method === "GET" || request.method === "HEAD")) {
    response.writeHead(301, {
      Location: canonicalPath + requestUrl.search,
      "Cache-Control": "public, max-age=3600"
    });
    response.end();
    return;
  }

  if (requestUrl.pathname === "/api/scores") {
    handleScores(request, response).catch((error) => {
      console.error("Error en la API de puntuaciones:", error);
      if (!response.headersSent) sendJson(response, 500, { error: "Error interno del servidor." });
      else response.destroy(error);
    });
    return;
  }

  if (requestUrl.pathname.startsWith("/api/")) {
    sendJson(response, 404, { error: "No se encontró la ruta de API." });
    return;
  }

  try {
    serveStatic(request, response, requestUrl.pathname);
  } catch (error) {
    console.error("Error al servir el sitio:", error);
    if (!response.headersSent) sendJson(response, 500, { error: "Error interno del servidor." });
    else response.destroy(error);
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Vaxyko está disponible en http://localhost:${port}`);
});

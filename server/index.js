import express from "express";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createStore, Problem, ROLES } from "./domain.js";

export function createApp(store) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "200kb" }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/state", (_req, res) => res.json(store.state()));
  app.get("/api/orders/:id/history", (req, res) =>
    res.json(store.history(req.params.id)),
  );
  app.get("/api/lots/:id/trace", (req, res) =>
    res.json(store.trace(req.params.id, req.query.direction ?? "backward")),
  );
  app.use("/api", (req, _res, next) => {
    const role = req.get("x-simulation-role");
    if (!ROLES.includes(role))
      return next(new Problem("請先選擇作業角色", 400));
    if (
      req.method === "POST" &&
      (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
    )
      return next(new Problem("請提供有效的操作資料", 400));
    req.role = role;
    next();
  });
  app.post("/api/boms", (req, res) =>
    res.status(201).json(store.createBom(req.body, req.role)),
  );
  app.post("/api/boms/:id/save", (req, res) =>
    res.json(store.createBom(req.body, req.role, req.params.id)),
  );
  for (const action of ["submit", "approve"])
    app.post(`/api/boms/:id/${action}`, (req, res) =>
      res.json(store.bomAction(req.params.id, action, req.role)),
    );
  app.post("/api/orders", (req, res) =>
    res.status(201).json(store.openOrder(req.body, req.role)),
  );
  app.post("/api/orders/:id/records", (req, res) =>
    res.status(201).json(store.submitRecord(req.params.id, req.body, req.role)),
  );
  for (const action of ["confirm", "return"])
    app.post(`/api/records/:id/${action}`, (req, res) =>
      res.json(store.recordAction(req.params.id, action, req.body, req.role)),
    );
  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "找不到此操作" }),
  );
  const publicDirectory = fileURLToPath(new URL("../public/", import.meta.url));
  app.use(express.static(publicDirectory));
  app.use((error, _req, res, _next) => {
    if (error instanceof Problem)
      return res
        .status(error.status)
        .json({ error: error.message, ...error.details });
    if (error.type === "entity.parse.failed")
      return res.status(400).json({ error: "資料格式不正確" });
    if (String(error.code).startsWith("ERR_SQLITE_CONSTRAINT"))
      return res.status(409).json({ error: "資料衝突，請重新載入後再試" });
    console.error(error);
    res.status(500).json({ error: "儲存失敗，請重新載入後再試" });
  });
  return app;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const store = createStore(
    process.env.DB_PATH ??
      fileURLToPath(new URL("../data/tracelab.sqlite", import.meta.url)),
  );
  const port = Number(process.env.PORT ?? 3000);
  createApp(store).listen(port, "0.0.0.0", () =>
    console.log(`TraceLab listening on ${port}`),
  );
}

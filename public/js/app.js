import { h, icon, roleNames, button, showError } from "./ui.js";
import { ordersPage } from "./orders.js";
import { bomsPage } from "./boms.js";
import { productionPage } from "./production.js";
import { tracePage } from "./trace.js";

const navigation = [
  ["boms", "BOM 維護", "boxes"],
  ["orders", "製令", "orders"],
  ["production", "生產登錄", "factory"],
  ["trace", "批號追溯", "trace"],
];
let state;
let role = sessionStorage.getItem("tracelab-role") ?? "planner";
if (!Object.hasOwn(roleNames, role)) role = "planner";
let toastTimer;
const app = document.getElementById("app");

async function api(path, body) {
  const response = await fetch(`/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      "x-simulation-role": role,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error ?? "操作失敗");
    error.details = result;
    throw error;
  }
  return result;
}

function notify(message) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  const toast = h("div", { className: "toast", role: "status" }, message);
  document.body.append(toast);
  toastTimer = setTimeout(() => toast.remove(), 4500);
}

async function refresh() {
  state = await api("/state");
  render();
}

function render() {
  const page = location.hash.slice(1).split("?")[0] || "orders";
  const active = navigation.find(([id]) => id === page) ?? navigation[1];
  const roleSelect = h(
    "select",
    {
      "aria-label": "作業角色",
      value: role,
      onChange: (event) => {
        role = event.target.value;
        sessionStorage.setItem("tracelab-role", role);
        render();
      },
    },
    Object.entries(roleNames).map(([value, label]) =>
      h("option", { value }, label),
    ),
  );
  const sidebar = h(
    "aside",
    { className: "sidebar" },
    h(
      "a",
      { className: "brand", href: "#orders" },
      icon("leaf"),
      h("span", {}, "溯源 ", h("b", {}, "TraceLab")),
    ),
    h(
      "nav",
      {},
      navigation.map(([id, label, symbol]) =>
        h(
          "a",
          {
            href: `#${id}`,
            className: active[0] === id ? "selected" : "",
            "aria-current": active[0] === id ? "page" : undefined,
          },
          icon(symbol),
          label,
        ),
      ),
    ),
    h(
      "div",
      { className: "sidebar-bottom" },
      h("span", {}, icon("flask"), "實驗環境"),
      h("a", { href: "#trace" }, icon("database"), "範例資料"),
    ),
  );
  const context = {
    state,
    role,
    api,
    refresh,
    notify,
    item: (id) => state.items.find((item) => item.id === Number(id)),
    lot: (id) => state.lots.find((lot) => lot.id === Number(id)),
  };
  const pages = {
    orders: ordersPage,
    boms: bomsPage,
    production: productionPage,
    trace: tracePage,
  };
  const workspace = h(
    "div",
    { className: "workspace" },
    h(
      "header",
      { className: "topbar" },
      h(
        "div",
        { className: "breadcrumb" },
        "生產管理",
        h("span", {}, "/"),
        h("strong", {}, active[1]),
      ),
      h("label", { className: "role-select" }, "作業角色", roleSelect),
    ),
    h("main", { className: "main-content" }, pages[active[0]](context)),
    h(
      "footer",
      { className: "workspace-footer" },
      "TraceLab 食品追蹤追溯模擬",
      h("span", {}, "重量單位 kg · 台灣時間 UTC+8"),
    ),
  );
  app.replaceChildren(h("div", { className: "app-shell" }, sidebar, workspace));
}

async function boot() {
  try {
    await refresh();
  } catch (error) {
    const message = h("p", { role: "alert" });
    showError(message, error);
    app.replaceChildren(
      h(
        "main",
        { className: "loading" },
        h("h1", {}, "溯源 TraceLab"),
        message,
        button("重新連線", boot),
      ),
    );
  }
}

window.addEventListener("hashchange", () => {
  if (state) boot();
});
boot();

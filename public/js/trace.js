import {
  h,
  heading,
  select,
  filters,
  qty,
  typeNames,
  icon,
  hint,
  empty,
  errorBox,
  showError,
} from "./ui.js";
export function tracePage(ctx) {
  const initial =
    Number(new URLSearchParams(location.hash.split("?")[1]).get("lot")) || 7;
  let direction = "backward",
    ticket = 0;
  const lotSelect = select(
    "查詢批號",
    initial,
    ctx.state.lots.map((lot) => [
      lot.id,
      `${lot.code} · ${ctx.item(lot.item_id).name}`,
    ]),
    load,
  );
  const directionLabel = h("div", { className: "trace-direction" }),
    canvas = h("div", { className: "trace-canvas" }),
    error = errorBox();
  async function load() {
    const current = ++ticket;
    error.hidden = true;
    canvas.replaceChildren(empty("正在查詢批次關聯…"));
    directionLabel.replaceChildren(
      icon("trace"),
      direction === "backward" ? "從產出查回投入來源" : "從來源查出使用去向",
      h("span", {}, "採各製令最新已確認紀錄"),
    );
    try {
      const node = await ctx.api(
        `/lots/${lotSelect.value}/trace?direction=${direction}`,
      );
      if (current !== ticket) return;
      canvas.replaceChildren(branch(ctx, node, 0));
      if (!node.children.length)
        canvas.append(
          empty(
            !node.confirmed
              ? "此產出尚未經主管確認，確認後可查詢來源。"
              : direction === "backward"
                ? "已到原料來源，或此批次沒有投入關聯。"
                : "尚未有已確認的後續使用紀錄。",
          ),
        );
    } catch (failure) {
      if (current === ticket) {
        canvas.replaceChildren();
        showError(error, failure);
      }
    }
  }
  load();
  return h(
    "div",
    {},
    heading("批號追溯", "沿著實際生產紀錄，查看每一批的來源與去向。"),
    h(
      "div",
      { className: "trace-toolbar" },
      h("label", {}, "查詢批號", lotSelect),
      filters(
        [
          ["backward", "向後追溯來源"],
          ["forward", "向前追蹤去向"],
        ],
        (value) => {
          direction = value;
          load();
        },
        direction,
      ),
    ),
    directionLabel,
    error,
    canvas,
    hint(
      "分裝容器沿用同一批號。相同來源出現在多條生產路徑時，會分別顯示各路徑用量。",
    ),
  );
}
function branch(ctx, node, depth) {
  const order = ctx.state.orders.find((order) => order.id === node.order_id);
  const correcting =
    order?.confirmed && order.latest?.id !== order.confirmed.id;
  const content = h(
    "div",
    { className: "node-content" },
    h("span", { className: "muted" }, typeNames[node.item.type]),
    h("h2", {}, node.item.name),
    h("strong", { className: "mono" }, node.code),
    node.supplier
      ? h(
          "p",
          {},
          `${node.supplier} · ${node.source_reference}`,
          h("br"),
          `進貨 ${node.received_on} · 有效 ${node.expires_on}`,
        )
      : h(
          "p",
          {},
          `${order?.code ?? ""} · ${qty(node.quantity)} kg ${node.confirmed ? "已確認產出" : "待確認產出"}`,
        ),
    correcting
      ? h("p", { className: "amber" }, "更正中，呈現前次已確認資料")
      : null,
  );
  return h(
    "div",
    { className: `trace-branch depth-${Math.min(depth, 2)}` },
    h(
      "article",
      { className: `trace-node ${depth === 0 ? "root" : ""}` },
      h(
        "div",
        { className: "node-icon" },
        icon(
          node.item.type === "raw"
            ? "leaf"
            : node.item.type === "semi"
              ? "factory"
              : "boxes",
        ),
      ),
      content,
      order
        ? h(
            "a",
            {
              className: "text-link node-action",
              href: `#production?order=${order.id}`,
            },
            "生產紀錄",
            icon("arrow"),
          )
        : null,
    ),
    node.children.length
      ? h(
          "div",
          { className: "trace-children" },
          node.children.map((edge) =>
            h(
              "div",
              { className: "trace-edge" },
              h(
                "div",
                { className: "edge-label" },
                `↓ 投入 ${qty(edge.quantity)} kg`,
              ),
              branch(ctx, edge.node, depth + 1),
            ),
          ),
        )
      : null,
  );
}

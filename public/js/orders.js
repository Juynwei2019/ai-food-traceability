import {
  h,
  button,
  heading,
  search,
  filters,
  statusOptions,
  statusOf,
  table,
  badge,
  facts,
  materials,
  traceLink,
  qty,
  time,
  typeNames,
  modal,
  field,
  select,
  weightInput,
  input,
  errorBox,
  operation,
  hint,
  showError,
} from "./ui.js";
export function ordersPage(ctx) {
  let selected =
    Number(new URLSearchParams(location.hash.split("?")[1]).get("order")) || 6;
  let query = "",
    filter = "all";
  const content = h("div");
  function render() {
    const rows = ctx.state.orders.filter(
      (order) =>
        (filter === "all" || statusOf(order) === filter) &&
        `${order.code} ${ctx.item(order.item_id).name}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
    const current = rows.find((order) => order.id === selected) ?? rows[0];
    const list = table(
      ["製令編號", "生產品項", "類型", "目標產量", "BOM", "狀態"],
      rows.map((order) =>
        h(
          "tr",
          { className: current?.id === order.id ? "selected-row" : "" },
          h(
            "td",
            {},
            h(
              "button",
              {
                className: "row-button mono",
                onClick: () => {
                  selected = order.id;
                  render();
                },
              },
              order.code,
            ),
          ),
          h("td", {}, ctx.item(order.item_id).name),
          h(
            "td",
            { className: "muted" },
            typeNames[ctx.item(order.item_id).type],
          ),
          h("td", { className: "numeric" }, `${qty(order.target)} kg`),
          h(
            "td",
            {},
            `V${ctx.state.boms.find((bom) => bom.id === order.bom_id).version}`,
          ),
          h("td", {}, badge(statusOf(order))),
        ),
      ),
    );
    content.replaceChildren(list);
    if (!current) return;
    const bom = ctx.state.boms.find((bom) => bom.id === current.bom_id);
    content.append(
      h(
        "div",
        { className: "detail-grid" },
        h(
          "section",
          { className: "panel" },
          h(
            "div",
            { className: "section-heading" },
            h("h2", { className: "mono green" }, current.code),
          ),
          facts([
            ["目標產量", `${qty(current.target)} kg`],
            ["生產單位", current.unit],
            ["開立時間", time(current.opened_at)],
            ["配方版本", `V${bom.version}`],
          ]),
          h(
            "h3",
            {},
            "理論用料 ",
            h("span", { className: "muted" }, `依 BOM V${bom.version}`),
          ),
          materials(ctx, current.materials),
        ),
        h(
          "section",
          { className: "panel output-panel" },
          h("h2", {}, "產出批號"),
          h(
            "div",
            { className: "lot-strip" },
            h("strong", { className: "mono" }, current.lot.code),
            traceLink(current.lot.id),
          ),
          facts([
            ["生產品項", ctx.item(current.item_id).name],
            [
              "確認產出",
              current.confirmed
                ? `${qty(current.confirmed.output)} kg`
                : "尚未確認",
            ],
          ]),
          h(
            "div",
            { className: "next-action" },
            h(
              "p",
              {},
              current.latest?.status === "pending"
                ? "投入與產出資料已送出，等待生產主管核對。"
                : current.confirmed
                  ? "生產紀錄已確認，可查詢批次來源與去向。"
                  : "生產完成後，依紙本登錄實際投入與產出重量。",
            ),
            h(
              "a",
              {
                className: "button secondary",
                href: `#production?order=${current.id}`,
              },
              "前往生產登錄",
            ),
          ),
        ),
      ),
    );
  }
  render();
  return h(
    "div",
    {},
    heading(
      "製令",
      "檢視生產任務與配方用料。",
      ctx.role === "planner"
        ? button("開立製令", () => createOrder(ctx), true, "plus")
        : null,
    ),
    h(
      "div",
      { className: "toolbar" },
      search("製令編號、品名", (value) => {
        query = value;
        render();
      }),
      filters(statusOptions, (value) => {
        filter = value;
        render();
      }),
    ),
    content,
  );
}
async function createOrder(ctx) {
  const dialog = modal("開立製令");
  let fresh;
  try {
    fresh = await ctx.api("/state");
  } catch (error) {
    dialog.body.append(
      h("p", { className: "error", role: "alert" }, error.message),
    );
    return;
  }
  let warning = null;
  const product = select(
    "生產品項",
    5,
    fresh.items
      .filter((item) => item.type !== "raw")
      .map((item) => [item.id, item.name]),
    () => {
      warning = null;
      error.hidden = true;
      update();
    },
  );
  const target = weightInput("目標產量", "30");
  const unit = input("生產單位", "包裝組", { required: true, maxlength: 60 });
  const version = h("div", { className: "readonly" }),
    theory = h("div"),
    warningBox = h("div"),
    error = errorBox();
  const form = h(
    "form",
    {},
    field("生產品項", product),
    field(
      "目標產量",
      h("div", { className: "input-unit" }, target, h("span", {}, "kg")),
    ),
    field("生產單位", unit),
    field("BOM 版本", version),
    h("h3", {}, "理論用料"),
    theory,
    hint("配方與理論用料會保存於此製令。"),
    warningBox,
    error,
  );
  const save = h("button", { className: "primary", type: "submit" }, "開立");
  function chosen() {
    return fresh.boms.find(
      (bom) => bom.item_id === Number(product.value) && bom.active,
    );
  }
  function update() {
    const bom = chosen();
    version.textContent = bom
      ? `V${bom.version} · ${time(bom.effectiveAt)} 生效`
      : "目前沒有已生效配方";
    theory.replaceChildren(
      ...(bom
        ? [
            materials(
              ctx,
              bom.lines.map((line) => ({
                ...line,
                quantity: (Number(target.value) / bom.base) * line.quantity,
              })),
            ),
          ]
        : []),
    );
    save.disabled = !bom;
  }
  target.addEventListener("input", update);
  update();
  function warnVersion(details) {
    warning = details;
    warningBox.replaceChildren(
      h(
        "div",
        { className: "notice" },
        h("strong", {}, "BOM 版本已更新"),
        h(
          "p",
          {},
          `上一張製令使用 V${fresh.boms.find((bom) => bom.id === warning.previousBomId)?.version}，本次使用 V${chosen()?.version}。請檢視上方理論用料。`,
        ),
      ),
    );
    save.textContent = "確認新版並開立";
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    operation(save, error, async () => {
      const previous = fresh.orders.find(
        (order) => order.item_id === Number(product.value),
      );
      if (!warning && previous && previous.bom_id !== chosen()?.id) {
        warnVersion({
          previousOrderId: previous.id,
          previousBomId: previous.bom_id,
        });
        return;
      }
      try {
        const result = await ctx.api("/orders", {
          item_id: Number(product.value),
          bom_id: chosen()?.id,
          target: target.value,
          unit: unit.value,
          acknowledged: Boolean(warning),
          previous_order_id: warning?.previousOrderId,
        });
        await ctx.refresh();
        dialog.close();
        ctx.notify(`製令 ${result.code} 已開立`);
      } catch (failure) {
        if (failure.details?.versionChanged) {
          fresh = await ctx.api("/state");
          update();
          warnVersion(failure.details);
        } else {
          warning = null;
          warningBox.replaceChildren();
          fresh = await ctx.api("/state");
          update();
        }
        throw failure;
      }
    });
  });
  save.setAttribute("form", "order-form");
  form.id = "order-form";
  dialog.body.append(form);
  dialog.footer.append(button("取消", dialog.close), save);
}

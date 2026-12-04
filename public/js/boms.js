import {
  h,
  button,
  heading,
  search,
  table,
  badge,
  facts,
  materials,
  qty,
  time,
  modal,
  field,
  select,
  weightInput,
  input,
  errorBox,
  operation,
  hint,
  localTime,
  toISO,
} from "./ui.js";
function status(bom, now) {
  if (bom.active) return "active";
  if (bom.status === "pending") return "bom_pending";
  if (bom.status === "draft") return "draft";
  return bom.effectiveAt > now ? "scheduled" : "historical";
}
export function bomsPage(ctx) {
  let query = "",
    selected = 3;
  const content = h("div"),
    error = errorBox();
  function render() {
    const rows = ctx.state.boms.filter((bom) =>
      `${ctx.item(bom.item_id).code} ${ctx.item(bom.item_id).name}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    );
    const current = rows.find((bom) => bom.id === selected) ?? rows[0];
    content.replaceChildren(
      table(
        ["生產品項", "版本", "基準產量", "指定生效時間", "狀態"],
        rows.map((bom) =>
          h(
            "tr",
            { className: bom.id === current?.id ? "selected-row" : "" },
            h(
              "td",
              {},
              h(
                "button",
                {
                  className: "row-button",
                  onClick: () => {
                    selected = bom.id;
                    render();
                  },
                },
                ctx.item(bom.item_id).name,
              ),
              h("small", {}, ctx.item(bom.item_id).code),
            ),
            h("td", {}, `V${bom.version}`),
            h("td", { className: "numeric" }, `${qty(bom.base)} kg`),
            h("td", {}, time(bom.scheduled_at)),
            h("td", {}, badge(status(bom, ctx.state.now))),
          ),
        ),
      ),
    );
    if (!current) return;
    const actions = h("div", { className: "button-group" });
    if (ctx.role === "planner") {
      actions.append(button("複製為新版", () => bomForm(ctx, current)));
      if (current.status === "draft")
        actions.append(button("修改草稿", () => bomForm(ctx, current, true)));
    }
    function action(action, label, message) {
      const control = button(
        label,
        () =>
          operation(control, error, async () => {
            await ctx.api(`/boms/${current.id}/${action}`, {});
            await ctx.refresh();
            ctx.notify(message);
          }),
        true,
        action === "approve" ? "check" : undefined,
      );
      actions.append(control);
    }
    if (ctx.role === "planner" && current.status === "draft")
      action("submit", "送主管核准", "配方已送主管核准");
    if (ctx.role === "supervisor" && current.status === "pending")
      action("approve", "核准配方", "配方已核准");
    content.append(
      h(
        "section",
        { className: "panel recipe-detail" },
        h(
          "div",
          { className: "section-heading" },
          h(
            "h2",
            {},
            ctx.item(current.item_id).name,
            h("span", { className: "version" }, `V${current.version}`),
          ),
          actions,
        ),
        facts([
          ["基準產量", `${qty(current.base)} kg`],
          ["實際生效時間", time(current.effectiveAt)],
          ["配方說明", current.reason],
        ]),
        materials(ctx, current.lines),
        hint("理論用量不包含加工耗損。已開立的製令保留原版本與用量。"),
      ),
    );
  }
  render();
  return h(
    "div",
    {},
    heading(
      "BOM 維護",
      "管理配方版本、理論用量與生效時間。",
      ctx.role === "planner"
        ? button("建立配方", () => bomForm(ctx), true, "plus")
        : null,
    ),
    h(
      "div",
      { className: "toolbar" },
      search("品項代碼、品名", (value) => {
        query = value;
        render();
      }),
      h(
        "span",
        { className: "toolbar-note" },
        `共 ${ctx.state.boms.length} 個配方版本`,
      ),
    ),
    error,
    content,
  );
}
function bomForm(ctx, source, editing = false) {
  const dialog = modal(
    editing ? "修改配方草稿" : source ? "建立配方新版本" : "建立配方",
  );
  const product = select(
    "生產品項",
    source?.item_id ?? 5,
    ctx.state.items
      .filter((item) => item.type !== "raw")
      .map((item) => [item.id, item.name]),
    () => {
      lines = [{ item_id: 1, quantity: "10" }];
      renderLines();
    },
  );
  const base = weightInput("基準產量", source?.base ?? "10");
  const scheduled = input(
    "指定生效時間",
    editing
      ? new Date(Date.parse(source.scheduled_at) + 8 * 3600_000)
          .toISOString()
          .slice(0, 23)
      : localTime(),
    { type: "datetime-local", step: "0.001", required: true },
  );
  if (editing) product.disabled = true;
  const reason = h(
    "textarea",
    {
      "aria-label": "配方說明／變更原因",
      required: true,
      maxlength: 200,
      rows: 2,
    },
    editing ? source.reason : "",
  );
  let lines = source?.lines.map((line) => ({
    ...line,
    quantity: String(line.quantity),
  })) ?? [
    { item_id: 3, quantity: "4" },
    { item_id: 4, quantity: "6" },
  ];
  const rows = h("div", { className: "material-form" }),
    error = errorBox();
  const options = () =>
    ctx.state.items.filter(
      (item) => item.type !== "finished" && item.id !== Number(product.value),
    );
  function renderLines() {
    rows.replaceChildren(
      ...lines.map((line, index) => {
        const material = select(
          `物料 ${index + 1}`,
          line.item_id,
          options().map((item) => [item.id, item.name]),
          (event) => {
            line.item_id = Number(event.target.value);
          },
        );
        const amount = weightInput(`理論重量 ${index + 1}`, line.quantity);
        amount.addEventListener("input", () => {
          line.quantity = amount.value;
        });
        const remove = button("移除", () => {
          lines.splice(index, 1);
          renderLines();
        });
        remove.className = "remove";
        remove.disabled = lines.length === 1;
        remove.setAttribute("aria-label", `移除物料 ${index + 1}`);
        return h(
          "div",
          { className: "material-row" },
          h("label", {}, "物料", material),
          h("label", {}, "理論重量（kg）", amount),
          remove,
        );
      }),
    );
  }
  renderLines();
  const add = button(
    "加入物料",
    () => {
      lines.push({
        item_id:
          options().find(
            (item) => !lines.some((line) => line.item_id === item.id),
          )?.id ?? options()[0].id,
        quantity: "",
      });
      renderLines();
    },
    false,
    "plus",
  );
  add.className = "text-link";
  const form = h(
    "form",
    { id: "bom-form" },
    field("生產品項", product),
    field("基準產量（kg）", base),
    field("指定生效時間（台灣時間）", scheduled),
    field("配方說明／變更原因", reason),
    h("h3", {}, "物料理論用量"),
    rows,
    add,
    error,
  );
  const save = h(
    "button",
    { type: "submit", form: "bom-form", className: "primary" },
    "儲存草稿",
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    operation(save, error, async () => {
      await ctx.api(editing ? `/boms/${source.id}/save` : "/boms", {
        item_id: Number(product.value),
        base: base.value,
        scheduled_at: toISO(scheduled.value),
        reason: reason.value,
        lines,
      });
      await ctx.refresh();
      dialog.close();
      ctx.notify(editing ? "配方草稿已更新" : "配方草稿已建立");
    });
  });
  dialog.body.append(form);
  dialog.footer.append(button("取消", dialog.close), save);
}

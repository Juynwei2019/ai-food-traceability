import {
  h,
  button,
  heading,
  search,
  filters,
  statusOptions,
  statusOf,
  badge,
  facts,
  table,
  traceLink,
  qty,
  time,
  roleNames,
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
  empty,
  showError,
} from "./ui.js";
export function productionPage(ctx) {
  let selected =
      Number(new URLSearchParams(location.hash.split("?")[1]).get("order")) ||
      6,
    query = "",
    filter = "all";
  const content = h("div", { className: "production-layout" });
  function render() {
    const rows = ctx.state.orders.filter(
      (order) =>
        (filter === "all" || statusOf(order) === filter) &&
        `${order.code} ${ctx.item(order.item_id).name}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
    const current = rows.find((order) => order.id === selected) ?? rows[0];
    const list = h(
      "section",
      { className: "order-list", "aria-label": "生產製令" },
      rows.map((order) =>
        h(
          "button",
          {
            className: `order-list-item ${order.id === current?.id ? "active" : ""}`,
            onClick: () => {
              selected = order.id;
              render();
            },
          },
          h("span", { className: "mono" }, order.code),
          h("strong", {}, ctx.item(order.item_id).name),
          h(
            "span",
            { className: "list-bottom" },
            `${qty(order.target)} kg`,
            badge(statusOf(order)),
          ),
        ),
      ),
    );
    if (!rows.length) list.append(empty("沒有符合條件的製令"));
    content.replaceChildren(list);
    if (!current) return;
    const record = current.latest,
      error = errorBox();
    const detail = h(
      "section",
      { className: "panel production-detail" },
      h(
        "div",
        { className: "section-heading" },
        h(
          "div",
          {},
          h("h2", {}, ctx.item(current.item_id).name),
          h(
            "p",
            { className: "mono muted" },
            `${current.code} · ${current.unit}`,
          ),
        ),
        button("歷程", () => history(ctx, current), false, "history"),
      ),
      facts([
        ["產出批號", current.lot.code],
        ["目標產量", `${qty(current.target)} kg`],
        ["實際產出", record ? `${qty(record.output)} kg` : "待登錄"],
        ["紀錄狀態", badge(statusOf(current))],
      ]),
    );
    if (record) {
      detail.append(
        h(
          "div",
          { className: "section-heading slim" },
          h("h3", {}, "實際投入明細"),
          h("span", { className: "muted" }, `第 ${record.revision} 版紀錄`),
        ),
        table(
          ["投入物料", "來源批號", "實際投入"],
          record.inputs.map((line) => {
            const lot = ctx.lot(line.lot_id);
            return [
              ctx.item(lot.item_id).name,
              h(
                "a",
                { href: `#trace?lot=${lot.id}`, className: "mono text-link" },
                lot.code,
              ),
              `${qty(line.quantity)} kg`,
            ];
          }),
          true,
        ),
        hint(
          `完工時間 ${time(record.completed_at)} · 登錄角色 ${roleNames[record.entered_role]}`,
        ),
      );
      if (record.reason)
        detail.append(
          h(
            "div",
            { className: "notice" },
            h("strong", {}, "本次修改原因"),
            h("p", {}, record.reason),
          ),
        );
      if (current.confirmed && record.id !== current.confirmed.id)
        detail.append(
          h(
            "div",
            { className: "notice" },
            `目前追溯查詢仍採用已確認的第 ${current.confirmed.revision} 版紀錄。`,
          ),
        );
    } else
      detail.append(
        empty(
          "尚未登錄生產資料。生產完成後，請依紙本填入各批號實際投入量與產出重量。",
        ),
      );
    const actions = h("div", { className: "record-actions" });
    if (ctx.role === "clerk" && record?.status !== "pending")
      actions.append(
        button(
          record ? "更正並重新送確認" : "登錄投入與產出",
          () => recordForm(ctx, current),
          true,
          record ? "orders" : "plus",
        ),
      );
    else if (ctx.role === "supervisor" && record?.status === "pending") {
      const confirm = button(
        "確認紀錄",
        () =>
          operation(confirm, error, async () => {
            await ctx.api(`/records/${record.id}/confirm`, {});
            await ctx.refresh();
            ctx.notify("投入與產出紀錄已確認");
          }),
        true,
        "check",
      );
      const reason = input("退回原因", "", {
        placeholder: "填寫退回原因",
        maxlength: 200,
      });
      const returnButton = button("退回", () =>
        operation(returnButton, error, async () => {
          await ctx.api(`/records/${record.id}/return`, {
            reason: reason.value,
          });
          await ctx.refresh();
          ctx.notify("紀錄已退回行政人員");
        }),
      );
      actions.append(
        confirm,
        h("div", { className: "return-control" }, reason, returnButton),
      );
    } else
      actions.append(
        hint(
          record?.status === "pending"
            ? "切換為「生產主管」可核對確認或退回。"
            : "切換為「行政人員」可登錄或更正。",
        ),
      );
    actions.append(traceLink(current.lot.id));
    detail.append(error, actions);
    content.append(detail);
  }
  render();
  return h(
    "div",
    {},
    heading("生產登錄", "依紙本彙總投入與產出，完成主管核對。"),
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
function recordForm(ctx, order) {
  const dialog = modal(order.latest ? "更正生產紀錄" : "登錄投入與產出", true);
  const output = weightInput(
    "實際產出重量（kg）",
    order.latest?.output ?? order.target,
    true,
  );
  const completed = input("完工時間（台灣時間）", localTime(), {
    type: "datetime-local",
    step: "0.001",
    required: true,
  });
  const reason = h("textarea", {
    "aria-label": "修改原因",
    rows: 3,
    maxlength: 200,
    required: true,
  });
  const available = ctx.state.lots.filter(
    (lot) =>
      lot.available &&
      ctx.item(lot.item_id).type !== "finished" &&
      lot.order_id !== order.id,
  );
  let inputs =
    order.latest?.inputs.map((line) => ({
      ...line,
      quantity: String(line.quantity),
    })) ??
    order.materials.map((line) => ({
      lot_id:
        available.find((lot) => lot.item_id === line.item_id)?.id ??
        available[0]?.id ??
        0,
      quantity: String(line.quantity),
    }));
  const rows = h("div", { className: "material-form" }),
    error = errorBox();
  function renderLines() {
    rows.replaceChildren(
      ...inputs.map((line, index) => {
        const lot = select(
          `投入批號 ${index + 1}`,
          line.lot_id,
          available.map((lot) => [
            lot.id,
            `${ctx.item(lot.item_id).name} · ${lot.code}`,
          ]),
          (event) => {
            line.lot_id = Number(event.target.value);
          },
        );
        const amount = weightInput(`實際投入 ${index + 1}`, line.quantity);
        amount.addEventListener("input", () => {
          line.quantity = amount.value;
        });
        const remove = button("移除", () => {
          inputs.splice(index, 1);
          renderLines();
        });
        remove.className = "remove";
        remove.disabled = inputs.length === 1;
        remove.setAttribute("aria-label", `移除投入 ${index + 1}`);
        return h(
          "div",
          { className: "material-row" },
          h("label", {}, "物料與批號", lot),
          h("label", {}, "實際投入（kg）", amount),
          remove,
        );
      }),
    );
  }
  renderLines();
  const add = button(
    "加入投入批號",
    () => {
      inputs.push({
        lot_id:
          available.find(
            (lot) => !inputs.some((line) => line.lot_id === lot.id),
          )?.id ??
          available[0]?.id ??
          0,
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
    { id: "record-form" },
    h(
      "p",
      { className: "form-context" },
      h("strong", {}, order.code),
      `　${ctx.item(order.item_id).name} · 產出批號 ${order.lot.code}`,
    ),
    h(
      "div",
      { className: "two-fields" },
      field("實際產出重量（kg）", output),
      field("完工時間（台灣時間）", completed),
    ),
    h("h3", {}, "實際投入量"),
    hint("請核對紙本填寫。預填數量採製令理論用料，同一批號合計一筆。"),
    rows,
    add,
    order.latest ? field("修改原因", reason) : null,
    error,
  );
  const save = h(
    "button",
    { className: "primary", type: "submit", form: "record-form" },
    "送主管確認",
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    operation(save, error, async () => {
      await ctx.api(`/orders/${order.id}/records`, {
        output: output.value,
        completed_at: toISO(completed.value),
        inputs,
        reason: reason.value,
        expected_record_id: order.latest?.id ?? null,
      });
      await ctx.refresh();
      dialog.close();
      ctx.notify("生產紀錄已送主管確認");
    });
  });
  dialog.body.append(form);
  dialog.footer.append(button("取消", dialog.close), save);
}
function snapshot(ctx, snapshot, title) {
  const section = h("section", {}, h("h4", {}, title));
  if (!snapshot)
    return h(
      "section",
      {},
      h("h4", {}, title),
      h("p", { className: "muted" }, "首次登錄"),
    );
  section.append(
    h("p", {}, `產出 ${qty(snapshot.output_qty / 1_000_000)} kg`),
    h(
      "ul",
      { className: "history-inputs" },
      snapshot.inputs.map((line) => {
        const lot = ctx.lot(line.lot_id);
        return h(
          "li",
          {},
          `${ctx.item(lot.item_id).name} ${lot.code}`,
          h("strong", {}, `${qty(line.quantity / 1_000_000)} kg`),
        );
      }),
    ),
  );
  return section;
}
async function history(ctx, order) {
  const dialog = modal(`${order.code} 操作歷程`, true);
  const error = errorBox();
  dialog.body.append(h("p", {}, "正在載入…"), error);
  try {
    const events = await ctx.api(`/orders/${order.id}/history`);
    const labels = {
      submit: "首次送確認",
      correct_and_submit: "更正並送確認",
      confirm: "主管確認",
      return: "主管退回",
    };
    dialog.body.replaceChildren(
      ...events.map((event) =>
        h(
          "article",
          { className: "history-event" },
          h(
            "div",
            { className: "section-heading" },
            h(
              "strong",
              {},
              labels[event.action],
              h("span", { className: "muted" }, `　第 ${event.revision} 版`),
            ),
            h("small", {}, time(event.created_at)),
          ),
          h("p", { className: "muted" }, roleNames[event.role]),
          event.reason ? h("p", {}, `原因　${event.reason}`) : null,
          h(
            "details",
            {},
            h("summary", {}, "檢視前後內容"),
            h(
              "div",
              { className: "history-diff" },
              snapshot(ctx, event.before, "修改前"),
              snapshot(ctx, event.after, "修改後"),
            ),
          ),
        ),
      ),
    );
    if (!events.length) dialog.body.append(empty("此製令尚無登錄歷程"));
  } catch (failure) {
    showError(error, failure);
  }
}

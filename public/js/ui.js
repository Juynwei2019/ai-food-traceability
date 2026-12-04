export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (
      key === "value" ||
      value === undefined ||
      value === null ||
      value === false
    )
      continue;
    if (key.startsWith("on"))
      node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "className") node.className = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child !== undefined && child !== null && child !== false)
      node.append(
        child instanceof Node ? child : document.createTextNode(String(child)),
      );
  }
  if (props.value !== undefined) node.value = props.value;
  return node;
}
export const roleNames = {
  field: "現場生產人員",
  clerk: "行政人員",
  planner: "生產管理行政人員",
  supervisor: "生產主管",
};
export const typeNames = { raw: "原材料", semi: "半成品", finished: "成品" };
export const qty = (value) =>
  value == null
    ? "—"
    : new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 6 }).format(
        value,
      );
export const time = (value) =>
  value
    ? new Date(value).toLocaleString("zh-TW", {
        timeZone: "Asia/Taipei",
        hour12: false,
      })
    : "—";
export const localTime = () =>
  new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 23);
export const toISO = (value) =>
  new Date(`${value}${value.length === 16 ? ":00" : ""}+08:00`).toISOString();
export const statusOf = (order) => order.latest?.status ?? "unrecorded";
export function icon(name) {
  const paths = {
    leaf: "M20 4c-9-2-16 2-16 9a7 7 0 0 0 7 7c7 0 11-7 9-16ZM4 20 16 8",
    boxes: "m12 3 9 5v9l-9 5-9-5V8l9-5ZM3 8l9 5 9-5M12 13v9",
    orders: "M8 5H5v16h14V5h-3M8 3h8v5H8V3ZM8 12h8M8 16h6",
    factory: "M3 21V9l6 3V7l6 5V3h5v18H3ZM7 17h1m4 0h1m4 0h1",
    trace: "M6 3v12c0 3 2 5 5 5h7M6 8h11M3 3h6M17 5v6M18 17v6",
    plus: "M12 5v14M5 12h14",
    search: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
    arrow: "M5 12h14m-6-6 6 6-6 6",
    close: "m6 6 12 12M6 18 18 6",
    check: "m5 12 4 4L19 6",
    history: "M3 11a9 9 0 1 1 2 7M3 4v7h7m2-4v6l4 2",
    database:
      "M20 6c0 2-4 3-8 3S4 8 4 6s4-3 8-3 8 1 8 3ZM4 6v12c0 2 4 3 8 3s8-1 8-3V6M4 12c0 2 4 3 8 3s8-1 8-3",
    flask: "M9 3h6M10 3v6L4 20h16L14 9V3M8 14h8",
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 24 24",
    width: "18",
    height: "18",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.6",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(key, value);
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name] ?? paths.arrow);
  svg.append(path);
  return svg;
}
export function button(label, onClick, primary = false, symbol) {
  return h(
    "button",
    { type: "button", className: primary ? "primary" : "", onClick },
    symbol ? icon(symbol) : null,
    label,
  );
}
export function heading(title, subtitle, action) {
  return h(
    "div",
    { className: "page-heading" },
    h("div", {}, h("h1", {}, title), h("p", {}, subtitle)),
    action,
  );
}
export function badge(status) {
  const names = {
    unrecorded: "待登錄",
    pending: "待確認",
    confirmed: "已完成",
    returned: "已退回",
    draft: "草稿",
    active: "生效中",
    scheduled: "待生效",
    historical: "歷史版本",
    bom_pending: "待核准",
  };
  return h(
    "span",
    { className: `status ${status}` },
    h("span"),
    names[status] ?? status,
  );
}
export const empty = (text) => h("div", { className: "empty" }, text);
export const hint = (text) => h("p", { className: "hint" }, text);
export const field = (label, control) =>
  h("label", { className: "field" }, label, control);
export const input = (label, value = "", props = {}) =>
  h("input", { "aria-label": label, value, ...props });
export const weightInput = (label, value, zero = false) =>
  input(label, value, {
    type: "number",
    required: true,
    min: zero ? "0" : "0.000001",
    max: "9999999",
    step: "0.000001",
  });
export function select(label, value, options, onChange) {
  return h(
    "select",
    { "aria-label": label, value, onChange },
    options.map(([id, text]) => h("option", { value: id }, text)),
  );
}
export function search(placeholder, onChange) {
  const control = input(placeholder, "", {
    placeholder,
    onInput: (event) => onChange(event.target.value),
  });
  return h("label", { className: "search" }, icon("search"), control);
}
export function filters(options, onChange, selected = "all") {
  const root = h("div", { className: "filters", "aria-label": "狀態篩選" });
  for (const [value, label] of options) {
    const control = button(label, () => {
      for (const child of root.children) {
        child.className = "";
        child.setAttribute("aria-pressed", "false");
      }
      control.className = "active";
      control.setAttribute("aria-pressed", "true");
      onChange(value);
    });
    control.className = value === selected ? "active" : "";
    control.setAttribute("aria-pressed", String(value === selected));
    root.append(control);
  }
  return root;
}
export const statusOptions = [
  ["all", "全部"],
  ["unrecorded", "待登錄"],
  ["pending", "待確認"],
  ["confirmed", "已完成"],
  ["returned", "已退回"],
];
export function table(headers, rows, compact = false) {
  const body = h(
    "tbody",
    {},
    rows.map((row) =>
      row instanceof Node
        ? row
        : h(
            "tr",
            {},
            row.map((cell) => h("td", {}, cell)),
          ),
    ),
  );
  const element = h(
    "table",
    { className: compact ? "compact" : "main-table" },
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        headers.map((text) => h("th", {}, text)),
      ),
    ),
    body,
  );
  return h(
    "div",
    { className: "table-wrap" },
    element,
    rows.length ? null : empty("沒有符合條件的資料"),
  );
}
export function facts(entries) {
  return h(
    "dl",
    { className: "facts" },
    entries.map(([label, value]) =>
      h("div", {}, h("dt", {}, label), h("dd", {}, value)),
    ),
  );
}
export function materials(ctx, lines) {
  return table(
    ["原料／半成品", "理論用量"],
    lines.map((line) => [
      h(
        "span",
        {},
        ctx.item(line.item_id).name,
        h("small", {}, ctx.item(line.item_id).code),
      ),
      `${qty(line.quantity)} kg`,
    ]),
    true,
  );
}
export function traceLink(lotId) {
  return h(
    "a",
    { className: "text-link", href: `#trace?lot=${lotId}` },
    "查看追溯",
    icon("arrow"),
  );
}
export function errorBox() {
  return h("p", { className: "error", role: "alert", hidden: true });
}
export function showError(node, error) {
  node.hidden = false;
  node.textContent = error instanceof Error ? error.message : String(error);
}
export function modal(title, wide = false) {
  const previous = document.activeElement;
  const body = h("div", { className: "drawer-body" }),
    footer = h("footer");
  const dialog = h("div", {
    className: `drawer ${wide ? "wide" : ""}`,
    role: "dialog",
    "aria-modal": "true",
    "aria-label": title,
    tabindex: "-1",
  });
  const overlay = h("div", { className: "modal-overlay" }, dialog);
  const originalOverflow = document.body.style.overflow;
  function close() {
    overlay.remove();
    document.body.style.overflow = originalOverflow;
    document.removeEventListener("keydown", keydown);
    previous?.focus();
  }
  function keydown(event) {
    if (event.key === "Escape") close();
    if (event.key !== "Tab") return;
    const controls = [
      ...dialog.querySelectorAll(
        "button:not(:disabled),input,select,textarea,a[href]",
      ),
    ].filter((node) => !node.hidden);
    const first = controls[0],
      last = controls.at(-1);
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === dialog)
    ) {
      event.preventDefault();
      last?.focus();
    }
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
  dialog.append(
    h(
      "header",
      {},
      h("h2", {}, title),
      h(
        "button",
        {
          type: "button",
          className: "icon-button",
          "aria-label": "關閉",
          onClick: close,
        },
        icon("close"),
      ),
    ),
    body,
    footer,
  );
  overlay.addEventListener("mousedown", (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener("keydown", keydown);
  document.body.append(overlay);
  document.body.style.overflow = "hidden";
  dialog.focus();
  return { body, footer, close, dialog };
}
export async function operation(control, error, task) {
  if (control.disabled) return;
  control.disabled = true;
  error.hidden = true;
  try {
    await task();
  } catch (failure) {
    showError(error, failure);
  } finally {
    control.disabled = false;
  }
}

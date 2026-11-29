/** Pure content helpers. They never execute expressions from a vault as JavaScript. */
export interface TextSlice {
  text: string;
  start: number;
  end: number;
  found: boolean;
}
export function sliceSubpath(text: string, subpath = ""): TextSlice {
  if (!subpath || subpath === "#")
    return { text, start: 0, end: text.length, found: true };
  let target: string;
  try {
    target = decodeURIComponent(subpath.replace(/^#/, "")).trim();
  } catch {
    return { text: "", start: 0, end: 0, found: false };
  }
  const lines = [...text.matchAll(/.*(?:\r?\n|$)/g)].filter((m) => m[0]);
  let fence: string | undefined;
  const inCode = lines.map((line) => {
    const match = /^ {0,3}(`{3,}|~{3,})/.exec(line[0]);
    if (match) {
      if (!fence) fence = match[1];
      else if (match[1][0] === fence[0] && match[1].length >= fence.length)
        fence = undefined;
      return true;
    }
    return Boolean(fence);
  });
  if (target.startsWith("^")) {
    const id = target.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const marker = new RegExp("(?:^|\\s)\\^" + id + "\\s*$");
    const index = lines.findIndex(
      (m, i) => !inCode[i] && marker.test(m[0].trimEnd()),
    );
    if (index >= 0) {
      let first = index;
      if (lines[index][0].trim() === "^" + target.slice(1)) {
        while (first > 0 && !lines[first - 1][0].trim()) first--;
      }
      while (
        first > 0 &&
        lines[first - 1][0].trim() &&
        !/^#{1,6}\s/.test(lines[first - 1][0])
      )
        first--;
      const start = lines[first].index!;
      const end = lines[index].index! + lines[index][0].length;
      return {
        text: text
          .slice(start, end)
          .replace(new RegExp("\\s*\\^" + id + "(?=\\s*$)"), ""),
        start,
        end,
        found: true,
      };
    }
  } else {
    const normalize = (s: string) =>
      s
        .trim()
        .replace(/\s+#+\s*$/, "")
        .toLocaleLowerCase();
    const index = lines.findIndex((m, i) => {
      if (inCode[i]) return false;
      const h = /^(#{1,6})\s+(.+?)\s*$/.exec(m[0]);
      return h && normalize(h[2]) === normalize(target);
    });
    if (index >= 0) {
      const level = /^#+/.exec(lines[index][0])![0].length;
      let next = index + 1;
      while (next < lines.length) {
        const h = /^(#{1,6})\s/.exec(lines[next][0]);
        if (!inCode[next] && h && h[1].length <= level) break;
        next++;
      }
      const start = lines[index].index!;
      const end = next < lines.length ? lines[next].index! : text.length;
      return { text: text.slice(start, end), start, end, found: true };
    }
  }
  return { text: "", start: 0, end: 0, found: false };
}

export function mediaKind(
  filename: string,
):
  | "image"
  | "audio"
  | "video"
  | "pdf"
  | "markdown"
  | "canvas"
  | "base"
  | "text" {
  const extension = filename.split(".").pop()?.toLowerCase();
  if (
    ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"].includes(
      extension || "",
    )
  )
    return "image";
  if (
    ["mp3", "wav", "m4a", "ogg", "oga", "opus", "flac", "3gp", "aac"].includes(
      extension || "",
    )
  )
    return "audio";
  if (["mp4", "mkv", "mov", "ogv", "avi", "webm"].includes(extension || ""))
    return "video";
  return (
    ({ pdf: "pdf", md: "markdown", canvas: "canvas", base: "base" } as const)[
      extension as "pdf"
    ] || "text"
  );
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}

interface BaseFile {
  path: string;
  name: string;
  ext: string;
  folder: string;
  size: number;
  ctime?: number;
  mtime?: number;
  tags: string[];
  links: string[];
  properties: Record<string, unknown>;
}
class BasesDate {
  dateValue: Date;
  constructor(value: string | number | Date) {
    this.dateValue = new Date(value);
    if (!Number.isFinite(this.dateValue.getTime()))
      throw new Error("Invalid date");
  }
  valueOf() {
    return this.dateValue.getTime();
  }
  toString() {
    return this.dateValue.toISOString();
  }
  toJSON() {
    return this.toString();
  }
  get year() {
    return this.dateValue.getFullYear();
  }
  get month() {
    return this.dateValue.getMonth() + 1;
  }
  get day() {
    return this.dateValue.getDate();
  }
  get hour() {
    return this.dateValue.getHours();
  }
  get minute() {
    return this.dateValue.getMinutes();
  }
  get second() {
    return this.dateValue.getSeconds();
  }
  get millisecond() {
    return this.dateValue.getMilliseconds();
  }
  date() {
    const value = new Date(this.dateValue);
    value.setHours(0, 0, 0, 0);
    return new BasesDate(value);
  }
  time() {
    return this.format("HH:mm:ss");
  }
  format(pattern: string) {
    const fields: Record<string, string> = {
      YYYY: String(this.year),
      MM: String(this.month).padStart(2, "0"),
      DD: String(this.day).padStart(2, "0"),
      HH: String(this.hour).padStart(2, "0"),
      mm: String(this.minute).padStart(2, "0"),
      ss: String(this.second).padStart(2, "0"),
      SSS: String(this.millisecond).padStart(3, "0"),
    };
    return pattern.replace(
      /YYYY|SSS|MM|DD|HH|mm|ss/g,
      (token) => fields[token],
    );
  }
  relative() {
    const seconds = (this.valueOf() - Date.now()) / 1000;
    const absolute = Math.abs(seconds);
    const unit =
      absolute >= 86400
        ? "day"
        : absolute >= 3600
          ? "hour"
          : absolute >= 60
            ? "minute"
            : "second";
    const divisor = { day: 86400, hour: 3600, minute: 60, second: 1 }[unit];
    return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(
      Math.round(seconds / divisor),
      unit as Intl.RelativeTimeFormatUnit,
    );
  }
}
class BasesDuration {
  constructor(
    public milliseconds = 0,
    public months = 0,
  ) {}
  valueOf() {
    return this.milliseconds + this.months * 30 * 86400000;
  }
}
function parseDuration(value: string): BasesDuration {
  const pattern =
    /([+-]?\d+(?:\.\d+)?)\s*(years?|y|months?|M|weeks?|w|days?|d|hours?|h|minutes?|m|seconds?|s)/g;
  let milliseconds = 0,
    months = 0,
    end = 0;
  for (const match of value.matchAll(pattern)) {
    if (value.slice(end, match.index).trim())
      throw new Error("Invalid duration");
    end = match.index! + match[0].length;
    const n = Number(match[1]),
      unit = match[2];
    if (unit === "M" || unit.startsWith("month")) months += n;
    else if (unit === "y" || unit.startsWith("year")) months += n * 12;
    else
      milliseconds +=
        n *
        (unit === "w" || unit.startsWith("week")
          ? 604800000
          : unit === "d" || unit.startsWith("day")
            ? 86400000
            : unit === "h" || unit.startsWith("hour")
              ? 3600000
              : unit === "m" || unit.startsWith("minute")
                ? 60000
                : 1000);
  }
  if (!end || value.slice(end).trim()) throw new Error("Invalid duration");
  return new BasesDuration(milliseconds, months);
}
function dateArithmetic(
  date: BasesDate,
  value: unknown,
  direction: number,
): BasesDate | BasesDuration {
  if (value instanceof BasesDate)
    return new BasesDuration(date.valueOf() - value.valueOf());
  const duration =
    value instanceof BasesDuration ? value : parseDuration(String(value));
  const result = new Date(date.valueOf());
  if (duration.months) {
    const day = result.getDate();
    result.setDate(1);
    result.setMonth(result.getMonth() + direction * duration.months);
    const last = new Date(
      result.getFullYear(),
      result.getMonth() + 1,
      0,
    ).getDate();
    result.setDate(Math.min(day, last));
  }
  result.setTime(result.getTime() + direction * duration.milliseconds);
  return new BasesDate(result);
}
/** Small, deliberately bounded expression parser for common Bases filters/formulas. Unsupported syntax reports an error. */
export function evaluateExpression(
  source: string,
  row: BaseFile,
  formulas: Record<string, string> = {},
  stack = new Set<string>(),
): unknown {
  const tokens =
    source
      .match(
        /\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\d+(?:\.\d+)?|[A-Za-z_$][\w$]*|===|!==|==|!=|>=|<=|&&|\|\||[().,!+\-*\/%<>\[\]])/g,
      )
      ?.map((x) => x.trim()) || [];
  if (tokens.join("").replace(/\s/g, "") !== source.replace(/\s/g, ""))
    throw new Error("Unsupported expression: " + source);
  let position = 0;
  const functions: Record<string, (...args: any[]) => unknown> = {
    if: (c, a, b) => (c ? a : b),
    now: () => new BasesDate(Date.now()),
    today: () => new BasesDate(Date.now()).date(),
    date: (value) => new BasesDate(value),
    duration: parseDuration,
    list: (value) => (Array.isArray(value) ? value : [value]),
    escapeHTML: escapeHtml,
    random: Math.random,
    contains: (s, v) => String(s).includes(String(v)),
    length: (s) => s?.length ?? 0,
    min: (...v) => Math.min(...v),
    max: (...v) => Math.max(...v),
    number: Number,
    string: String,
  };
  function primary(): any {
    const token = tokens[position++];
    let value: any;
    if (token === "if" && tokens[position] === "(") {
      position++;
      const parts: string[] = [];
      let begin = position,
        depth = 0;
      while (position < tokens.length) {
        const current = tokens[position];
        if (current === ")" && depth === 0) {
          parts.push(tokens.slice(begin, position).join(" "));
          position++;
          break;
        }
        if (current === "," && depth === 0) {
          parts.push(tokens.slice(begin, position).join(" "));
          begin = position + 1;
        } else if (current === "(" || current === "[") depth++;
        else if (current === ")" || current === "]") depth--;
        position++;
      }
      if (parts.length < 2 || parts.length > 3)
        throw new Error("if requires two or three arguments");
      const condition = evaluateExpression(parts[0], row, formulas, stack);
      value = evaluateExpression(
        condition ? parts[1] : parts[2] || "null",
        row,
        formulas,
        stack,
      );
    } else if (token === "[") {
      value = [];
      if (tokens[position] !== "]")
        do {
          value.push(expression(0));
        } while (tokens[position] === "," && ++position);
      if (tokens[position++] !== "]") throw new Error("Expected ]");
    } else if (token === "(") {
      value = expression(0);
      if (tokens[position++] !== ")") throw new Error("Expected )");
    } else if (token === "!" || token === "-" || token === "+") {
      const operand = primary();
      value = token === "!" ? !operand : token === "-" ? -operand : +operand;
    } else if (/^["']/.test(token || ""))
      value = token.slice(1, -1).replace(/\\(["'\\])/g, "$1");
    else if (/^\d/.test(token || "")) value = Number(token);
    else if (token === "true" || token === "false" || token === "null")
      value = token === "null" ? null : token === "true";
    else if (token === "file")
      value = {
        ...row,
        ctime: row.ctime === undefined ? null : new BasesDate(row.ctime),
        mtime: row.mtime === undefined ? null : new BasesDate(row.mtime),
        basename: row.name.replace(/\.[^.]+$/, ""),
        hasTag: (tag: string) => row.tags.includes(tag.replace(/^#/, "")),
        inFolder: (folder: string) =>
          row.folder === folder || row.folder.startsWith(folder + "/"),
        hasLink: (link: string) => row.links.includes(link),
      };
    else if (token === "note") value = row.properties;
    else if (token === "formula")
      value = new Proxy(
        {},
        {
          get: (_, name: string) => {
            if (stack.has(name)) throw new Error("Circular formula: " + name);
            if (!formulas[name]) return null;
            return evaluateExpression(
              formulas[name],
              row,
              formulas,
              new Set([...stack, name]),
            );
          },
        },
      );
    else if (token && Object.hasOwn(functions, token)) value = functions[token];
    else if (token && /^[A-Za-z_$]/.test(token))
      value = row.properties[token] ?? null;
    else throw new Error("Expected a value");
    while ([".", "[", "("].includes(tokens[position])) {
      const operation = tokens[position++];
      if (
        operation === "(" &&
        value &&
        typeof value === "object" &&
        value.basesLambda
      ) {
        const parts: string[] = [];
        let begin = position,
          depth = 0;
        while (position < tokens.length) {
          const current = tokens[position];
          if (current === ")" && depth === 0) {
            parts.push(tokens.slice(begin, position).join(" "));
            position++;
            break;
          }
          if (current === "," && depth === 0) {
            parts.push(tokens.slice(begin, position).join(" "));
            begin = position + 1;
          } else if (current === "(" || current === "[") depth++;
          else if (current === ")" || current === "]") depth--;
          position++;
        }
        const operation = value.basesLambda,
          list = value.list as unknown[];
        const run = (item: unknown, index: number, acc?: unknown) =>
          evaluateExpression(
            parts[0],
            {
              ...row,
              properties: { ...row.properties, value: item, index, acc },
            },
            formulas,
            stack,
          );
        value =
          operation === "map"
            ? list.map((item, index) => run(item, index))
            : operation === "filter"
              ? list.filter((item, index) => run(item, index))
              : list.reduce(
                  (acc, item, index) => run(item, index, acc),
                  parts[1]
                    ? evaluateExpression(parts[1], row, formulas, stack)
                    : null,
                );
      } else if (operation === "(") {
        const args: unknown[] = [];
        if (tokens[position] !== ")")
          do {
            args.push(expression(0));
          } while (tokens[position] === "," && ++position);
        if (tokens[position++] !== ")") throw new Error("Expected )");
        if (typeof value !== "function") throw new Error("Unknown function");
        value = value(...args);
      } else {
        const property = operation === "." ? tokens[position++] : expression(0);
        if (operation === "[" && tokens[position++] !== "]")
          throw new Error("Expected ]");
        if (
          ["__proto__", "constructor", "prototype"].includes(String(property))
        )
          throw new Error("Invalid property");
        if (
          ["map", "filter", "reduce"].includes(String(property)) &&
          Array.isArray(value)
        ) {
          value = { basesLambda: property, list: value };
          continue;
        }
        const allowed = [
          "contains",
          "startsWith",
          "endsWith",
          "toLowerCase",
          "toUpperCase",
          "toFixed",
          "round",
          "isEmpty",
          "date",
          "time",
          "format",
          "relative",
          "trim",
          "split",
          "slice",
          "join",
          "flat",
          "repeat",
          "toString",
        ];
        if (
          typeof value?.[property] === "function" &&
          (allowed.includes(String(property)) ||
            ["hasTag", "inFolder", "hasLink"].includes(String(property)))
        )
          value = value[property].bind(value);
        else if (
          [
            "lower",
            "upper",
            "title",
            "reverse",
            "abs",
            "ceil",
            "floor",
            "isTruthy",
            "isType",
            "containsAll",
            "containsAny",
            "replace",
            "mean",
            "sum",
            "min",
            "max",
            "median",
            "stddev",
            "unique",
          ].includes(String(property))
        ) {
          const original = value;
          value = (...args: any[]) => {
            switch (property) {
              case "lower":
                return String(original).toLowerCase();
              case "upper":
                return String(original).toUpperCase();
              case "title":
                return String(original).replace(/\b\w/g, (c) =>
                  c.toUpperCase(),
                );
              case "reverse":
                return Array.isArray(original)
                  ? [...original].reverse()
                  : String(original).split("").reverse().join("");
              case "abs":
                return Math.abs(original);
              case "ceil":
                return Math.ceil(original);
              case "floor":
                return Math.floor(original);
              case "isTruthy":
                return Boolean(original);
              case "isType":
                return args[0] === "list"
                  ? Array.isArray(original)
                  : args[0] === "date"
                    ? original instanceof BasesDate
                    : typeof original === args[0];
              case "containsAll":
                return args.every((v) => original.includes(v));
              case "containsAny":
                return args.some((v) => original.includes(v));
              case "replace":
                return String(original)
                  .split(String(args[0]))
                  .join(String(args[1]));
              case "unique":
                return [...new Set(original)];
            }
            const values = (original as unknown[]).filter(
              (x) => typeof x === "number",
            ) as number[];
            const sum = values.reduce((a, b) => a + b, 0),
              mean = sum / values.length;
            switch (property) {
              case "sum":
                return sum;
              case "mean":
                return values.length ? mean : null;
              case "min":
                return values.length ? Math.min(...values) : null;
              case "max":
                return values.length ? Math.max(...values) : null;
              case "median": {
                values.sort((a, b) => a - b);
                const middle = Math.floor(values.length / 2);
                return values.length
                  ? values.length % 2
                    ? values[middle]
                    : (values[middle - 1] + values[middle]) / 2
                  : null;
              }
              case "stddev":
                return values.length
                  ? Math.sqrt(
                      values.reduce((a, b) => a + (b - mean) ** 2, 0) /
                        values.length,
                    )
                  : null;
            }
          };
        } else if (property === "contains") {
          const original = value;
          value = (needle: unknown) =>
            Array.isArray(original)
              ? original.includes(needle)
              : String(original).includes(String(needle));
        } else if (property === "round") {
          const original = value;
          value = (digits = 0) => Number(Number(original).toFixed(digits));
        } else if (property === "isEmpty") {
          const original = value;
          value = () =>
            original == null || original === "" || original.length === 0;
        } else value = value?.[property] ?? null;
      }
    }
    return value;
  }
  const priority: Record<string, number> = {
    "||": 1,
    "&&": 2,
    "==": 3,
    "===": 3,
    "!=": 3,
    "!==": 3,
    ">": 4,
    "<": 4,
    ">=": 4,
    "<=": 4,
    "+": 5,
    "-": 5,
    "*": 6,
    "/": 6,
    "%": 6,
  };
  function expression(minimum: number): any {
    let left = primary();
    while ((priority[tokens[position]] ?? -1) >= minimum) {
      const op = tokens[position++];
      const right = expression(priority[op] + 1);
      switch (op) {
        case "||":
          left = left || right;
          break;
        case "&&":
          left = left && right;
          break;
        case "==":
        case "===":
          left =
            left instanceof BasesDate && right instanceof BasesDate
              ? left.valueOf() === right.valueOf()
              : left === right;
          break;
        case "!=":
        case "!==":
          left =
            left instanceof BasesDate && right instanceof BasesDate
              ? left.valueOf() !== right.valueOf()
              : left !== right;
          break;
        case ">":
          left = left > right;
          break;
        case "<":
          left = left < right;
          break;
        case ">=":
          left = left >= right;
          break;
        case "<=":
          left = left <= right;
          break;
        case "+":
          left =
            left instanceof BasesDate
              ? dateArithmetic(left, right, 1)
              : left instanceof BasesDuration && right instanceof BasesDuration
                ? new BasesDuration(
                    left.milliseconds + right.milliseconds,
                    left.months + right.months,
                  )
                : left + right;
          break;
        case "-":
          left =
            left instanceof BasesDate
              ? dateArithmetic(left, right, -1)
              : left instanceof BasesDuration && right instanceof BasesDuration
                ? new BasesDuration(
                    left.milliseconds - right.milliseconds,
                    left.months - right.months,
                  )
                : left - right;
          break;
        case "*":
          left =
            left instanceof BasesDuration
              ? new BasesDuration(
                  left.milliseconds * right,
                  left.months * right,
                )
              : left * right;
          break;
        case "/":
          left = left / right;
          break;
        case "%":
          left = left % right;
      }
    }
    return left;
  }
  const result = expression(0);
  if (position !== tokens.length)
    throw new Error("Unsupported expression: " + source);
  return result;
}
export function matchesFilter(
  filter: unknown,
  row: BaseFile,
  formulas: Record<string, string>,
): boolean {
  if (!filter) return true;
  if (typeof filter === "string")
    return Boolean(evaluateExpression(filter, row, formulas));
  if (typeof filter !== "object") throw new Error("Invalid base filter");
  const object = filter as Record<string, unknown>;
  for (const op of ["and", "or", "not"])
    if (op in object) {
      const children = Array.isArray(object[op])
        ? (object[op] as unknown[])
        : [object[op]];
      if (op === "and")
        return children.every((x) => matchesFilter(x, row, formulas));
      if (op === "or")
        return children.some((x) => matchesFilter(x, row, formulas));
      return !children.some((x) => matchesFilter(x, row, formulas));
    }
  throw new Error("Invalid base filter");
}
export type { BaseFile };

export function summarizeValues(
  name: string,
  values: unknown[],
  custom: Record<string, string> = {},
): unknown {
  const present = values.filter(
    (value) => value !== null && value !== undefined && value !== "",
  );
  const numbers = present.filter(
    (value): value is number => typeof value === "number",
  );
  const sum = numbers.reduce((a, b) => a + b, 0),
    mean = sum / numbers.length;
  switch (name) {
    case "Average":
      return numbers.length ? mean : null;
    case "Sum":
      return sum;
    case "Min":
      return numbers.length ? Math.min(...numbers) : null;
    case "Max":
      return numbers.length ? Math.max(...numbers) : null;
    case "Range":
      return numbers.length
        ? Math.max(...numbers) - Math.min(...numbers)
        : null;
    case "Median": {
      numbers.sort((a, b) => a - b);
      const middle = Math.floor(numbers.length / 2);
      return numbers.length
        ? numbers.length % 2
          ? numbers[middle]
          : (numbers[middle - 1] + numbers[middle]) / 2
        : null;
    }
    case "Stddev":
      return numbers.length
        ? Math.sqrt(
            numbers.reduce((a, b) => a + (b - mean) ** 2, 0) / numbers.length,
          )
        : null;
    case "Checked":
      return values.filter((value) => value === true).length;
    case "Unchecked":
      return values.filter((value) => value === false).length;
    case "Empty":
      return values.length - present.length;
    case "Filled":
      return present.length;
    case "Unique":
      return new Set(present.map((value) => JSON.stringify(value))).size;
    case "Earliest":
    case "Latest": {
      const dates = present
        .map((value) => new Date(String(value)))
        .filter((value) => Number.isFinite(value.getTime()))
        .sort((a, b) => a.getTime() - b.getTime());
      return dates.length
        ? dates[name === "Earliest" ? 0 : dates.length - 1].toISOString()
        : null;
    }
  }
  if (!custom[name]) throw new Error("Unknown summary: " + name);
  return evaluateExpression(
    custom[name],
    {
      path: "",
      name: "",
      ext: "",
      folder: "",
      size: 0,
      tags: [],
      links: [],
      properties: { values },
    },
    {},
  );
}

/** Discover native heading/block narrowing targets, ignoring fenced code examples. */
export function listSubpaths(
  text: string,
): { type: "heading" | "block"; label: string; subpath: string }[] {
  const result: {
    type: "heading" | "block";
    label: string;
    subpath: string;
  }[] = [];
  let fence: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length)
        fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading)
      result.push({
        type: "heading",
        label: heading[1],
        subpath: "#" + heading[1],
      });
    const block = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/.exec(line);
    if (block)
      result.push({ type: "block", label: block[1], subpath: "#^" + block[1] });
  }
  return result;
}

/** Mark Markdown code spans/fences so wikilinks in examples remain literal. */
export function markdownCodeMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  let fence: string | undefined;
  for (const match of text.matchAll(/.*(?:\r?\n|$)/g)) {
    if (!match[0]) continue;
    const start = match.index!,
      line = match[0];
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      mask.fill(1, start, start + line.length);
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      )
        fence = undefined;
    } else if (marker) {
      fence = marker[1];
      mask.fill(1, start, start + line.length);
    }
  }
  function escaped(index: number) {
    let backslashes = 0;
    for (let at = index - 1; at >= 0 && text[at] === "\\"; at--) backslashes++;
    return backslashes % 2 === 1;
  }
  for (let index = 0; index < text.length; index++) {
    if (mask[index] || text[index] !== "`" || escaped(index)) continue;
    let end = index + 1;
    while (text[end] === "`") end++;
    const size = end - index;
    let cursor = end;
    while (cursor < text.length) {
      if (mask[cursor]) break;
      if (text[cursor] !== "`") {
        cursor++;
        continue;
      }
      let next = cursor + 1;
      while (text[next] === "`") next++;
      if (next - cursor === size) {
        mask.fill(1, index, next);
        index = next - 1;
        break;
      }
      cursor = next;
    }
  }
  return mask;
}

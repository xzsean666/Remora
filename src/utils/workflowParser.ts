import { load as loadYaml } from "js-yaml";

export type WorkflowInputType =
  | "string"
  | "choice"
  | "boolean"
  | "number"
  | "environment";

export interface WorkflowInputDef {
  key: string;
  description: string;
  required: boolean;
  defaultValue: string | boolean;
  hasDefault: boolean;
  type: WorkflowInputType;
  options: string[];
}

export interface ParsedWorkflowDispatch {
  supportsManualDispatch: boolean;
  yamlName?: string;
  inputs: WorkflowInputDef[];
  parseError?: string;
}

function normalizeInputType(rawType: unknown, options: string[]): WorkflowInputType {
  const lower = typeof rawType === "string" ? rawType.trim().toLowerCase() : "";
  if (lower === "choice") return "choice";
  if (lower === "boolean") return "boolean";
  if (lower === "number") return "number";
  if (lower === "environment") return "environment";
  if (lower === "string") return "string";
  if (options.length > 0) return "choice";
  return "string";
}

/**
 * Parses a GitHub Actions workflow YAML document and extracts whether it supports
 * `on.workflow_dispatch` along with any defined `inputs`.
 */
export function parseWorkflowDispatch(yamlContent: string): ParsedWorkflowDispatch {
  const trimmed = yamlContent.trim();
  if (!trimmed) {
    return { supportsManualDispatch: false, inputs: [] };
  }

  let doc: unknown;
  try {
    doc = loadYaml(trimmed);
  } catch (err: any) {
    return {
      supportsManualDispatch: false,
      inputs: [],
      parseError: err?.message ? String(err.message) : "YAML 解析失败",
    };
  }

  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { supportsManualDispatch: false, inputs: [] };
  }

  const root = doc as Record<string, unknown>;
  const yamlName = typeof root.name === "string" && root.name.trim()
    ? root.name.trim()
    : undefined;

  // YAML 1.1 treats unquoted `on` as boolean `true`, while YAML 1.2 keeps `"on"`
  const onSection =
    root.on !== undefined
      ? root.on
      : root["true"] !== undefined
      ? root["true"]
      : undefined;

  if (onSection === undefined || onSection === null) {
    return { supportsManualDispatch: false, yamlName, inputs: [] };
  }

  if (typeof onSection === "string") {
    return {
      supportsManualDispatch: onSection.trim() === "workflow_dispatch",
      yamlName,
      inputs: [],
    };
  }

  if (Array.isArray(onSection)) {
    const supports = onSection.some(
      (item) => typeof item === "string" && item.trim() === "workflow_dispatch"
    );
    return { supportsManualDispatch: supports, yamlName, inputs: [] };
  }

  if (typeof onSection !== "object") {
    return { supportsManualDispatch: false, yamlName, inputs: [] };
  }

  const onMap = onSection as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(onMap, "workflow_dispatch")) {
    return { supportsManualDispatch: false, yamlName, inputs: [] };
  }

  const dispatchCfg = onMap.workflow_dispatch;
  if (!dispatchCfg || typeof dispatchCfg !== "object" || Array.isArray(dispatchCfg)) {
    return { supportsManualDispatch: true, yamlName, inputs: [] };
  }

  const rawInputs = (dispatchCfg as Record<string, unknown>).inputs;
  if (!rawInputs || typeof rawInputs !== "object" || Array.isArray(rawInputs)) {
    return { supportsManualDispatch: true, yamlName, inputs: [] };
  }

  const inputs: WorkflowInputDef[] = [];
  for (const [key, rawDef] of Object.entries(rawInputs as Record<string, unknown>)) {
    const cleanKey = key.trim();
    if (!cleanKey) continue;
    const defObj =
      rawDef && typeof rawDef === "object" && !Array.isArray(rawDef)
        ? (rawDef as Record<string, unknown>)
        : {};

    const options = Array.isArray(defObj.options)
      ? defObj.options.map((o) => String(o))
      : [];
    const inputType = normalizeInputType(defObj.type, options);
    const hasDefault = defObj.default !== undefined && defObj.default !== null;

    let defaultValue: string | boolean = "";
    if (inputType === "boolean") {
      if (hasDefault) {
        defaultValue =
          typeof defObj.default === "boolean"
            ? defObj.default
            : String(defObj.default).trim().toLowerCase() === "true";
      } else {
        defaultValue = false;
      }
    } else if (hasDefault) {
      defaultValue = String(defObj.default);
    }

    inputs.push({
      key: cleanKey,
      description:
        typeof defObj.description === "string" ? defObj.description.trim() : "",
      required: Boolean(defObj.required),
      defaultValue,
      hasDefault,
      type: inputType,
      options,
    });
  }

  return {
    supportsManualDispatch: true,
    yamlName,
    inputs,
  };
}

export function createInitialInputValues(
  inputs: WorkflowInputDef[]
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const input of inputs) {
    values[input.key] =
      input.type === "boolean"
        ? Boolean(input.defaultValue)
        : String(input.defaultValue ?? "");
  }
  return values;
}

export function buildWorkflowDispatchPayload(
  inputs: WorkflowInputDef[],
  values: Record<string, string | boolean>
):
  | { ok: true; payload: Record<string, string> }
  | { ok: false; missingKeys: string[]; error: string } {
  const missingKeys: string[] = [];
  const payload: Record<string, string> = {};

  for (const input of inputs) {
    if (input.type === "boolean") {
      const checked = Boolean(values[input.key]);
      payload[input.key] = checked ? "true" : "false";
      continue;
    }

    const raw = values[input.key];
    const strVal = raw === undefined || raw === null ? "" : String(raw);
    if (input.required && strVal.trim() === "") {
      missingKeys.push(input.key);
      continue;
    }

    // Omit optional empty strings when there is no non-empty default to override
    if (
      strVal === "" &&
      !input.required &&
      (!input.hasDefault || String(input.defaultValue) === "")
    ) {
      continue;
    }

    payload[input.key] = strVal;
  }

  if (missingKeys.length > 0) {
    return {
      ok: false,
      missingKeys,
      error: `请填写必填参数: ${missingKeys.join(", ")}`,
    };
  }

  return { ok: true, payload };
}

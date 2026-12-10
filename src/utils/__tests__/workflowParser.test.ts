import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildWorkflowDispatchPayload,
  createInitialInputValues,
  parseWorkflowDispatch,
} from "../workflowParser";

describe("workflowParser", () => {
  it("parses Remora release.yml style quoted 'on' with choice and optional string inputs", () => {
    const yaml = `
name: Release Remora

'on':
  workflow_dispatch:
    inputs:
      release_tag:
        description: 'Release Tag (optional, e.g. v0.1.13. Leave blank to auto-use package.json version)'
        required: false
        default: ''
      target:
        description: 'Build target (all / android / desktop)'
        required: false
        default: 'all'
        type: choice
        options:
          - all
          - android
          - desktop
`;
    const parsed = parseWorkflowDispatch(yaml);
    expect(parsed.supportsManualDispatch).toBe(true);
    expect(parsed.yamlName).toBe("Release Remora");
    expect(parsed.parseError).toBeUndefined();
    expect(parsed.inputs).toHaveLength(2);

    expect(parsed.inputs[0]).toMatchObject({
      key: "release_tag",
      required: false,
      defaultValue: "",
      hasDefault: true,
      type: "string",
      options: [],
    });
    expect(parsed.inputs[1]).toMatchObject({
      key: "target",
      required: false,
      defaultValue: "all",
      hasDefault: true,
      type: "choice",
      options: ["all", "android", "desktop"],
    });

    const initial = createInitialInputValues(parsed.inputs);
    expect(initial).toEqual({ release_tag: "", target: "all" });

    const payloadRes = buildWorkflowDispatchPayload(parsed.inputs, initial);
    expect(payloadRes).toEqual({
      ok: true,
      payload: { target: "all" },
    });
  });

  it("supports string, array, boolean, number, environment, and YAML 1.1 true key forms", () => {
    expect(parseWorkflowDispatch("on: workflow_dispatch\njobs: {}").supportsManualDispatch).toBe(true);
    expect(parseWorkflowDispatch("on: [push, workflow_dispatch]\njobs: {}").supportsManualDispatch).toBe(true);
    expect(parseWorkflowDispatch("on:\n  push:\n    branches: [main]\n").supportsManualDispatch).toBe(false);

    const complexYaml = `
name: Deploy Service
true:
  workflow_dispatch:
    inputs:
      env:
        description: Target environment
        type: environment
        required: true
      dry_run:
        description: Dry run mode
        type: boolean
        default: true
      replicas:
        description: Replica count
        type: number
        default: 2
        required: true
`;
    const parsed = parseWorkflowDispatch(complexYaml);
    expect(parsed.supportsManualDispatch).toBe(true);
    expect(parsed.inputs).toHaveLength(3);
    expect(parsed.inputs[0].type).toBe("environment");
    expect(parsed.inputs[1]).toMatchObject({
      key: "dry_run",
      type: "boolean",
      defaultValue: true,
    });
    expect(parsed.inputs[2]).toMatchObject({
      key: "replicas",
      type: "number",
      defaultValue: "2",
      required: true,
    });

    const initial = createInitialInputValues(parsed.inputs);
    const missing = buildWorkflowDispatchPayload(parsed.inputs, initial);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.missingKeys).toEqual(["env"]);
    }

    const ready = buildWorkflowDispatchPayload(parsed.inputs, {
      ...initial,
      env: "production",
    });
    expect(ready).toEqual({
      ok: true,
      payload: {
        env: "production",
        dry_run: "true",
        replicas: "2",
      },
    });
  });

  it("returns parseError on invalid YAML without throwing", () => {
    const res = parseWorkflowDispatch("on:\n  workflow_dispatch:\n    inputs: [unclosed");
    expect(res.supportsManualDispatch).toBe(false);
    expect(res.parseError).toBeTruthy();
  });

  it("parses the repository's real .github/workflows/release.yml", () => {
    const releaseYmlPath = path.resolve(
      process.cwd(),
      ".github/workflows/release.yml"
    );
    const content = fs.readFileSync(releaseYmlPath, "utf8");
    const parsed = parseWorkflowDispatch(content);
    expect(parsed.parseError).toBeUndefined();
    expect(parsed.supportsManualDispatch).toBe(true);
    expect(parsed.yamlName).toBe("Release Remora");
    expect(parsed.inputs.map((i) => i.key)).toEqual(["release_tag", "target"]);
    expect(parsed.inputs[1]).toMatchObject({
      type: "choice",
      defaultValue: "all",
      options: ["all", "android", "desktop"],
    });
  });
});

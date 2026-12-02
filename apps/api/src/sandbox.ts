import { PRACTICAL_SANDBOX_POLICY } from "@mantu/learning-core";

/**
 * One-shot JavaScript execution in a Dynamic Worker.
 * The guest receives no application bindings and has no outbound network.
 */
export type DynamicWorkerLoader = {
  load(options: {
    compatibilityDate: string;
    mainModule: string;
    modules: Record<string, string>;
    globalOutbound: null;
    limits: { cpuMs: number };
  }): { getEntrypoint(name: string): { run(): Promise<unknown> } };
};
export type SandboxExecutionResult = {
  success: boolean; result: unknown; logs: string[]; error?: string;
  runtime: "cloudflare_dynamic_worker"; language: "javascript"; network: "disabled";
};
const MAX_CODE_BYTES = PRACTICAL_SANDBOX_POLICY.maxCodeBytes;
const WALL_TIMEOUT_MS = PRACTICAL_SANDBOX_POLICY.wallTimeoutMs;
function boundedText(value: unknown, max: number): string {
  let text: string;
  try { text = typeof value === "string" ? value : JSON.stringify(value); }
  catch { text = "[unserializable output]"; }
  return (text ?? "undefined").slice(0, max);
}
export async function executeJavaScriptInIsolate(loader: DynamicWorkerLoader, code: string): Promise<SandboxExecutionResult> {
  if (new TextEncoder().encode(code).byteLength > MAX_CODE_BYTES) throw new Error("sandbox_code_too_large");
  if (!code.trim()) throw new Error("sandbox_code_empty");
  const runnerModule = `
    import { WorkerEntrypoint } from "cloudflare:workers";
    import runGuest from "./guest.js";
    export class Code extends WorkerEntrypoint {
      run() {
        const blockedAsync = () => { throw new Error("async_apis_not_supported"); };
        const logs = [];
        const bounded = (value, depth = 0, seen = new WeakSet(), budget = { remaining: 256 }) => {
          if (budget.remaining-- <= 0) return "[truncated]";
          if (value === null || typeof value === "number" || typeof value === "boolean") return value;
          if (typeof value === "string") return value.length > 2000 ? value.slice(0, 2000) + "[truncated]" : value;
          if (typeof value === "bigint") return value.toString();
          if (typeof value === "undefined") return null;
          if (typeof value === "function" || typeof value === "symbol") return "[" + typeof value + "]";
          if (depth >= 5) return "[depth limit]";
          if (seen.has(value)) return "[circular]";
          seen.add(value);
          if (Array.isArray(value)) {
            const items = value.slice(0, 30).map(item => bounded(item, depth + 1, seen, budget));
            if (value.length > 30) items.push("[truncated]");
            return items;
          }
          const output = Object.create(null);
          let count = 0;
          for (const key in value) {
            if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
            if (count >= 30 || budget.remaining <= 0) { output.__truncated = true; break; }
            output[key.slice(0, 100)] = bounded(value[key], depth + 1, seen, budget);
            count += 1;
          }
          return output;
        };
        const safe = (value) => { try { return typeof value === "string" ? value.slice(0, 1000) : JSON.stringify(bounded(value)).slice(0, 1000); } catch { return "[unserializable]"; } };
        const guestConsole = {
          log: (...values) => { if (logs.length < ${PRACTICAL_SANDBOX_POLICY.maxLogEntries}) logs.push(values.map(safe).join(" ").slice(0, ${PRACTICAL_SANDBOX_POLICY.maxLogEntryBytes})); },
          error: (...values) => { if (logs.length < ${PRACTICAL_SANDBOX_POLICY.maxLogEntries}) logs.push(values.map(safe).join(" ").slice(0, ${PRACTICAL_SANDBOX_POLICY.maxLogEntryBytes})); }
        };
        try {
          const result = runGuest(guestConsole, blockedAsync, blockedAsync, blockedAsync);
          if (result && typeof result.then === "function") return { success: false, result: null, logs, error: "async_code_not_supported" };
          let serialized;
          try { serialized = JSON.stringify(bounded(result)); } catch { serialized = JSON.stringify("[unserializable result]"); }
          if (serialized && serialized.length > ${PRACTICAL_SANDBOX_POLICY.maxOutputBytes}) return { success: true, result: { truncated: true, preview: serialized.slice(0, ${PRACTICAL_SANDBOX_POLICY.maxOutputBytes}) }, logs };
          return { success: true, result: serialized ? JSON.parse(serialized) : null, logs };
        } catch (error) {
          return { success: false, result: null, logs,
            error: String(error && error.message ? error.message : error).slice(0, ${PRACTICAL_SANDBOX_POLICY.maxLogEntryBytes}) };
        }
      }
    }
  `;
  const guestModule = `export default function runGuest(console, setTimeout, setInterval, queueMicrotask) {
    ${code}
  }`;
  const worker = loader.load({
    compatibilityDate: "2026-12-02", mainModule: "code.js", modules: { "code.js": runnerModule, "guest.js": guestModule },
    globalOutbound: null, limits: { cpuMs: PRACTICAL_SANDBOX_POLICY.cpuMs },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      worker.getEntrypoint("Code").run(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("sandbox_wall_timeout")), WALL_TIMEOUT_MS); }),
    ]);
    const value = outcome && typeof outcome === "object" ? outcome as Record<string, unknown> : {};
    const logs = Array.isArray(value.logs) ? value.logs.slice(0, PRACTICAL_SANDBOX_POLICY.maxLogEntries).map(item => boundedText(item, PRACTICAL_SANDBOX_POLICY.maxLogEntryBytes)) : [];
    return {
      success: value.success === true, result: value.result ?? null, logs,
      ...(typeof value.error === "string" ? { error: value.error.slice(0, ${PRACTICAL_SANDBOX_POLICY.maxLogEntryBytes}) } : {}),
      runtime: "cloudflare_dynamic_worker", language: "javascript", network: "disabled",
    };
  } finally { if (timer) clearTimeout(timer); }
}

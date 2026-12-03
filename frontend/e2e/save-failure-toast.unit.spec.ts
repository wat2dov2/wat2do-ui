import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);

/** One source module, transpiled and run with the given imports. */
function load(path: string, imports: Record<string, unknown>): Record<string, unknown> {
  const filename = new URL(`../src/${path}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
  });
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(outputText, {
    exports: module.exports,
    module,
    require: (id: string) => {
      if (id in imports) return imports[id];
      throw new Error(`unexpected import ${id}`);
    },
  });
  return module.exports;
}

test("a failed save that keeps failing shows one toast, not a stack of copies", async () => {
  // The real toast library, as the mounted Toaster hands it over.
  const { toast: sonnerToast } = require("sonner") as typeof import("sonner");
  const { toast } = load("shared/hooks/use-toast.ts", {
    "@/shared/ui/toaster-demand": { whenToasterReady: (show: (t: typeof sonnerToast) => void) => show(sonnerToast) },
  }) as { toast: (options: object) => void };

  // The save toggle's error handler, with the hooks it is built from reduced to their options.
  let onError: ((error: Error, variables: object, context: undefined) => void) | undefined;
  const { useSavedIdToggle } = load("features/auth/hooks/useSavedIds.ts", {
    "@tanstack/react-query": {
      useQuery: () => ({ data: [] }),
      useQueryClient: () => ({}),
      useMutation: (options: { onError: typeof onError }) => {
        onError = options.onError;
        return { mutate: () => {} };
      },
    },
    "@/features/auth/api/auth.api": { getUserId: () => "user" },
    "@/features/auth/hooks/useAuthState": { useAuthState: () => ({ isAuthenticated: true }) },
    "@/shared/hooks/use-toast": { toast },
  }) as { useSavedIdToggle: (kind: object, id: number, message: string) => unknown };
  const kind = { keys: { all: ["saved-positions"], byUser: (userId: string) => ["saved-positions", userId] }, staleTime: 0 };
  useSavedIdToggle(kind, 11405, "Couldn't save this position");

  const before = sonnerToast.getToasts().length;
  for (let press = 0; press < 3; press += 1) onError!(new Error("Load failed"), { save: true }, undefined);
  const shown = sonnerToast.getToasts().slice(before);
  expect(shown).toHaveLength(1);
  expect(shown[0]).toMatchObject({ title: "Couldn't save this position", type: "error" });
});

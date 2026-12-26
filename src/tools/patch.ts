// src/tools/patch.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { SecurityGuard, ALLOWED_ROOTS } from "../utils/security_guard.js";

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export class PatchTool {
    // Files may only be edited inside the workspace: never the database, the sandbox or system files.
    private guard = new SecurityGuard([ALLOWED_ROOTS.WORKSPACE]);

    /** Replaces every occurrence of `find`; returns false when the block is absent. */
    public applyPatch(filePath: string, find: string, replace: string): boolean {
        const safePath = this.guard.validateAndResolvePath(filePath);
        if (!find) {
            throw new Error("find block must not be empty");
        }
        const content = fsSync.readFileSync(safePath, 'utf8');
        if (!content.includes(find)) {
            return false;
        }
        // Literal replacement: "$&" and friends in `replace` must not be interpreted as patterns.
        const newContent = content.split(find).join(replace);
        fsSync.writeFileSync(safePath, newContent);
        return true;
    }
}

export function registerPatchTool(server: McpServer) {
  server.tool(
    "patch_file_diff",
    "Surgically modifies a file by replacing an exact block of existing text with new text, saving massive amounts of context tokens.",
    {
      targetPath: z.string().describe("The absolute path to the file you want to modify"),
      searchBlock: z.string().min(1).describe("The EXACT multi-line string currently inside the file that needs to be replaced"),
      replacementBlock: z.string().describe("The new text that will replace the searchBlock")
    },
    async ({ targetPath, searchBlock, replacementBlock }) => {
      try {
        const resolvedPath = path.resolve(targetPath);
        const guard = new SecurityGuard([ALLOWED_ROOTS.WORKSPACE]);
        let safePath: string;
        try {
          safePath = guard.validateAndResolvePath(resolvedPath);
        } catch (error: any) {
          return {
            isError: true,
            content: [{ type: "text", text: `Patch rejected: ${error.message}` }]
          };
        }

        // Ensure the file exists before attempting to read
        try {
          const stat = await fs.stat(safePath);
          if (!stat.isFile()) {
            return { isError: true, content: [{ type: "text", text: `Patch Failed: Not a regular file: ${safePath}` }] };
          }
          if (stat.size > MAX_FILE_BYTES) {
            return { isError: true, content: [{ type: "text", text: `Patch Failed: File exceeds ${MAX_FILE_BYTES} bytes.` }] };
          }
        } catch {
          return {
            isError: true,
            content: [{ type: "text", text: `Patch Failed: File does not exist at path: ${resolvedPath}` }]
          };
        }

        // Read the current state of the file
        const fileContent = await fs.readFile(safePath, "utf8");

        // Validate that the exact search block exists to prevent accidental corruption
        if (!fileContent.includes(searchBlock)) {
          return {
            isError: true,
            content: [{
              type: "text",
              text: "Patch Failed: The exact 'searchBlock' provided was not found in the file. Check for indentation or whitespace mismatches."
            }]
          };
        }

        // Apply the surgical replacement (literal: "$&" in the replacement is not a pattern)
        const patchedContent = fileContent.replace(searchBlock, () => replacementBlock);

        // Write the new state safely back to disk
        await fs.writeFile(safePath, patchedContent, "utf8");

        // Calculate a basic impact metric to return to the AI
        const linesRemoved = searchBlock.split('\n').length;
        const linesAdded = replacementBlock.split('\n').length;

        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              status: "PATCH_APPLIED_SUCCESSFULLY",
              file_modified: safePath,
              metrics: {
                lines_removed: linesRemoved,
                lines_added: linesAdded,
                net_change: linesAdded - linesRemoved
              }
            }, null, 2)
          }]
        };

      } catch (error: any) {
        return {
          isError: true,
          content: [{ type: "text", text: `Fatal patch error: ${error.message}` }]
        };
      }
    }
  );
}

// src/tools/browser_automator.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { heavyTaskQueue } from "../utils/task_queue.js";
import { getSecureSessionContext } from "../utils/session_manager.js";
import { sanitizeIngestedText, validateAndResolvePath, ALLOWED_ROOTS } from "../utils/security_guard.js";
import { validateRemoteUrl } from "../utils/network_guard.js";
import { SessionManager } from "../utils/session_manager.js";
import path from "node:path";
import * as fsSync from "node:fs";
import { NetworkGuard } from "../utils/network_guard.js";

/** Keeps a file name usable as a single path component (no separators, no traversal). */
function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120);
  return cleaned || "screenshot";
}

const networkGuard = new NetworkGuard();

/**
 * Every request the page makes (sub-resources, redirects, fetch/XHR) is checked, so a public
 * page cannot bounce the browser to an internal address after the initial URL was validated.
 */
async function guardPageNetwork(context: any): Promise<void> {
  await context.route("**/*", async (route: any) => {
    const requestUrl: string = route.request().url();
    const isDocument = route.request().isNavigationRequest();
    try {
      if (isDocument) {
        await networkGuard.validateUrlForToolAsync(requestUrl, "execute_browser_flow");
      } else {
        networkGuard.validateUrlForTool(requestUrl, "execute_browser_flow");
      }
      await route.continue();
    } catch {
      await route.abort("blockedbyclient");
    }
  });
}

export class BrowserAutomator {
    private sessionMgr = new SessionManager();

    public async createMissionContext(missionId: string): Promise<any> {
        const playwright = await import("playwright" as any) as any;
        const secureContextPath = await getSecureSessionContext(missionId);
        return await playwright.chromium.launchPersistentContext(secureContextPath, {
            viewport: { width: 1280, height: 720 },
            userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        });
    }

    public checkHandoffRequired(content: string): boolean {
        return content.includes('2FA') || content.includes('CAPTCHA');
    }

    public async executeFlow(url: string, taskDescription: string, sessionProfile: string, screenshotName?: string): Promise<{
      status: string;
      title?: string;
      extracted_content?: string;
      screenshot?: string;
      note?: string;
      error?: string;
    }> {
      return heavyTaskQueue.run(async () => {
        try {
          const secureContextPath = await getSecureSessionContext(sessionProfile);
          const validatedUrl = await validateRemoteUrl(url);

          const playwright = await import("playwright" as any) as any;
           const context = await playwright.chromium.launchPersistentContext(secureContextPath, {
            viewport: { width: 1280, height: 720 },
            userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
          });

          try {
            const page = await context.newPage();
            await guardPageNetwork(context);
            await page.goto(validatedUrl, { waitUntil: "domcontentloaded", timeout: 15000 });

            const pageTitle = await page.title();

            let screenshotPath = "none";
            if (screenshotName) {
              const targetedPath = path.join(ALLOWED_ROOTS.WORKSPACE, "screenshots", `${sanitizeFileName(screenshotName)}.png`);
              screenshotPath = validateAndResolvePath(targetedPath, ALLOWED_ROOTS.WORKSPACE);
              fsSync.mkdirSync(path.dirname(screenshotPath), { recursive: true });
              await page.screenshot({ path: screenshotPath });
            }

            const rawBodyText = await page.locator('body').innerText();

            const cleanTitle = sanitizeIngestedText(pageTitle);
            const cleanBodyText = sanitizeIngestedText(rawBodyText);

            return {
              status: "FLOW_COMPLETE",
              title: cleanTitle,
              extracted_content: cleanBodyText,
              screenshot: screenshotPath,
              note: `Task executed: ${taskDescription}`
            };
          } finally {
            await context.close();
          }
        } catch (error: any) {
          return {
            status: "FLOW_FAILED",
            error: `Browser Flow Failed: ${error.message}`
          };
        }
      });
    }
}

export function registerBrowserAutomatorTool(server: McpServer) {
  server.tool(
    "execute_browser_flow",
    "Automates web tasks. Must specify the isolated session profile to use.",
    {
      url: z.string().url(),
      taskDescription: z.string(),
      sessionProfile: z.string().describe("The isolated profile to use (e.g., 'skinglow_ads', 'kars_enterprise', 'default')"),
      screenshotName: z.string().optional()
    },
    async ({ url, taskDescription, sessionProfile, screenshotName }) => {
      return heavyTaskQueue.run(async () => {
        try {
          const secureContextPath = await getSecureSessionContext(sessionProfile);
          const validatedUrl = await validateRemoteUrl(url);

          const playwright = await import("playwright" as any) as any;
           const context = await playwright.chromium.launchPersistentContext(secureContextPath, {
            viewport: { width: 1280, height: 720 },
            userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
          });

          try {
            const page = await context.newPage();
            await guardPageNetwork(context);
            await page.goto(validatedUrl, { waitUntil: "domcontentloaded", timeout: 15000 });

            const pageTitle = await page.title();

            let screenshotPath = "none";
            if (screenshotName) {
              const targetedPath = path.join(ALLOWED_ROOTS.WORKSPACE, "screenshots", `${sanitizeFileName(screenshotName)}.png`);
              screenshotPath = validateAndResolvePath(targetedPath, ALLOWED_ROOTS.WORKSPACE);
              fsSync.mkdirSync(path.dirname(screenshotPath), { recursive: true });
              await page.screenshot({ path: screenshotPath });
            }

            const rawBodyText = await page.locator('body').innerText();

            const cleanTitle = sanitizeIngestedText(pageTitle);
            const cleanBodyText = sanitizeIngestedText(rawBodyText);

            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  status: "FLOW_COMPLETE",
                  title: cleanTitle,
                  extracted_content: cleanBodyText,
                  screenshot: screenshotPath,
                  note: `Task executed: ${taskDescription}`
                }, null, 2)
              }]
            };
          } finally {
            await context.close();
          }
        } catch (error: any) {
          return {
            isError: true,
            content: [{ type: "text", text: `Browser Flow Failed: ${error.message}` }]
          };
        }
      });
    }
  );
}

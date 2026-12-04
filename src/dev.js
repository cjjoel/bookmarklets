/* eslint-env node */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import Mustache from "mustache";
import { minify } from "terser";

const BOOKMARKLETS_DIR = "src/bookmarklets";
const BOOKMARKLETS_TEMPLATE_PATH = "src/templates/bookmarklet.mustache";
const README_TEMPLATE_PATH = "src/templates/README.mustache";
const README_PATH = "README.md";

const exec = promisify(execFile);
const braveBundleId = "com.brave.Browser";
const host = "127.0.0.1";
const timeout = 20_000;

const bookmarkletName = (fileName) => {
  const name = fileName.replaceAll("_", "-");
  return name.slice(0, -3);
};

const generateReadme = async () => {
  const bookmarkletEntries = await readdir(BOOKMARKLETS_DIR, {
    withFileTypes: true
  });
  const bookmarkletFileNames = bookmarkletEntries
    .filter(
      (entry) =>
        entry.isFile() &&
        !entry.name.startsWith(".") &&
        entry.name.endsWith(".js")
    )
    .map(({ name }) => name)
    .sort();
  const bookmarklets = await Promise.all(
    bookmarkletFileNames.map(async (fileName) => {
      const bookmarklet = await readFile(
        join(BOOKMARKLETS_DIR, fileName),
        "utf8"
      );
      const minifiedBookmarklet = await minify(bookmarklet, {
        compress: { drop_debugger: false }
      });
      return {
        name: bookmarkletName(fileName),
        url: `javascript:${minifiedBookmarklet.code}`
      };
    })
  );

  const bookmarkletTemplate = await readFile(
    BOOKMARKLETS_TEMPLATE_PATH,
    "utf8"
  );
  const bookmarkletUsageSection = bookmarklets
    .map((bookmarklet) => {
      const entry = Mustache.render(bookmarkletTemplate, bookmarklet);
      return `\n${entry.trimEnd()}`;
    })
    .join("");
  const readmeTemplate = await readFile(README_TEMPLATE_PATH, "utf8");
  const newReadme = Mustache.render(readmeTemplate, {
    bookmarkletUsageSection
  });
  await writeFile(README_PATH, newReadme, "utf8");
  return bookmarklets;
};

async function syncBrave(bookmarklets) {
  if (process.platform !== "darwin") {
    throw new Error("Opening the Brave sync tab is supported on macOS.");
  }

  const { stdout } = await exec(
    "/usr/bin/lsappinfo",
    ["find", `bundleid=${braveBundleId}`],
    { timeout: 5_000 }
  );
  if (!stdout.trim()) {
    throw new Error(
      "Open Brave in the intended profile and rerun npm run dev."
    );
  }

  const path = `/bookmarklet-sync/${randomUUID()}`;
  let claimed = false;
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.method === "GET" && request.url === path) {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer"
      });
      response.end(
        "<!doctype html><title>Bookmarklet sync</title><p>Syncing bookmarklets. See the terminal for the result.</p>"
      );
      return;
    }

    if (
      request.method === "POST" &&
      request.headers["x-bookmarklet-sync"] === "1"
    ) {
      if (request.url === `${path}/claim` && !claimed) {
        claimed = true;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(bookmarklets));
        return;
      }
      if (request.url === `${path}/result` && claimed) {
        let result;
        try {
          request.setEncoding("utf8");
          let body = "";
          for await (const chunk of request) body += chunk;
          result = JSON.parse(body);
        } catch {
          response.writeHead(400).end();
          return;
        }
        response.writeHead(204).end(() => server.emit("sync-result", result));
        return;
      }
    }

    response.writeHead(404).end();
  });

  try {
    server.listen(0, host);
    await once(server, "listening");
    const url = `http://${host}:${server.address().port}${path}`;
    const signal = AbortSignal.timeout(timeout);
    const [[result]] = await Promise.all([
      once(server, "sync-result", { signal }),
      exec("/usr/bin/open", ["-b", braveBundleId, url], { timeout: 5_000 })
    ]);

    if (result.error) throw new Error(result.error);
    for (const [label, names] of [
      ["Created", result.created],
      ["Updated", result.updated],
      ["Already current", result.current]
    ]) {
      console.log(
        `${label} (${names.length}): ${names.map((name) => JSON.stringify(name)).join(", ") || "none"}`
      );
    }
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error(
        claimed
          ? "The extension connected but did not finish in time. Check the extension in Brave and rerun npm run dev."
          : "The Brave profile that opened the tab did not respond. Select the intended profile, enable the local extension at brave://extensions, and rerun npm run dev."
      );
    }
    throw error;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const bookmarklets = await generateReadme();
try {
  await syncBrave(bookmarklets);
} catch (error) {
  console.error(`Brave sync failed. ${error.message}`);
  process.exitCode = 1;
}

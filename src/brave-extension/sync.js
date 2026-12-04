/* eslint-env serviceworker, webextensions */

const sessionUrlPattern =
  /^http:\/\/127\.0\.0\.1:\d+\/bookmarklet-sync\/[0-9a-f-]{36}$/;
const bookmarkletsFolder = "Bookmarklets";

async function syncBookmarks(bookmarklets) {
  const [root] = await chrome.bookmarks.getTree();
  const bookmarksByTitle = new Map();
  const pending = [...root.children];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node.children) pending.push(...node.children);
    if (!/^javascript:/i.test(node.url ?? "")) continue;
    const matches = bookmarksByTitle.get(node.title) ?? [];
    matches.push(node);
    bookmarksByTitle.set(node.title, matches);
  }

  const bars = root.children.filter(
    (node) => node.folderType === "bookmarks-bar"
  );
  let folder = bars
    .flatMap((bar) => bar.children)
    .find((node) => !node.url && node.title === bookmarkletsFolder);
  const result = { created: [], updated: [], current: [] };

  for (const { name, url } of bookmarklets) {
    const matches = bookmarksByTitle.get(name);
    if (!matches) {
      if (!bars.length)
        throw new Error("The bookmarks bar could not be found.");
      folder ??= await chrome.bookmarks.create({
        parentId: bars[0].id,
        title: bookmarkletsFolder
      });
      await chrome.bookmarks.create({ parentId: folder.id, title: name, url });
      result.created.push(name);
      continue;
    }

    const normalizedUrl = new URL(url).href;
    for (const match of matches) {
      if (new URL(match.url).href === normalizedUrl) {
        result.current.push(name);
      } else {
        await chrome.bookmarks.update(match.id, { url });
        result.updated.push(name);
      }
    }
  }

  return result;
}

async function postToCommand(url, body) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bookmarklet-Sync": "1" },
    body: JSON.stringify(body),
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(10_000)
  });
}

async function syncTab(tabId, url) {
  const response = await postToCommand(`${url}/claim`);
  if (!response.ok) return;

  let result;
  try {
    const bookmarklets = await response.json();
    if (
      !Array.isArray(bookmarklets) ||
      !bookmarklets.every(
        (item) =>
          typeof item?.name === "string" &&
          typeof item.url === "string" &&
          item.url.startsWith("javascript:")
      )
    ) {
      throw new Error("The command returned invalid bookmarklet data.");
    }
    if (
      new Set(bookmarklets.map(({ name }) => name)).size !== bookmarklets.length
    ) {
      throw new Error("Bookmarklet names must be unique to sync.");
    }
    result = await syncBookmarks(bookmarklets);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url === url) await chrome.tabs.remove(tabId);
  } catch (error) {
    result = { error: error.message };
  }

  await postToCommand(`${url}/result`, result);
}

let pendingSync = Promise.resolve();
chrome.tabs.onUpdated.addListener((tabId, { status }, { url }) => {
  if (status !== "complete" || !sessionUrlPattern.test(url ?? "")) return;

  pendingSync = pendingSync
    .then(() => syncTab(tabId, url))
    .catch(console.error);
});

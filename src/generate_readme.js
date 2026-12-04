import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import Mustache from "mustache";
import { minify } from "terser";

const BOOKMARKLETS_DIR = "src/bookmarklets";
const BOOKMARKLETS_TEMPLATE_PATH = "src/templates/bookmarklet.mustache";
const README_TEMPLATE_PATH = "src/templates/README.mustache";
const README_PATH = "README.md";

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
  const bookmarkletTemplate = await readFile(
    BOOKMARKLETS_TEMPLATE_PATH,
    "utf8"
  );

  const bookmarkletUsageSection = await bookmarkletFileNames.reduce(
    async (textPromise, fileName) => {
      const text = await textPromise;
      const bookmarklet = await readFile(
        join(BOOKMARKLETS_DIR, fileName),
        "utf8"
      );
      const minifiedBookmarklet = await minify(bookmarklet, {
        compress: { drop_debugger: false }
      });
      const view = {
        name: bookmarkletName(fileName),
        bookmarklet: minifiedBookmarklet.code
      };
      return `${text}\n${Mustache.render(bookmarkletTemplate, view)}`;
    },
    Promise.resolve("")
  );

  const readmeTemplate = await readFile(README_TEMPLATE_PATH, "utf8");
  const newReadme = Mustache.render(readmeTemplate, {
    bookmarkletUsageSection
  });
  await writeFile(README_PATH, newReadme, "utf8");
};

generateReadme();

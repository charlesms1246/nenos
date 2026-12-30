import { readFileSync } from "node:fs";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { createFromRoot, updateAccountsVisitor } from "codama";

const idl = JSON.parse(readFileSync(new URL("idl.json", import.meta.url), "utf8"));
const codama = createFromRoot(rootNodeFromAnchor(idl));
// The load instruction would otherwise export the same names as the Load account.
codama.update(updateAccountsVisitor({ load: { name: "loadRecord" } }));
await codama.accept(
  renderVisitor(import.meta.dirname, {
    generatedFolder: "src/generated",
    syncPackageJson: false,
    // Lets Node run the client without a build step.
    erasableSyntax: true,
    importExtension: "ts",
    kitImportStrategy: "rootOnly",
  }),
);

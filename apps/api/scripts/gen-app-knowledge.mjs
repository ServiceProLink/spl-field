// Builds src/services/ai/appKnowledgeText.ts from knowledge/app-billing.md so the text ships inside the API bundle.
// Run: node scripts/gen-app-knowledge.mjs   (a test fails if the generated file is out of date)
import { readFileSync, writeFileSync } from "node:fs";
const md = readFileSync(new URL("../knowledge/app-billing.md", import.meta.url), "utf8").trim() + "\n";
const out = `// GENERATED from apps/api/knowledge/app-billing.md by scripts/gen-app-knowledge.mjs. Do not edit by hand.\nexport const APP_BILLING_KNOWLEDGE = ${JSON.stringify(md)};\n`;
writeFileSync(new URL("../src/services/ai/appKnowledgeText.ts", import.meta.url), out);
console.log(`appKnowledgeText.ts written (${md.length} chars)`);

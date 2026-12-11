import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, "..", "dist");

const TEXT_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".json",
  ".map",
  ".svg",
  ".txt",
]);

const FORBIDDEN_PATTERNS = [
  { name: "GEMINI_API_KEY identifier", regex: /\bGEMINI_API_KEY\b/ },
  { name: "API_FOOTBALL_KEY identifier", regex: /\bAPI_FOOTBALL_KEY\b/ },
  { name: "Google/Gemini API key prefix", regex: /\bAIza[0-9A-Za-z\-_]{10,}\b/ },
  {
    name: "Embedded PostgreSQL credentials URL",
    regex: /postgres(?:ql)?(?:\+asyncpg)?:\/\/[^:\s"']+:[^@\s"']+@/i,
  },
];

function collectFiles(dirPath) {
  const results = [];
  for (const entry of readdirSync(dirPath)) {
    const fullPath = path.join(dirPath, entry);
    const info = statSync(fullPath);
    if (info.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (TEXT_EXTENSIONS.has(path.extname(entry).toLowerCase())) {
      results.push(fullPath);
    }
  }
  return results;
}

let files;
try {
  const distStat = statSync(distDir);
  if (!distStat.isDirectory()) {
    throw new Error("dist is not a directory");
  }
  files = collectFiles(distDir);
} catch (error) {
  console.error(
    `[check:prod] Build output directory not found at ${distDir}. Run "npm run build" first.`
  );
  process.exit(1);
}

const findings = [];
let scannedBytes = 0;

for (const filePath of files) {
  const content = readFileSync(filePath, "utf8");
  scannedBytes += Buffer.byteLength(content, "utf8");
  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.regex.test(content)) {
      findings.push({
        file: path.relative(distDir, filePath),
        rule: pattern.name,
      });
    }
  }
}

if (findings.length > 0) {
  console.error("[check:prod] FAILED — potential secret pattern detected in dist/:");
  for (const item of findings) {
    console.error(`  - ${item.file}: ${item.rule}`);
  }
  process.exit(1);
}

console.log(
  `[check:prod] PASS — scanned ${files.length} build artifacts (${scannedBytes} bytes); 0 leaked secret patterns found.`
);

#!/usr/bin/env node
// Writes the small public github-data.json used by the browser (ask-console.js via github-sync.js).
// Built at deploy time from the committed data/projects.json, so visitors never call the GitHub API
// and its 60 requests/hour unauthenticated limit never applies.
// Usage: node tools/build-github-data.mjs <output file>
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function slimGithubData(data) {
  return {
    generatedAt: data.generatedAt,
    projects: (data.projects || [])
      .map((p) => ({
        slug: p.slug,
        title: p.displayName || p.name,
        summary: p.summaryText || p.description || '',
        url: p.url,
        page: `projects/${p.slug}.html`,
        demo: p.demo?.url || '',
        tech: (p.tech || []).slice(0, 6).map((t) => t.name),
        stars: p.stars || 0,
        pushedAt: p.pushedAt || '',
      }))
      .sort((a, b) => b.pushedAt.localeCompare(a.pushedAt)),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = process.argv[2];
  if (!out) { console.error('usage: node tools/build-github-data.mjs <output file>'); process.exit(1); }
  const data = JSON.parse(await fs.readFile(path.join(root, 'data/projects.json'), 'utf8'));
  await fs.writeFile(out, JSON.stringify(slimGithubData(data)));
}

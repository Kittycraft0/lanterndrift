// A second world, showing the same agent doing something other than Minecraft: files and web pages.
//   node run.js workspace "summarise https://example.com into notes.md"
const fs = require('fs'), path = require('path');
const { S, str } = require('../agent/core');
module.exports = ({ dir, goal }) => {
  const root = path.join(dir, 'workspace'); fs.mkdirSync(root, { recursive: true });
  const at = (p) => { const f = path.resolve(root, p); if (f !== root && !f.startsWith(root + path.sep)) throw new Error('path is outside the workspace'); return f; };
  return {
    name: 'workspace', goal, guide: 'You work in a folder of files and can fetch web pages. Call finish when the goal is done.',
    ready: async () => {}, observe: async () => `files: ${fs.readdirSync(root).join(', ') || 'none'}`,
    tools: [
      { name: 'read_file', description: 'Read a text file.', parameters: S({ path: str('file') }), run: ({ path: p }) => fs.readFileSync(at(p), 'utf8').slice(0, 300) },
      { name: 'write_file', description: 'Write a text file.', parameters: S({ path: str('file'), text: str('contents') }), run: ({ path: p, text }) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), text); return 'written'; } },
      { name: 'fetch_page', description: 'Fetch a web page into a file as plain text.', parameters: S({ url: str('address'), path: str('file to save to') }),
        run: async ({ url, path: p }) => { const t = (await (await fetch(url)).text()).replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); fs.writeFileSync(at(p), t); return t.slice(0, 300); } },
      { name: 'finish', description: 'The goal is done.', parameters: S({ summary: str('result') }), run: ({ summary }) => { console.log('DONE:', summary); process.exit(0); } },
    ],
  };
};

import { readFile, writeFile } from 'node:fs/promises';

const path = 'mcp/src/fatsecret/client.ts';
const source = await readFile(path, 'utf8');
const line = '    const token = await this.oauth2.getToken();';
if (source.split(line).length !== 2) throw new Error('Unexpected MCP client source');
await writeFile(path, source.replace(line, [
  "    if (process.env.FATSECRET_PUBLIC_OAUTH1 === 'true' && ['foods.search', 'food.get'].includes(methodId)) {",
  '      return this.userRequestWithToken(methodId, method.httpMethod, cleaned);',
  '    }',
  line,
].join('\n')));

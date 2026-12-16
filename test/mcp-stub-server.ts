// Typed copy of the stub tools. mcp-server.test.ts starts the same server with `node -e` against dist.
import { createMcpServer } from '../src/mcp/server';
import { log } from '../src/log';

const server = createMcpServer({
  name: 'stub',
  version: '0.0.1',
  tools: [
    {
      name: 'echo',
      description: 'Echo the text argument',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      handler: (args) => {
        log('stub', 'echo called', args); // a debug line under C4PM_DEBUG: must NOT reach stdout
        return String(args.text ?? '');
      },
    },
    {
      name: 'boom',
      description: 'Always throws',
      inputSchema: { type: 'object' },
      handler: () => {
        throw new Error('kaboom');
      },
    },
  ],
});

server.serve(process.stdin, process.stdout).then(
  () => process.exit(0),
  (e) => {
    process.stderr.write(String(e) + '\n');
    process.exit(1);
  },
);

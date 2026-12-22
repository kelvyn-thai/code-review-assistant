import { createInterface } from 'node:readline';
import { BridgeError } from './proc.mjs';

const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

export function serve(tools, { name, version }, { input = process.stdin, output = process.stdout } = {}) {
  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

  async function callTool(params) {
    const tool = Object.hasOwn(tools, params?.name) ? tools[params.name] : null;
    if (!tool) return { error: { code: -32602, message: 'Unknown tool' } };
    try {
      return { result: text(await tool.run(params.arguments ?? {})) };
    } catch (e) {
      const body = e instanceof BridgeError ? { code: e.code, message: e.message } : { code: 'internal', message: 'Unexpected bridge error' };
      return { result: { ...text(body), isError: true } };
    }
  }

  async function handle(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const { id, method, params } = msg;
    if (id === undefined) return;
    if (method === 'initialize') {
      return send({ id, result: { protocolVersion: params?.protocolVersion || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name, version } } });
    }
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') {
      return send({ id, result: { tools: Object.entries(tools).map(([n, t]) => ({ name: n, description: t.description, annotations: t.annotations, inputSchema: t.inputSchema })) } });
    }
    if (method === 'tools/call') return send({ id, ...(await callTool(params)) });
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }

  createInterface({ input }).on('line', (line) => {
    if (line.trim()) handle(line).catch(() => {});
  });
}

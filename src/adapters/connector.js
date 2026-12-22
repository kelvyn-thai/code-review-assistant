const parseLoose = (v) => {
  if (typeof v !== 'string') return v;
  try {
    return parseLoose(JSON.parse(v));
  } catch {
    return v;
  }
};

export class ToolError extends Error {
  constructor(code, message, { server, tool, retryable = false } = {}) {
    super(message || code);
    this.name = 'ToolError';
    this.code = code;
    this.server = server;
    this.tool = tool;
    this.retryable = retryable;
  }
}

export const payloadOf = (result) => {
  const blocks = (result?.content ?? []).filter((c) => c.type === 'text');
  if (blocks.length > 1) return blocks.map((b) => parseLoose(b.text));
  if (result?.payload !== undefined) return parseLoose(result.payload);
  return parseLoose(blocks[0]?.text);
};

const errorFromResult = (result, server, tool) => {
  const body = payloadOf(result);
  const code = typeof body?.code === 'string' ? body.code : 'tool_error';
  const message = typeof body?.message === 'string' ? body.message : `${server} ${tool} reported an error`;
  return new ToolError(code, message, { server, tool });
};

export function connectorCaller(mcp) {
  return async (server, tool, input) => {
    let result;
    try {
      result = await mcp.callTool(server, tool, input); // capability-check: manual connector-passthrough
    } catch (e) {
      if (e instanceof ToolError) throw e;
      const body = parseLoose(e?.message);
      const own = typeof body?.code === 'string' && typeof body?.message === 'string';
      throw new ToolError(own ? body.code : typeof e?.code === 'string' ? e.code : 'upstream_error', own ? body.message : e?.message, { server, tool, retryable: e?.retryable === true });
    }
    if (result?.isError) throw errorFromResult(result, server, tool);
    return payloadOf(result);
  };
}

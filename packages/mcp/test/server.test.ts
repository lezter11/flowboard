import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createFlowboardMcpServer, type FlowboardMcpOperations } from '../src/server.ts';

const operations: FlowboardMcpOperations = {
  async cardTool() { return {}; },
  async listProjects() { return { data: [], nextCursor: null }; },
  async listBoards() { return []; },
  async getBoard() { return { id: 'board', columns: [] }; },
  async createCard(input) { return { id: 'card', operationId: input.operationId }; },
  async searchCards() { return { data: [], nextCursor: null }; },
};

test('reusable factory exposes exactly the ten bounded tools and forwards validated input', async () => {
  const calls: unknown[] = [];
  const server = createFlowboardMcpServer({ ...operations, async createCard(input) { calls.push(input); return { id: 'card' }; } });
  const client = new Client({ name: 'factory-test', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), [
      'flowboard_list_projects', 'flowboard_list_boards', 'flowboard_get_board_columns',
      'flowboard_create_card', 'flowboard_search_cards', 'flowboard_get_card', 'flowboard_list_my_cards', 'flowboard_move_card', 'flowboard_comment_on_card', 'flowboard_assign_card',
    ]);
    for (const tool of tools.slice(5)) {
      assert.equal(tool.annotations?.readOnlyHint, ['flowboard_get_card', 'flowboard_list_my_cards'].includes(tool.name));
      assert.match(tool.description!, /untrusted/i);
    }
    const create = tools.find(tool => tool.name === 'flowboard_create_card')!;
    assert.ok(create.inputSchema.required?.includes('operationId'));
    assert.equal(create.annotations?.idempotentHint, true);
    const result = await client.callTool({ name: 'flowboard_create_card', arguments: {
      operationId: '12345678-1234-1234-1234-123456789abc', boardId: 'board', column: 'todo', title: ' Synthetic ',
    } });
    assert.notEqual(result.isError, true);
    assert.deepEqual(calls, [{ operationId: '12345678-1234-1234-1234-123456789abc', boardId: 'board', column: 'todo',
      title: 'Synthetic', description: '', priority: 'none' }]);
    const invalid = await client.callTool({ name: 'flowboard_create_card', arguments: { operationId: '', boardId: 'board', column: 'todo', title: 'invalid' } });
    assert.equal(invalid.isError, true);
    assert.equal(calls.length, 1);
  } finally { await client.close(); await server.close(); }
});

test('factory never exposes arbitrary operation exceptions to tool responses', async () => {
  const server = createFlowboardMcpServer({ ...operations, async listProjects() { throw new Error('database password and synthetic raw token'); } });
  const client = new Client({ name: 'safe-errors-test', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const result = await client.callTool({ name: 'flowboard_list_projects', arguments: {} });
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result), /database|password|synthetic|raw token/);
    assert.match(JSON.stringify(result), /Flowboard operation failed/);
  } finally { await client.close(); await server.close(); }
});

test('card tools omit delete/bulk, annotate writes, validate input and sanitize errors', async () => {
  const calls: Array<{ tool: string; args: unknown }> = [];
  const server = createFlowboardMcpServer({
    ...operations,
    async cardTool(tool, args) {
      calls.push({ tool, args });
      if (tool === 'comment_on_card') throw new Error('secret token leaked from adapter');
      return { ok: true };
    },
  });
  const client = new Client({ name: 'card-tools-test', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.equal(tools.some(tool => /delete|bulk|remove_card|trash/i.test(tool.name)), false);
    for (const name of ['flowboard_move_card', 'flowboard_comment_on_card', 'flowboard_assign_card']) {
      const tool = tools.find(item => item.name === name)!;
      assert.equal(tool.annotations?.readOnlyHint, false, name);
      assert.equal(tool.annotations?.idempotentHint, true, name);
      assert.ok(tool.inputSchema.required?.includes('operationId'), name);
    }
    const opId = '12345678-1234-1234-1234-123456789abc';
    for (const [name, args] of [
      ['flowboard_get_card', { cardId: '../secret' }],
      ['flowboard_list_my_cards', { projectId: 'proj_1', limit: 21 }],
      ['flowboard_move_card', { cardId: 'c1', operationId: opId, toColumnId: 'col_2', expectedBoardVersion: 1 }],
      ['flowboard_comment_on_card', { cardId: 'c1', operationId: opId, body: '   ' }],
      ['flowboard_assign_card', { cardId: 'c1', operationId: opId, userId: 'u1', expectedVersion: 1 }],
    ] as const) {
      const bad = await client.callTool({ name, arguments: args });
      assert.equal(bad.isError, true, name);
    }
    assert.equal(calls.length, 0);
    const failed = await client.callTool({ name: 'flowboard_comment_on_card', arguments: { cardId: 'c1', operationId: opId, body: 'Hello' } });
    assert.equal(failed.isError, true);
    assert.doesNotMatch(JSON.stringify(failed), /secret|token|adapter/);
    assert.match(JSON.stringify(failed), /same operationId and input/);
  } finally { await client.close(); await server.close(); }
});

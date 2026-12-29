// Phase 0 only. The stdio child never receives a target file name or writes a resume.
import { connect } from 'node:net'
import { createInterface } from 'node:readline'

const tool = {
  name: 'commit-resume',
  description: 'Update the description of the specified project in this session. Pass plain text.',
  inputSchema: {
    type: 'object',
    properties: { projectId: { type: 'string' }, description: { type: 'string' } },
    required: ['projectId', 'description'],
    additionalProperties: false,
  },
}

function commit(args) {
  return new Promise((resolve, reject) => {
    const pipe = connect(process.argv[2])
    pipe.setTimeout(5000, () => pipe.destroy(new Error('timeout')))
    pipe.on('error', reject)
    pipe.on('connect', () => pipe.write(JSON.stringify(args) + '\n'))
    let result = ''
    pipe.on('data', (data) => { result += data })
    pipe.on('end', () => resolve(result === 'saved'))
  })
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  const response = { jsonrpc: '2.0', id }
  if (method === 'initialize') {
    response.result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'agentresume-probe', version: '0.1.0' },
    }
  } else if (method === 'ping') {
    response.result = {}
  } else if (method === 'tools/list') {
    response.result = { tools: [tool] }
  } else if (method === 'tools/call' && params.name === tool.name) {
    const ok = await commit(params.arguments ?? {}).catch(() => false)
    response.result = {
      isError: !ok,
      content: [{ type: 'text', text: ok ? 'saved' : 'Rejected: verify projectId and exact source text.' }],
    }
  } else {
    response.error = { code: -32601, message: 'Unsupported probe request' }
  }
  process.stdout.write(JSON.stringify(response) + '\n')
}

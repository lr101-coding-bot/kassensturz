/** Server and web app with reload on change, on made-up data in data/dev. */
import { spawn } from 'node:child_process'

const env = { ...process.env, AUTH: 'proxy', DEMO: '1', HOST: '127.0.0.1', PORT: '3000', DATA_DIR: 'data/dev' }
const children = [
  spawn('node', ['--watch', 'src/server/main.ts'], { stdio: 'inherit', env }),
  spawn('node_modules/.bin/vite', [], { stdio: 'inherit' }),
]
const stop = () => children.forEach((c) => c.kill())
process.on('SIGINT', stop).on('SIGTERM', stop)
for (const c of children) c.on('exit', stop)

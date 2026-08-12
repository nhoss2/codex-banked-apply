#!/usr/bin/env node

import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'

const HELP = `Usage:
  codex-banked-apply [--confirm]
  codex-banked-apply --retry <idempotency-key>

Without --confirm, previews banked reset credits.
With --confirm, applies the next available reset credit.
With --retry, safely retries an earlier attempt whose outcome is unknown.

Requires an already-running shared Codex app-server.`

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP)
  process.exit(0)
}
const retryKey = args[0] === '--retry' ? args[1]?.trim() : undefined
const validArgs =
  args.length === 0 ||
  (args.length === 1 && args[0] === '--confirm') ||
  (args.length === 2 && args[0] === '--retry' && retryKey)
if (!validArgs) {
  console.error(HELP)
  process.exit(1)
}

const confirmed = args[0] === '--confirm' || retryKey !== undefined
const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
const socketPath = join(codexHome, 'app-server-control', 'app-server-control.sock')

function connectToAppServer() {
  return new Promise((resolve, reject) => {
    const websocket = new WebSocket('ws://localhost/', {
      perMessageDeflate: false,
      createConnection: () => connect(socketPath),
    })
    const timeout = setTimeout(() => {
      websocket.terminate()
      reject(new Error(`Timed out connecting to the Codex app-server at ${socketPath}`))
    }, 10_000)

    websocket.once('open', () => {
      clearTimeout(timeout)
      resolve(websocket)
    })
    websocket.once('error', (error) => {
      clearTimeout(timeout)
      reject(
        new Error(
          `No suitable running Codex app-server was found at ${socketPath}\n${error.message}`,
        ),
      )
    })
  })
}

let nextRequestId = 0

class RpcError extends Error {}

function request(websocket, method, params) {
  const id = nextRequestId
  nextRequestId += 1

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      fail(new Error(`Timed out waiting for ${method}`))
    }, 15_000)

    function onMessage(data) {
      try {
        const message = JSON.parse(data.toString())
        if (message.id !== id || message.method) return

        cleanup()
        if (message.error) {
          reject(new RpcError(`${method} failed: ${message.error.message}`))
        } else {
          resolve(message.result)
        }
      } catch (error) {
        fail(error)
      }
    }

    function cleanup() {
      clearTimeout(timeout)
      websocket.off('message', onMessage)
      websocket.off('close', onClose)
      websocket.off('error', fail)
    }

    function fail(error) {
      cleanup()
      reject(error)
    }

    function onClose() {
      fail(new Error(`The app-server connection closed while waiting for ${method}`))
    }

    websocket.on('message', onMessage)
    websocket.once('close', onClose)
    websocket.once('error', fail)
    websocket.send(JSON.stringify({ method, id, ...(params ? { params } : {}) }), (error) => {
      if (error) fail(error)
    })
  })
}

function notify(websocket, method) {
  websocket.send(JSON.stringify({ method }))
}

function getResetSummary(rateLimits) {
  const summary = rateLimits?.rateLimitResetCredits
  if (summary === null) return null
  if (!summary || !Number.isSafeInteger(summary.availableCount) || summary.availableCount < 0) {
    throw new Error('The app-server returned an invalid reset-credit summary')
  }
  return summary
}

function printResetSummary(summary) {
  console.log(`Banked resets available: ${summary?.availableCount ?? 0}`)
  if (!Array.isArray(summary?.credits)) return

  for (const credit of summary.credits) {
    const title = credit.title || 'Reset credit'
    const expiry = credit.expiresAt
      ? `; expires ${new Date(credit.expiresAt * 1_000).toLocaleString()}`
      : ''
    console.log(`- ${title} (${credit.status})${expiry}`)
  }
}

async function main() {
  const websocket = await connectToAppServer()

  try {
    await request(websocket, 'initialize', {
      clientInfo: {
        name: 'codex_banked_apply',
        title: 'Codex Banked Apply',
        version: '0.1.0',
      },
    })
    notify(websocket, 'initialized')

    const before = getResetSummary(await request(websocket, 'account/rateLimits/read'))
    printResetSummary(before)
    if (!confirmed) return

    if (!before?.availableCount && !retryKey) return

    const idempotencyKey = retryKey || randomUUID()
    console.log(`${retryKey ? 'Retrying' : 'Applying'} the next available reset credit...`)
    console.log(`Idempotency key: ${idempotencyKey}`)

    let result
    try {
      result = await request(websocket, 'account/rateLimitResetCredit/consume', {
        idempotencyKey,
      })
    } catch (error) {
      if (error instanceof RpcError) throw error
      throw new Error(
        `Reset outcome is unknown. Retry with:\n` +
          `codex-banked-apply --retry ${idempotencyKey}\n${error.message}`,
      )
    }
    console.log(`Outcome: ${result?.outcome ?? 'unknown'}`)

    const after = getResetSummary(await request(websocket, 'account/rateLimits/read'))
    printResetSummary(after)

    if (!['reset', 'alreadyRedeemed'].includes(result?.outcome)) process.exitCode = 2
  } finally {
    websocket.close()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})

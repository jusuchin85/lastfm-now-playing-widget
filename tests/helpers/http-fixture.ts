import { Buffer } from 'node:buffer'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import type { Express } from 'express'

export interface TestResponse {
  readonly status: number
  readonly headers: Headers
  readonly body: Buffer
  readonly text: string
}

export function requestApp(
  app: Express,
  url: string,
  method = 'GET',
  headers: Record<string, string> = {},
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const socket = new Socket()
    Object.defineProperty(socket, 'remoteAddress', { value: '192.0.2.10' })
    socket._write = (chunk, _encoding, callback) => {
      chunks.push(Buffer.from(chunk))
      callback()
    }
    socket._writev = (writes, callback) => {
      for (const { chunk } of writes) chunks.push(Buffer.from(chunk))
      callback()
    }
    const request = new IncomingMessage(socket)
    request.method = method
    request.url = url
    request.headers = {
      host: 'untrusted.example',
      ...Object.fromEntries(
        Object.entries(headers).map(([key, value]) => [
          key.toLowerCase(),
          value,
        ]),
      ),
    }
    request.httpVersionMajor = 1
    request.httpVersionMinor = 1
    request.complete = true
    request.push(null)
    const response = new ServerResponse(request)
    response.assignSocket(socket)
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('The in-process HTTP request did not finish.'))
    }, 5000)
    response.on('error', reject)
    response.on('finish', () => {
      clearTimeout(timer)
      const wire = Buffer.concat(chunks)
      const body = wire.subarray(wire.indexOf('\r\n\r\n') + 4)
      const responseHeaders = new Headers()
      for (const [key, value] of Object.entries(response.getHeaders())) {
        if (value !== undefined)
          responseHeaders.set(
            key,
            Array.isArray(value) ? value.join(', ') : String(value),
          )
      }
      socket.destroy()
      resolve({
        status: response.statusCode,
        headers: responseHeaders,
        body,
        text: body.toString('utf8'),
      })
    })
    app(request, response)
  })
}

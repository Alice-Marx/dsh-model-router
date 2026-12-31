// Read an already attached Session without mounting an Agent or opening its workdir.
export function liveSession(ctx, sessionId) {
  return ctx.get?.('agents')?.get?.(sessionId)?.session ?? ctx.get?.('sessions')?.get?.(sessionId)
}

export function liveCursor(session) {
  const seq = session?.seq
  return Number.isSafeInteger(seq) && seq >= 0 ? seq - 1 : undefined
}

export function hasHistoryReader(controller) {
  return typeof controller?.events === 'function' || typeof controller?.page === 'function'
}

// DSH 0.4 removed page(). Select by capability, never retry a refused or cancelled
// events() call via another API. Both methods return chronological, contiguous pages.
export async function readHistoryPage(controller, request, signal = AbortSignal.timeout(20_000)) {
  signal.throwIfAborted()
  const read = typeof controller?.events === 'function' ? controller.events : controller?.page
  if (typeof read !== 'function') throw new TypeError('DSH Session history is unavailable')
  const page = await read.call(controller, request, signal)
  signal.throwIfAborted()
  const events = Array.isArray(page?.records) ? page.records.map(record => record.event) : page?.events
  if (!Array.isArray(events)) throw new TypeError('Invalid DSH Session history page')
  // A legacy reader may expose only the flushed prefix of a live log and omit
  // the cursor. Pin that prefix, but never accept a hole on a subsequent page.
  const pinned = request.beforeSeq !== undefined || page.cursor !== undefined ? request.throughSeq : undefined
  const cursor = page.cursor ?? pinned ?? events.at(-1)?.seq ?? -1
  const end = Math.min(cursor + 1, request.beforeSeq ?? Infinity)
  const start = end - events.length
  if (!Number.isSafeInteger(cursor) || cursor < -1 || cursor > (request.throughSeq ?? Infinity) ||
      (pinned !== undefined && cursor !== pinned) ||
      start < 0 || events.some((event, i) => event?.seq !== start + i) ||
      (page.hasMore ? events.length === 0 || start === 0 : start !== 0)) {
    throw new Error('DSH Session history has a gap or a non-advancing cursor')
  }
  return { events, cursor, hasMore: page.hasMore === true }
}

// Pin cold reads to the first observation. Pages run newest to oldest, with
// chronological events inside each page. A consumer can stop at its own watermark.
export async function* historyPages(controller, request, signal = AbortSignal.timeout(20_000), { maxPages = Infinity, pageTimeoutMs } = {}) {
  let next = request
  for (let i = 0; i < maxPages; i++) {
    const deadline = pageTimeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(pageTimeoutMs)]) : signal
    const page = await readHistoryPage(controller, next, deadline)
    yield page
    if (!page.hasMore) return
    next = { ...request, throughSeq: page.cursor, beforeSeq: page.events[0].seq }
  }
}

// The legacy error hook and 0.4's per-attempt finish hook share the same
// middleware chain. Successful attempts must leave the downstream decision intact.
export function onRequestFailure(ctx, handler) {
  const options = { prepend: true }
  ctx.on('agent/request-error', handler, options)
  ctx.on('agent/request-finish', (payload, next) => {
    const { reason } = payload
    if ((reason?.kind !== 'error' && reason?.kind !== 'aborted') || !reason.failure) return next()
    return handler({ ...payload, failure: reason.failure }, next)
  }, options)
}

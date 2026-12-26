// Capture before Vue Router reads location, including a same-document navigation.
// Never put a capability into route.fullPath, a history entry or a scroll selector.
let incoming: { hash: string, pathname: string } | null = null

export function captureInviteHash() {
  const { hash, pathname, search } = window.location
  if (!/(?:^#|&)(?:sync|s3|snapshot|k|w|relay)=/.test(hash)) return
  window.history.replaceState(window.history.state, '', pathname + search)
  incoming = { hash, pathname }
}

export function takeInviteHash() {
  const item = incoming
  incoming = null
  return item
}
